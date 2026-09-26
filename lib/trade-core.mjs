// In-auction trades (PRD "In-auction trades (v1 must-have)"): a two-sided
// move of players and/or cash between two managers, entered by the
// auctioneer. Plain JS (with JSDoc types) so scripts/test-trade.mjs drives the
// exact same transaction the POST /api/trade route serves, without a build
// step. lib/trade.ts wraps this with the app's pool + config.
//
// MONEY/OWNERSHIP CRITICAL. Runs inside withAuctionLock (lib/draft-core.mjs):
// the FOR UPDATE on the app_state singleton serialises a trade against every
// sale, correction and lot action, so a trade can never interleave with a sale
// for the same player - whichever grabs the lock first commits, the second
// re-reads the committed world and re-validates. Salaries TRAVEL with players
// (handled by resolveOwnership); cash settles the difference (tradeCashByManager).
//
// GUARDRAILS are checked by SIMULATING the post-trade world with the exact
// same derivation the board uses (resolveOwnership + tradeCashByManager +
// deriveManager), so what we enforce can never drift from what the room sees:
// neither manager may end with a negative budget, a position quota over its
// config cap, or more than a full squad.
//
// VOIDING: the league's veto (any manager may call a vote within 24 hours) is
// a real governance rule, so voidTrade below flips trades.voided, which every
// reader already honours - the trade stops having happened rather than being
// papered over by a reverse trade. It refuses whenever unwinding would strand
// state: a player who has moved on in a LATER trade, or who has since been
// dropped, and any void that would leave a manager over budget or over quota.

import { squadSize } from "./config-core.mjs";
import { withAuctionLock } from "./draft-core.mjs";
import { auctionSpendByManager, deriveManager, resolveOwnership, tradeCashByManager } from "./derive-core.mjs";
import { loadOwnershipContext } from "./ownership-core.mjs";
import { currentPeriodStamp, waiverBlackout } from "./period-core.mjs";

/** @typedef {import("./config-core.mjs").LeagueConfig} LeagueConfig */

/**
 * @typedef {Object} TradeRejection
 * @property {false} ok
 * @property {string} code    machine-readable rule name
 * @property {string} message plain-English rule, console-displayable
 */

/** @param {string} code @param {string} message @returns {TradeRejection} */
function reject(code, message) {
  return { ok: false, code, message };
}

/** Integer >= 0. */
function isNonNegInt(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** An array of distinct positive integers (player ids). */
function asIdList(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : null; // null signals "not an array"
}

/**
 * Record a two-sided trade. Validates ownership + guardrails inside the
 * serialising transaction, writes the trade + its player legs + an audit row,
 * bumps the version. Returns a structured result; never throws for a rule
 * violation (only for infrastructure failures).
 *
 * @param {import("postgres").Sql} sql  a postgres.js client (pool)
 * @param {LeagueConfig} cfg
 * @param {{
 *   managerA: number, managerB: number,
 *   playersAToB?: number[], playersBToA?: number[],
 *   cashAToB?: number, cashBToA?: number,
 *   reason?: string, actor: string, lateEntry?: boolean
 * }} args
 *
 * lateEntry: script-only (no route passes it). Records a trade that was
 * agreed BEFORE a waiver cutoff but entered after it, so the blackout does
 * not refuse it. Every other guardrail still applies, a reason is required,
 * and the audit row is flagged. Use it only before the period resolves, so
 * the engine re-validates drops and budgets against the corrected world.
 * @returns {Promise<{ok: true, tradeId: number, createdAt: string,
 *   managerA: {id: number, remaining: number, fills: Record<string, number>, openSlots: number},
 *   managerB: {id: number, remaining: number, fills: Record<string, number>, openSlots: number}
 * } | TradeRejection>}
 */
export async function recordTrade(sql, cfg, args) {
  const {
    managerA,
    managerB,
    cashAToB = 0,
    cashBToA = 0,
    reason,
    actor,
    lateEntry = false,
  } = args;

  // --- shape checks (no DB needed; do them before taking the lock) -----
  if (!Number.isInteger(managerA) || !Number.isInteger(managerB)) {
    return reject("bad_manager", "managerA and managerB must be whole-number manager ids.");
  }
  if (managerA === managerB) {
    return reject("same_manager", "A trade needs two different managers.");
  }
  if (!isNonNegInt(cashAToB) || !isNonNegInt(cashBToA)) {
    return reject(
      "bad_cash",
      "Cash amounts must be whole numbers of dollars of zero or more.",
    );
  }
  const playersAToB = asIdList(args.playersAToB);
  const playersBToA = asIdList(args.playersBToA);
  if (playersAToB === null || playersBToA === null) {
    return reject("bad_players", "playersAToB and playersBToA must be arrays of player ids.");
  }
  for (const id of [...playersAToB, ...playersBToA]) {
    if (!Number.isInteger(id)) {
      return reject("bad_players", `player ids must be whole numbers (got ${JSON.stringify(id)}).`);
    }
  }
  const allMoved = [...playersAToB, ...playersBToA];
  if (new Set(allMoved).size !== allMoved.length) {
    return reject(
      "player_overlap",
      "A player cannot appear twice in one trade (check both directions for duplicates).",
    );
  }
  if (allMoved.length === 0 && cashAToB === 0 && cashBToA === 0) {
    return reject("empty_trade", "A trade must move at least one player or some cash.");
  }

  return await withAuctionLock(sql, async (tx, appState) => {
    if (!appState) {
      return reject(
        "no_state",
        "The draft has not been initialised (app_state is empty). Run the seed first.",
      );
    }

    // THE BLACKOUT (docs/DESIGN-WAIVERS.md 2.3/4.4): trades pause from a
    // waiver period's cutoff until its results publish, so the engine always
    // runs on the budgets and rosters the forms were final against.
    const blackout = await waiverBlackout(tx, appState);
    if (blackout.paused && lateEntry !== true) {
      return reject(
        "trades_paused",
        `Trades are paused while ${blackout.label} resolves; they reopen when the results publish.`,
      );
    }
    if (lateEntry === true && (!reason || String(reason).trim() === "")) {
      return reject("reason_required", "A late-entered trade needs a reason for the audit log.");
    }

    // Both managers must exist.
    const mgrRows = await tx`
      select id, short from managers where id in ${tx([managerA, managerB])}
    `;
    const shortById = new Map(mgrRows.map((m) => [m.id, m.short]));
    if (!shortById.has(managerA)) return reject("unknown_manager", `No manager with id ${managerA} exists.`);
    if (!shortById.has(managerB)) return reject("unknown_manager", `No manager with id ${managerB} exists.`);

    // Current world (post-lock), resolved through existing non-voided trades.
    const ctx = await loadOwnershipContext(tx);
    const ownershipBefore = resolveOwnership(ctx.sales, ctx.movements);
    const ownerByPlayer = new Map(ownershipBefore.map((o) => [o.playerId, o.managerId]));

    // Every moved player must currently be owned by the manager giving it away.
    for (const id of playersAToB) {
      const owner = ownerByPlayer.get(id);
      if (owner !== managerA) {
        return reject(
          "not_owned",
          owner == null
            ? `Player ${id} is not owned by anyone, so ${shortById.get(managerA)} cannot trade it away.`
            : `Player ${id} is owned by ${shortById.get(owner) ?? `manager ${owner}`}, not ${shortById.get(managerA)}.`,
        );
      }
    }
    for (const id of playersBToA) {
      const owner = ownerByPlayer.get(id);
      if (owner !== managerB) {
        return reject(
          "not_owned",
          owner == null
            ? `Player ${id} is not owned by anyone, so ${shortById.get(managerB)} cannot trade it away.`
            : `Player ${id} is owned by ${shortById.get(owner) ?? `manager ${owner}`}, not ${shortById.get(managerB)}.`,
        );
      }
    }

    // Simulate the post-trade world with the SAME derivation the board uses:
    // append this trade's movements (newest seq) and its cash, then derive both
    // managers. What we enforce is exactly what the room will see.
    const maxSeq = ctx.movements.reduce((m, mv) => Math.max(m, mv.seq), 0);
    const newMovements = [
      ...ctx.movements,
      ...playersAToB.map((id, i) => ({ playerId: id, fromManager: managerA, toManager: managerB, seq: maxSeq + 1 + i })),
      ...playersBToA.map((id, i) => ({
        playerId: id,
        fromManager: managerB,
        toManager: managerA,
        seq: maxSeq + 1 + playersAToB.length + i,
      })),
    ];
    const newTrades = [
      ...ctx.trades,
      { managerA, managerB, cashAToB, cashBToA },
    ];
    const ownershipAfter = resolveOwnership(ctx.sales, newMovements);
    const cashAfter = tradeCashByManager(newTrades);
    // Auction spend is sunk on the original buyer and unchanged by this trade.
    const auctionByManager = auctionSpendByManager(ctx.spendRows);

    const size = squadSize(cfg);
    /** Derive one side and run the guardrails; returns a rejection or null. */
    const checkSide = (mid) => {
      const owned = ownershipAfter.filter((o) => o.managerId === mid);
      const d = deriveManager(cfg, owned, cashAfter[mid] || 0, auctionByManager[mid] || 0);
      const short = shortById.get(mid);
      if (d.remaining < 0) {
        return reject(
          "negative_budget",
          `${short} would be $${-d.remaining} over budget after this trade (remaining $${d.remaining}). Rejected.`,
        );
      }
      if (owned.length > size) {
        return reject(
          "squad_overfull",
          `${short} would hold ${owned.length} players after this trade (max ${size}). Rejected.`,
        );
      }
      for (const pos of ["GK", "DEF", "MID", "FWD"]) {
        if (d.fills[pos] > cfg.squad[pos]) {
          return reject(
            "quota_exceeded",
            `${short} would have ${d.fills[pos]} ${pos} after this trade (max ${cfg.squad[pos]}). Rejected.`,
          );
        }
      }
      return { d };
    };

    const a = checkSide(managerA);
    if (a.ok === false) return a;
    const b = checkSide(managerB);
    if (b.ok === false) return b;

    // --- all guardrails pass: write the trade -------------------------
    // Waiver era: stamp the live period (id + label-as-stage). Pre-era
    // (no current period) the legacy column defaults apply unchanged.
    const stamp = await currentPeriodStamp(tx, appState);
    const [trade] = stamp
      ? await tx`
          insert into trades (manager_a, manager_b, cash_a_to_b, cash_b_to_a, stage, period_id)
          values (${managerA}, ${managerB}, ${cashAToB}, ${cashBToA}, ${stamp.stage}, ${stamp.periodId})
          returning id, created_at
        `
      : await tx`
          insert into trades (manager_a, manager_b, cash_a_to_b, cash_b_to_a)
          values (${managerA}, ${managerB}, ${cashAToB}, ${cashBToA})
          returning id, created_at
        `;
    for (const id of playersAToB) {
      await tx`
        insert into trade_players (trade_id, player_id, from_manager, to_manager)
        values (${trade.id}, ${id}, ${managerA}, ${managerB})
      `;
    }
    for (const id of playersBToA) {
      await tx`
        insert into trade_players (trade_id, player_id, from_manager, to_manager)
        values (${trade.id}, ${id}, ${managerB}, ${managerA})
      `;
    }

    await tx`
      insert into audit_log (actor, action, entity, entity_id, before, after, reason)
      values (
        ${actor}, 'trade.create', 'trade', ${trade.id}, ${null},
        ${tx.json({
          managerA,
          managerAShort: shortById.get(managerA),
          managerB,
          managerBShort: shortById.get(managerB),
          playersAToB,
          playersBToA,
          cashAToB,
          cashBToA,
          ...(lateEntry === true ? { lateEntry: true } : {}),
        })},
        ${reason && String(reason).trim() !== "" ? String(reason).trim() : null}
      )
    `;

    await tx`update app_state set version = version + 1 where id = 1`;

    return {
      ok: true,
      tradeId: trade.id,
      createdAt: new Date(trade.created_at).toISOString(),
      managerA: { id: managerA, remaining: a.d.remaining, fills: a.d.fills, openSlots: a.d.openSlots },
      managerB: { id: managerB, remaining: b.d.remaining, fills: b.d.fills, openSlots: b.d.openSlots },
    };
  });
}


/**
 * Void a trade (the league veto, or a mis-entered deal). Flips trades.voided,
 * which every reader already filters on, so ownership and cash unwind through
 * the normal derivation rather than through a compensating reverse trade.
 *
 * Refuses rather than stranding state:
 *   - a trade that is already voided, or does not exist;
 *   - any player in it that has moved again in a LATER non-voided trade
 *     (unwinding the earlier leg would contradict the later one);
 *   - any player in it whose sale has since been released (dropped at a
 *     waiver, so the squad slot is already gone);
 *   - a void that would leave either side over budget, over a position quota
 *     or over a full squad, checked with the SAME derivation the board uses.
 *
 * Runs inside the serialising lock and respects the waiver blackout, because
 * it moves exactly the state a resolution reads.
 *
 * @param {import("postgres").Sql} sql
 * @param {LeagueConfig} cfg
 * @param {{tradeId: number, reason?: string, actor: string}} args
 */
export async function voidTrade(sql, cfg, { tradeId, reason, actor }) {
  if (!Number.isInteger(tradeId)) {
    return reject("bad_trade", "tradeId must be a whole number.");
  }
  return await withAuctionLock(sql, async (tx, appState) => {
    if (!appState) {
      return reject("no_state", "The draft has not been initialised (app_state is empty).");
    }
    const blackout = await waiverBlackout(tx, appState);
    if (blackout.paused) {
      return reject(
        "trades_paused",
        `Trades are paused while ${blackout.label} resolves; they reopen when the results publish.`,
      );
    }

    const [trade] = await tx`
      select id, manager_a, manager_b, cash_a_to_b, cash_b_to_a, voided, created_at
      from trades where id = ${tradeId}
    `;
    if (!trade) return reject("not_found", `Trade #${tradeId} does not exist.`);
    if (trade.voided) return reject("already_voided", `Trade #${tradeId} is already voided.`);

    const legs = await tx`
      select tp.player_id, tp.from_manager, tp.to_manager, p.web_name
      from trade_players tp join players p on p.id = tp.player_id
      where tp.trade_id = ${tradeId}
    `;
    const movedIds = legs.map((l) => l.player_id);

    if (movedIds.length > 0) {
      // A later non-voided trade moved one of these players on.
      const later = await tx`
        select distinct p.web_name
        from trade_players tp
        join trades t on t.id = tp.trade_id
        join players p on p.id = tp.player_id
        where t.voided = false and t.id > ${tradeId} and tp.player_id in ${tx(movedIds)}
      `;
      if (later.length > 0) {
        return reject(
          "moved_since",
          `${later.map((r) => r.web_name).join(", ")} moved again in a later trade. Void that trade first.`,
        );
      }
      // A player in the trade has since been dropped at a waiver.
      const released = await tx`
        select p.web_name from sales s join players p on p.id = s.player_id
        where s.released = true and s.player_id in ${tx(movedIds)}
      `;
      if (released.length > 0) {
        return reject(
          "dropped_since",
          `${released.map((r) => r.web_name).join(", ")} has been dropped since this trade; voiding it would put a released player back on a squad.`,
        );
      }
    }

    // Simulate the post-void world with the board's own derivation.
    const ctx = await loadOwnershipContext(tx);
    const movements = ctx.movements.filter((mv) => !legs.some((l) => l.player_id === mv.playerId && mv.seq === tradeId));
    const trades = ctx.trades.filter((t) => t.tradeId !== tradeId);
    const ownershipAfter = resolveOwnership(ctx.sales, movements);
    const cashAfter = tradeCashByManager(trades);
    const auctionByManager = auctionSpendByManager(ctx.spendRows);
    const size = squadSize(cfg);
    const mgrRows = await tx`
      select id, short from managers where id in ${tx([trade.manager_a, trade.manager_b])}
    `;
    const shortById = new Map(mgrRows.map((m) => [m.id, m.short]));
    for (const mid of [trade.manager_a, trade.manager_b]) {
      const owned = ownershipAfter.filter((o) => o.managerId === mid);
      const d = deriveManager(cfg, owned, cashAfter[mid] || 0, auctionByManager[mid] || 0);
      const short = shortById.get(mid) ?? `manager ${mid}`;
      if (d.remaining < 0) {
        return reject("negative_budget", `Voiding would put ${short} $${-d.remaining} over budget. Rejected.`);
      }
      if (owned.length > size) {
        return reject("squad_overfull", `Voiding would leave ${short} holding ${owned.length} players (max ${size}). Rejected.`);
      }
      for (const pos of ["GK", "DEF", "MID", "FWD"]) {
        if (d.fills[pos] > cfg.squad[pos]) {
          return reject("quota_exceeded", `Voiding would leave ${short} with ${d.fills[pos]} ${pos} (max ${cfg.squad[pos]}). Rejected.`);
        }
      }
    }

    await tx`update trades set voided = true where id = ${tradeId}`;
    await tx`
      insert into audit_log (actor, action, entity, entity_id, before, after, reason)
      values (${actor}, 'trade.void', 'trade', ${tradeId},
              ${tx.json({ voided: false })}, ${tx.json({ voided: true })},
              ${reason && String(reason).trim() !== "" ? String(reason).trim() : null})
    `;
    await tx`update app_state set version = version + 1 where id = 1`;
    return { ok: true, tradeId, players: legs.map((l) => l.web_name) };
  });
}
