"use client";

// The console - the auctioneer's screen, the only writer. CHARCOAL skin
// (globals.css .console scope) laid out to match the approved mockup: a top
// status strip, a two-column working area (current lot + sale entry on the
// left, up-next/nominations + night progress on the right), and a bottom TV
// bar. Restyle only - every data-testid, write() call, and piece of logic
// below is unchanged from the skeleton; see the HARD CONSTRAINT note in the
// build ticket. Part 2 adds the trade-entry form (the engine already existed
// via POST /api/trade; this file only adds the missing UI for it).
//
// Token: read from localStorage key 'commissionerToken', settable via the
// input at the top; sent as `Authorization: Bearer <token>` on every write.
//
// The live verdict line ports the handoff mockup's check() logic CLIENT-SIDE
// for instant feedback; the server (POST /api/draft) is the real defence and
// its response message is always surfaced verbatim.
//
// KNOWN PAYLOAD GAPS (skeleton scope - do not add payload fields here):
// - Per-position squad quotas are not in the payload, so "FWD full"
//   (position-ineligible) cannot be derived client-side; only the complete
//   squad case ("15/15") disables a button. The server still rejects
//   position-full sales.
// - The league minimum opening bid is not in the payload; the reserve figure
//   in the over-max message is derived as (remaining - maxBid)/(openSlots-1)
//   when openSlots > 1, and the clause is omitted otherwise.

import { useEffect, useRef, useState } from "react";
import type { ManagerState, StatePayload } from "@/lib/state";
import { usePolledPlayers } from "@/components/tv-common";
import { foldedIncludes } from "@/lib/text-core.mjs";

const TV_VIEWS = ["block", "reveal", "squads", "ledger", "paused"] as const;

// ---- Stage 6: waiver resolution panel + trade-pause banner ----------------
// (docs/DESIGN-WAIVERS.md 2.3, 4.2, screen H). The engine's own outcome shape
// (lib/waiver-engine-core.mjs computeResolution) is mirrored here locally
// rather than imported, since it is plain JS with JSDoc types, not a typed
// module this file can import from.

interface WaiverOutcomeRow {
  sequence: number;
  managerId: number;
  playerId: number;
  position: string;
  amount: number;
  outcome:
    | "won"
    | "player_taken"
    | "skipped_funds"
    | "skipped_position"
    | "skipped_capacity"
    | "lost_tie";
  price: number | null;
  /** The manager's OWN winning bid that consumed the slot or money this bid
   * needed. Set only by the priority engine; explanatory, never an input. */
  blockedByPlayerId?: number | null;
}


/** Plain-English reason for one outcome row, for the console table. */
function outcomeReason(o: WaiverOutcomeRow): string {
  switch (o.outcome) {
    case "won":
      return "won";
    case "lost_tie":
      return "lost the tie (equal bid, bigger purse)";
    case "player_taken":
      return "player already taken";
    case "skipped_position":
      return "no drop nominated in that position";
    case "skipped_capacity":
      return o.blockedByPlayerId != null
        ? `skipped: a higher-priority bid (player ${o.blockedByPlayerId}) already used this slot`
        : "skipped: no drop slot left in that position";
    case "skipped_funds":
      return o.blockedByPlayerId != null
        ? `skipped: a higher-priority bid (player ${o.blockedByPlayerId}) already used the money`
        : "skipped: not enough money left";
    default:
      return o.outcome;
  }
}

interface WaiverOutcomeManager {
  managerId: number;
  short: string;
}

interface WaiverResolveResult {
  ok: true;
  dryRun: boolean;
  applied: boolean;
  engine?: "priority" | "dollar";
  seed: string;
  winCount: number;
  formCount: number;
  bidCount: number;
  outcomes: WaiverOutcomeRow[];
  managers: WaiverOutcomeManager[];
}

function money(n: number | null | undefined): string {
  return n == null ? "?" : `$${n.toLocaleString()}`;
}

// ---- Stage 7: console operator additions (mockup H, docs/DESIGN-WAIVERS.md
// 3H) ------------------------------------------------------------------
// ManagerState (lib/state.ts) does not declare satOut in its TypeScript
// shape, but the runtime payload always carries it (lib/state-core.mjs sets
// it from managers.sat_out on every manager row). This file is scoped to
// only touch app/console/page.tsx and app/globals.css, so the field is read
// through this narrow local extension instead of widening the shared type.
type ManagerWithSatOut = ManagerState & { satOut?: boolean };

function isSatOut(m: ManagerState): boolean {
  return (m as ManagerWithSatOut).satOut === true;
}

/** Digits-only text input -> integer, treating empty as null (price) or 0 (cash). */
function digitsOnly(text: string): string {
  return text.replace(/[^0-9]/g, "");
}

/** Poll /api/state; setInterval + AbortController cleanup; version-gated. */
function usePolledState(): { payload: StatePayload | null; connected: boolean } {
  const [payload, setPayload] = useState<StatePayload | null>(null);
  const [connected, setConnected] = useState(true);
  const versionRef = useRef<number>(-1);
  const pollMs = payload?.pollMs ?? 2000;

  useEffect(() => {
    let disposed = false;
    let inFlight = false;

    async function tick() {
      // Skip this tick while the previous fetch is still in flight - no
      // pile-up of parallel requests on a slow or hung connection.
      if (inFlight) return;
      inFlight = true;
      // Bound every fetch to 2x the poll interval.
      const timeoutMs = pollMs * 2;
      let signal: AbortSignal;
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (typeof AbortSignal.timeout === "function") {
        signal = AbortSignal.timeout(timeoutMs);
      } else {
        const ctrl = new AbortController();
        timer = setTimeout(() => ctrl.abort(), timeoutMs);
        signal = ctrl.signal;
      }
      try {
        const res = await fetch("/api/state", { signal, cache: "no-store" });
        if (!res.ok) throw new Error(`state ${res.status}`);
        const data = (await res.json()) as StatePayload;
        if (disposed) return;
        setConnected(true);
        // Monotonic gate: an out-of-order slow response can never render
        // an older version over a newer one.
        if (data.version > versionRef.current) {
          versionRef.current = data.version;
          setPayload(data);
        }
      } catch {
        if (!disposed) setConnected(false);
      } finally {
        inFlight = false;
        if (timer != null) clearTimeout(timer);
      }
    }

    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      disposed = true;
      clearInterval(id);
    };
  }, [pollMs]);

  return { payload, connected };
}

interface VerdictState {
  kind: "idle" | "bad" | "ok";
  msg: string;
}

/** Port of the handoff mockup's check(): the validation MESSAGES are the spec. */
function checkVerdict(
  lot: StatePayload["currentLot"],
  mgr: ManagerState | null,
  price: number | null,
): VerdictState {
  if (!mgr && price == null) {
    return { kind: "idle", msg: "Select a winner and enter the price." };
  }
  if (!mgr) {
    return { kind: "idle", msg: "Now select the winning manager." };
  }
  if (price == null) {
    return { kind: "idle", msg: `${mgr.short} selected - enter the hammer price.` };
  }
  if (lot && lot.openBid != null && price < lot.openBid) {
    return {
      kind: "bad",
      msg: `✗ Below the Tier ${lot.tier ?? "?"} opening bid ($${lot.openBid}).`,
    };
  }
  if (mgr.maxBid != null && price > mgr.maxBid) {
    if (mgr.openSlots > 1) {
      // Reserve per open slot, derived from payload data only (see header).
      const reserve = Math.round((mgr.remaining - mgr.maxBid) / (mgr.openSlots - 1));
      return {
        kind: "bad",
        msg:
          `✗ Over ${mgr.short}'s max bid of $${mgr.maxBid.toLocaleString()} - ` +
          `they must keep $${reserve} per open slot. Rejected.`,
      };
    }
    return {
      kind: "bad",
      msg: `✗ Over ${mgr.short}'s max bid of $${mgr.maxBid.toLocaleString()}. Rejected.`,
    };
  }
  return {
    kind: "ok",
    msg:
      `✓ Legal - ${mgr.short} pays $${price.toLocaleString()}, ` +
      `leaving $${(mgr.remaining - price).toLocaleString()}.`,
  };
}

export default function Console() {
  const { payload, connected } = usePolledState();
  // The whole-pool payload (#65): powers the phase-2 nominate-by-name search.
  // Read-only, version-gated, so a just-sold player drops out of the results.
  const { payload: playersPayload, connected: playersConnected } = usePolledPlayers();
  const [token, setToken] = useState("");
  const [winnerSlot, setWinnerSlot] = useState<number | null>(null);
  const [priceText, setPriceText] = useState("");
  // Phase-2 nomination search (#65): a free-text query over unsold players plus
  // the id the auctioneer has picked to put on the block (replaces the old raw
  // player-id input).
  const [nomQuery, setNomQuery] = useState("");
  const [selectedNomId, setSelectedNomId] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  // ---- trade-entry form (Part 2) ----
  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeManagerA, setTradeManagerA] = useState("");
  const [tradeManagerB, setTradeManagerB] = useState("");
  const [tradePlayersAToB, setTradePlayersAToB] = useState<number[]>([]);
  const [tradePlayersBToA, setTradePlayersBToA] = useState<number[]>([]);
  const [tradeCashAText, setTradeCashAText] = useState("");
  const [tradeCashBText, setTradeCashBText] = useState("");
  const [tradeReason, setTradeReason] = useState("");
  // #24: a cash-only trade has no natural idempotency key, so a fast double
  // click on Submit could otherwise fire two identical POSTs before React
  // re-renders the disabled button. A ref is synchronous (unlike state), so
  // checking + setting it at the very top of the handler blocks the second
  // click before anything else runs, not just once the busy state lands.
  const submittingRef = useRef(false);

  // ---- waiver resolution panel (Stage 6) ----
  const [waiverBusy, setWaiverBusy] = useState(false);
  const [waiverResult, setWaiverResult] = useState<WaiverResolveResult | null>(null);
  const [waiverError, setWaiverError] = useState<string | null>(null);

  // ---- Stage 7: build-queue button (mockup H item 1) ----
  const [buildBusy, setBuildBusy] = useState(false);
  const [buildConfirmMsg, setBuildConfirmMsg] = useState<string | null>(null);

  // ---- Stage 7: sit-out toggles (mockup H item 2) ----
  const [sitOutBusySlot, setSitOutBusySlot] = useState<number | null>(null);

  // ---- Stage 7: recent-lots per-lot void (mockup H item 4) ----
  const [voidBusySaleId, setVoidBusySaleId] = useState<number | null>(null);
  const [voidedMsgBySaleId, setVoidedMsgBySaleId] = useState<Record<number, string>>({});

  useEffect(() => {
    setToken(window.localStorage.getItem("commissionerToken") ?? "");
  }, []);

  const lot = payload?.currentLot ?? null;
  const lotId = lot?.id ?? null;

  // A stale selection must never survive a lot change: clear the picked
  // winner, the typed price, and any in-progress nomination search whenever the
  // lot on the block changes (e.g. a nomination just landed).
  useEffect(() => {
    setWinnerSlot(null);
    setPriceText("");
    setNomQuery("");
    setSelectedNomId(null);
  }, [lotId]);

  const managers = payload?.managers ?? [];

  // Trades pause from a waiver's cutoff until its results publish (docs/
  // DESIGN-WAIVERS.md 2.3): "resolving" covers the window once the engine has
  // been kicked off; a still-"open" period past its own cutoff covers the gap
  // between the clock passing and the commissioner actually running it.
  const currentPeriod = payload?.currentPeriod ?? null;
  const cutoffPassed =
    currentPeriod?.cutoffAt != null && new Date(currentPeriod.cutoffAt).getTime() <= Date.now();
  const tradesPaused =
    currentPeriod?.kind === "waiver" &&
    (currentPeriod.status === "resolving" || (currentPeriod.status === "open" && cutoffPassed));
  const winner = managers.find((m) => m.slot === winnerSlot) ?? null;
  const priceDigits = digitsOnly(priceText);
  const price = priceDigits ? parseInt(priceDigits, 10) : null;
  const verdict = checkVerdict(lot, winner, price);

  // ---- phase-2 nominate-by-name search (#65) ----
  // Match unsold players against the query (display name or raw name), most
  // last-season points first so marquee names surface. A short list keeps the
  // operator screen usable; a >=2 char floor avoids dumping the whole pool.
  // Stage 7 / mockup H item 3: matching folds diacritics on both sides
  // (foldedIncludes, lib/text-core.mjs) so typing plain ASCII (e.g. "sesko")
  // finds accented names ("Šeško") as stored; the display below always keeps
  // the true spelling.
  const nomQ = nomQuery.trim();
  const nomMatches =
    nomQ.length >= 2 && playersPayload
      ? playersPayload.players
          .filter(
            (p) =>
              !p.sold &&
              (foldedIncludes(`${p.displayName ?? ""}`, nomQ) ||
                foldedIncludes(`${p.name ?? ""}`, nomQ)),
          )
          .sort((a, b) => (b.pts ?? 0) - (a.pts ?? 0))
          .slice(0, 8)
      : [];
  const selectedNom =
    selectedNomId != null
      ? playersPayload?.players.find((p) => p.id === selectedNomId) ?? null
      : null;

  // A manager picked on one side of a trade must never linger as an option
  // (or an owned-player list) on the other side.
  useEffect(() => {
    setTradePlayersAToB([]);
  }, [tradeManagerA]);
  useEffect(() => {
    setTradePlayersBToA([]);
  }, [tradeManagerB]);

  const tradeMgrA = managers.find((m) => String(m.id) === tradeManagerA) ?? null;
  const tradeMgrB = managers.find((m) => String(m.id) === tradeManagerB) ?? null;
  const tradeCashA = tradeCashAText ? parseInt(digitsOnly(tradeCashAText), 10) || 0 : 0;
  const tradeCashB = tradeCashBText ? parseInt(digitsOnly(tradeCashBText), 10) || 0 : 0;
  const tradeHasMovement =
    tradePlayersAToB.length > 0 ||
    tradePlayersBToA.length > 0 ||
    tradeCashA > 0 ||
    tradeCashB > 0;
  // Client-side, only guard against obviously-empty submits; the server is
  // the real defence (ownership, budgets, quotas, squad size).
  const tradeValid =
    tradeManagerA !== "" && tradeManagerB !== "" && tradeManagerA !== tradeManagerB && tradeHasMovement;

  function saveToken(v: string) {
    setToken(v);
    window.localStorage.setItem("commissionerToken", v);
  }

  /** Every write: bearer token, then ALWAYS surface the server's message. */
  async function write(
    path: string,
    method: string,
    body?: Record<string, unknown>,
  ): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
    if (!token) {
      // Client-side: no token has been set at all.
      setStatus("Set the commissioner token first.");
      return { ok: false, data: null };
    }
    setBusy(true);
    try {
      const res = await fetch(path, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 401) {
        // Server-side: a token WAS sent and the server refused it.
        setStatus("Token rejected - check the commissioner token.");
      } else {
        const msg =
          (typeof data?.message === "string" && data.message) ||
          (typeof data?.error === "string" && data.error) ||
          (res.ok ? "Done." : `Request failed (HTTP ${res.status}).`);
        setStatus(`${res.ok ? "✓" : "✗"} ${msg}`);
      }
      return { ok: res.ok, data };
    } catch {
      setStatus("Network error - request failed.");
      return { ok: false, data: null };
    } finally {
      setBusy(false);
    }
  }

  async function recordSale() {
    if (!lot || !winner || price == null) return;
    const { ok } = await write("/api/draft", "POST", {
      playerId: lot.id,
      managerId: winner.id,
      price,
    });
    if (ok) {
      setWinnerSlot(null);
      setPriceText("");
    }
  }

  /** Phase-2 (#65): put the searched-and-selected player on the block. Sends
   * the same nominate action the old numeric input did; the server validates
   * the turn, that the player exists and is unsold, and puts it on the block. */
  async function nominate() {
    if (selectedNomId == null || payload?.nominationTurn == null) return;
    const { ok } = await write("/api/lot", "POST", {
      action: "nominate",
      playerId: selectedNomId,
      managerSlot: payload.nominationTurn,
    });
    if (ok) {
      setNomQuery("");
      setSelectedNomId(null);
    }
  }

  function toggleTradePlayer(side: "a" | "b", playerId: number) {
    const setFn = side === "a" ? setTradePlayersAToB : setTradePlayersBToA;
    setFn((prev) =>
      prev.includes(playerId) ? prev.filter((id) => id !== playerId) : [...prev, playerId],
    );
  }

  function resetTradeForm() {
    setTradeManagerA("");
    setTradeManagerB("");
    setTradePlayersAToB([]);
    setTradePlayersBToA([]);
    setTradeCashAText("");
    setTradeCashBText("");
    setTradeReason("");
    setTradeOpen(false);
  }

  async function submitTrade() {
    // See the #24 comment on submittingRef above: this check + set must be
    // the very first thing the handler does, before any await.
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      const { ok } = await write("/api/trade", "POST", {
        managerA: parseInt(tradeManagerA, 10),
        managerB: parseInt(tradeManagerB, 10),
        playersAToB: tradePlayersAToB,
        playersBToA: tradePlayersBToA,
        cashAToB: tradeCashA,
        cashBToA: tradeCashB,
        reason: tradeReason.trim() || undefined,
      });
      // Reset on success so a late, accidental second click has nothing
      // left to resubmit.
      if (ok) resetTradeForm();
    } finally {
      submittingRef.current = false;
    }
  }

  /** POST /api/waiver/resolve (dry run or real). Mirrors write()'s pattern:
   * the top status strip always gets the server's message; this panel also
   * keeps its own copy of the last result/rejection so the outcome table
   * renders without scrolling back up to the status line. */
  async function runWaiverResolve(dryRun: boolean) {
    setWaiverBusy(true);
    setWaiverError(null);
    try {
      const { ok, data } = await write("/api/waiver/resolve", "POST", dryRun ? { dryRun: true } : {});
      if (ok && data) {
        setWaiverResult(data as unknown as WaiverResolveResult);
      } else {
        setWaiverResult(null);
        const msg = typeof data?.message === "string" ? data.message : "Resolution failed.";
        setWaiverError(msg);
      }
    } finally {
      setWaiverBusy(false);
    }
  }

  /** POST /api/lot {action: "build_queue"} (mockup H item 1). Confirm-gated,
   * same window.confirm idiom as "End phase one" / "Undo last". On success
   * the route returns the shuffled queue itself, so the lot count is shown
   * immediately without waiting on the next poll; the board still refreshes
   * from the poll regardless. */
  async function buildQueue() {
    if (
      !window.confirm(
        "Build the lot queue and open lot 1? This shuffles the pool by tier and cannot be re-run once a sale or no-bid is recorded.",
      )
    ) {
      return;
    }
    setBuildBusy(true);
    setBuildConfirmMsg(null);
    try {
      const { ok, data } = await write("/api/lot", "POST", { action: "build_queue" });
      if (ok) {
        const queue = data && Array.isArray(data.queue) ? data.queue : null;
        setBuildConfirmMsg(
          queue
            ? `Queue built, ${queue.length} lots ordered. Lot 1 is now on the block.`
            : "Queue built. Lot 1 is now on the block.",
        );
      }
    } finally {
      setBuildBusy(false);
    }
  }

  /** POST /api/manager/sit-out (mockup H item 2). The row re-renders itself
   * from the next poll (payload.managers[].satOut); this only tracks which
   * slot is mid-request so a double click cannot fire twice. */
  async function toggleSitOut(m: ManagerState) {
    if (sitOutBusySlot != null) return;
    setSitOutBusySlot(m.slot);
    try {
      await write("/api/manager/sit-out", "POST", {
        managerId: m.id,
        satOut: !isSatOut(m),
      });
    } finally {
      setSitOutBusySlot(null);
    }
  }

  /** DELETE /api/draft/:id (mockup H item 4, "skip-aware undo" per-lot half).
   * Confirm-gated with a reason prompt, same idiom as the other dangerous
   * console actions. Voids exactly this sale and leaves the queue position
   * alone - no walking back the no-bid lots recorded after it (that reopen
   * half is a separate follow-up, noted in the panel below). */
  async function voidLot(saleId: number, label: string) {
    if (voidBusySaleId != null) return;
    if (!window.confirm(`Void ${label}? This cannot be undone from here.`)) return;
    const reason = window.prompt(`Reason for voiding ${label}:`, "");
    if (reason == null) return;
    setVoidBusySaleId(saleId);
    try {
      const { ok, data } = await write(`/api/draft/${saleId}`, "DELETE", { reason });
      if (ok) {
        const msg =
          (data && typeof data.message === "string" && data.message) ||
          `${label} voided. Player returned to the pool.`;
        setVoidedMsgBySaleId((prev) => ({ ...prev, [saleId]: msg }));
      }
    } finally {
      setVoidBusySaleId(null);
    }
  }

  // Night progress, derived from what the payload carries (managers[].squad
  // is the FULL owned list, not just recent sales). No-bid count is NOT
  // derivable from the payload (needs lot_events) - omitted.
  const soldCount = managers.reduce((n, m) => n + m.squad.length, 0);
  const totalSpend = managers.reduce((n, m) => n + m.spent, 0);
  const squadsComplete = managers.filter((m) => m.squadComplete).length;
  const tier1Remaining = payload
    ? (["GK", "DEF", "MID", "FWD"] as const).reduce(
        (n, p) => n + (payload.pool[p]?.[1] ?? 0),
        0,
      )
    : 0;

  const nominatorShort =
    payload?.nominationTurn != null
      ? managers.find((m) => m.slot === payload.nominationTurn)?.short ?? null
      : null;

  // Stage 7 / mockup H item 1: the button disables itself the moment any
  // sale exists this auction, so build_queue can never be re-run mid
  // auction from the console (the API also rejects this server-side).
  const queueAlreadyBuilt =
    (payload?.recentSales?.length ?? 0) > 0 || payload?.currentLot != null;

  return (
    <main data-testid="console-page" className="screen console">
      <h1 className="con-h1">Console</h1>

      {/* ---- top status strip ---- */}
      <div className="con-status">
        <label>
          token{" "}
          <input
            data-testid="token-input"
            type="password"
            value={token}
            onChange={(e) => saveToken(e.target.value)}
          />
        </label>
        <span data-testid="phase">phase {payload?.phase ?? "?"}</span>
        <span data-testid="paused">{payload?.paused ? "PAUSED" : "running"}</span>
        <button
          data-testid="pause-toggle"
          className="con-btn quiet"
          onClick={() =>
            write("/api/lot", "POST", { action: payload?.paused ? "resume" : "pause" })
          }
        >
          {payload?.paused ? "Resume" : "Pause"}
        </button>
        <span data-testid="poll-status">
          {connected ? "connected" : "connection lost - retrying"}
        </span>
        <span className={`con-live ${connected ? "on" : "off"}`}>
          <i className="con-dot" />
          {connected ? "BOARD LIVE" : "OFFLINE"}
        </span>
      </div>
      <p data-testid="write-status" className="write-status">
        {status || "no writes yet"}
      </p>

      {/* ---- Stage 7 / mockup H item 1: build queue button ---- */}
      <section className="con-setup-panel" data-testid="build-queue-panel">
        <h2 className="con-colh">Auction setup</h2>
        <button
          data-testid="build-queue"
          className="con-btn primary"
          disabled={queueAlreadyBuilt || buildBusy || busy}
          onClick={buildQueue}
        >
          Build queue + open lot 1
        </button>
        <p className="con-setup-sub">
          {queueAlreadyBuilt
            ? "Disabled: a sale is already on record or a lot is already on the block, so the queue cannot be rebuilt from here."
            : "Shuffles within tiers, price descending, and puts the first lot on the block. Disables itself the moment any sale exists."}
        </p>
        {buildConfirmMsg && (
          <p className="con-setup-confirm" data-testid="build-queue-confirm">
            {buildConfirmMsg}
          </p>
        )}
      </section>

      {/* ---- Stage 7 / mockup H item 2: sit-out toggles ---- */}
      <section className="con-setup-panel" data-testid="sitout-panel">
        <h2 className="con-colh">Manager availability</h2>
        <div className="con-switchrow">
          {managers.map((m) => {
            const satOut = isSatOut(m);
            return (
              <div key={m.slot} className="con-switch-item">
                <span className="con-switch-lab">{m.short}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={satOut}
                  aria-label={`${m.short} sat out`}
                  data-testid={`sitout-toggle-${m.slot}`}
                  className={`con-switch${satOut ? " on" : ""}`}
                  disabled={sitOutBusySlot === m.slot}
                  onClick={() => toggleSitOut(m)}
                >
                  <span className="con-switch-knob" />
                </button>
              </div>
            );
          })}
        </div>
        <p className="con-setup-sub">
          Ticked managers are sat out: greyed in the sale-entry picker below, skipped in the
          phase-2 nomination rotation, and hidden from the waiver form&apos;s manager dropdown.
          Untick to rejoin instantly, mid auction.
        </p>
      </section>

      <div className="con-grid">
        {/* ---- LEFT: current lot + sale entry ---- */}
        <section className="con-col">
          <h2 className="con-colh">Current lot - record the sale</h2>
          {lot ? (
            <div className="con-lotline">
              <span className="nm" data-testid="lot-name">
                {lot.displayName}
              </span>
              <span className="chip">
                T{lot.tier ?? "?"} - opens {money(lot.openBid)}
              </span>
              <span className="con-lotmeta">
                {lot.position} - {lot.teamShort ?? "?"}
              </span>
            </div>
          ) : (
            <p data-testid="lot-empty">No lot on the block.</p>
          )}

          <div className="con-mgr8">
            {managers.map((m) => {
              const size = m.squad.length + m.openSlots;
              const satOut = isSatOut(m);
              // Only squad-complete ineligibility is derivable client-side;
              // position-full ("FWD full") needs quotas the payload lacks.
              // Stage 7 / mockup H item 2: a sat-out manager still renders in
              // this picker (the record stays visible) but is greyed and
              // non-clickable, same as the squad-complete case.
              const disabled = m.squadComplete || satOut;
              const selected = winnerSlot === m.slot;
              const sub = satOut
                ? "sat out"
                : m.squadComplete
                  ? `${m.squad.length}/${size}`
                  : `max ${money(m.maxBid)}`;
              return (
                <button
                  key={m.slot}
                  data-testid={`manager-btn-${m.slot}`}
                  disabled={disabled}
                  className={`con-mgrbtn${selected ? " sel" : ""}${disabled ? " off" : ""}`}
                  onClick={() => setWinnerSlot(m.slot)}
                >
                  <span className="s">{m.short}</span>
                  <span className="x">{sub}</span>
                </button>
              );
            })}
          </div>

          <div className="con-pricerow">
            <input
              data-testid="price-input"
              className="con-priceinput"
              inputMode="numeric"
              placeholder="hammer price"
              value={priceText}
              onChange={(e) => setPriceText(e.target.value)}
            />
          </div>
          <p data-testid="verdict" className={`con-verdpill verdict ${verdict.kind}`}>
            {verdict.msg}
          </p>

          <div className="con-btnrow">
            <button
              data-testid="record-sale"
              className="con-btn primary"
              disabled={verdict.kind !== "ok" || !lot || busy}
              onClick={recordSale}
            >
              Record sale
            </button>
            <button
              data-testid="no-bid"
              className="con-btn quiet"
              disabled={busy}
              onClick={() => write("/api/lot", "POST", { action: "no_bid" })}
            >
              No bid
            </button>
            <button
              data-testid="trade-open"
              className="con-btn quiet"
              onClick={() => (tradeOpen ? resetTradeForm() : setTradeOpen(true))}
            >
              {tradeOpen ? "Close trade form" : "Enter a trade"}
            </button>
            <button
              data-testid="undo-sale"
              className="con-btn quiet"
              disabled={busy || !payload?.recentSales?.length}
              title={
                payload?.recentSales?.length ? undefined : "No sale visible to undo yet"
              }
              onClick={() => {
                // Double-submit guard: pin the undo to the newest sale this
                // console has SEEN (recentSales is newest-first). The server
                // rejects with stale_undo if the last sale changed meanwhile.
                // The button is disabled until a sale is visible, so there is
                // never an unguarded DELETE.
                const expectedSaleId = payload?.recentSales?.[0]?.saleId;
                if (expectedSaleId == null) return;
                if (window.confirm("Undo the last sale?")) {
                  write("/api/draft/latest", "DELETE", { expectedSaleId });
                }
              }}
            >
              Undo last
            </button>
          </div>

          {/* ---- trade-entry form: revealed by "Enter a trade" (#24 guard
              on submit lives in submitTrade above) ---- */}
          {tradeOpen && (
            <div className="con-trade">
              {tradesPaused && (
                <p className="con-waiver-pause" data-testid="trade-pause-banner">
                  Trades are paused while {currentPeriod?.label} resolves; they reopen when the
                  results publish.
                </p>
              )}
              <div className="con-traderow">
                <div className="con-tradecol">
                  <label className="con-tlabel">
                    Manager A
                    <select
                      data-testid="trade-manager-a"
                      value={tradeManagerA}
                      onChange={(e) => setTradeManagerA(e.target.value)}
                    >
                      <option value="">Select...</option>
                      {managers
                        .filter((m) => String(m.id) !== tradeManagerB)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.short}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="con-plist">
                    {!tradeMgrA ? (
                      <p className="con-tempty">Select a manager.</p>
                    ) : tradeMgrA.squad.length === 0 ? (
                      <p className="con-tempty">No owned players.</p>
                    ) : (
                      tradeMgrA.squad.map((p) => (
                        <label key={p.playerId} className="con-ptoggle">
                          <input
                            type="checkbox"
                            data-testid={`trade-player-${p.playerId}`}
                            checked={tradePlayersAToB.includes(p.playerId)}
                            onChange={() => toggleTradePlayer("a", p.playerId)}
                          />
                          {p.displayName ?? p.name} ({p.position}) {money(p.price)}
                        </label>
                      ))
                    )}
                  </div>
                  <label className="con-tlabel">
                    Cash A to B
                    <input
                      data-testid="trade-cash-a"
                      inputMode="numeric"
                      placeholder="0"
                      value={tradeCashAText}
                      onChange={(e) => setTradeCashAText(e.target.value)}
                    />
                  </label>
                </div>

                <div className="con-tradecol">
                  <label className="con-tlabel">
                    Manager B
                    <select
                      data-testid="trade-manager-b"
                      value={tradeManagerB}
                      onChange={(e) => setTradeManagerB(e.target.value)}
                    >
                      <option value="">Select...</option>
                      {managers
                        .filter((m) => String(m.id) !== tradeManagerA)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.short}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="con-plist">
                    {!tradeMgrB ? (
                      <p className="con-tempty">Select a manager.</p>
                    ) : tradeMgrB.squad.length === 0 ? (
                      <p className="con-tempty">No owned players.</p>
                    ) : (
                      tradeMgrB.squad.map((p) => (
                        <label key={p.playerId} className="con-ptoggle">
                          <input
                            type="checkbox"
                            data-testid={`trade-player-${p.playerId}`}
                            checked={tradePlayersBToA.includes(p.playerId)}
                            onChange={() => toggleTradePlayer("b", p.playerId)}
                          />
                          {p.displayName ?? p.name} ({p.position}) {money(p.price)}
                        </label>
                      ))
                    )}
                  </div>
                  <label className="con-tlabel">
                    Cash B to A
                    <input
                      data-testid="trade-cash-b"
                      inputMode="numeric"
                      placeholder="0"
                      value={tradeCashBText}
                      onChange={(e) => setTradeCashBText(e.target.value)}
                    />
                  </label>
                </div>
              </div>

              <label className="con-tlabel con-treason">
                Reason (optional)
                <input
                  data-testid="trade-reason"
                  type="text"
                  value={tradeReason}
                  onChange={(e) => setTradeReason(e.target.value)}
                />
              </label>

              <div className="con-btnrow">
                <button
                  data-testid="trade-submit"
                  className="con-btn primary"
                  disabled={!tradeValid || busy || tradesPaused}
                  onClick={submitTrade}
                >
                  Submit trade
                </button>
                <button className="con-btn quiet" disabled={busy} onClick={resetTradeForm}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>

        {/* ---- RIGHT: up next / nominations + night progress ---- */}
        <section className="con-col">
          <h2 className="con-colh">Up next</h2>
          {payload?.phase === 2 ? (
            <div data-testid="up-next">
              <p data-testid="nomination-turn">
                Nomination: Manager {payload.nominationTurn ?? "?"}
                {nominatorShort ? ` (${nominatorShort})` : ""}
              </p>
              {/* #65: search the pool by name and put the called player on the
                  block. Replaces the raw player-id input - the auctioneer types
                  the name they hear called, picks the match, and nominates. */}
              <div className="con-nom">
                <input
                  data-testid="nominate-search"
                  className="con-nominput"
                  type="text"
                  placeholder="search a player by name..."
                  value={nomQuery}
                  onChange={(e) => {
                    setNomQuery(e.target.value);
                    setSelectedNomId(null);
                  }}
                  aria-label="Search a player to nominate"
                />
                {selectedNomId == null && nomMatches.length > 0 && (
                  <ul className="con-nomlist" data-testid="nominate-results">
                    {nomMatches.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          data-testid={`nominate-result-${p.id}`}
                          className="con-nomitem"
                          onClick={() => {
                            setSelectedNomId(p.id);
                            setNomQuery(p.displayName ?? p.name ?? "");
                          }}
                        >
                          <span className="nm">{p.displayName ?? p.name ?? "?"}</span>
                          <span className="con-nommeta">
                            {p.position} - {p.teamShort ?? "?"} - T{p.tier ?? "?"}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {/* Distinguish the empty states so the box never reads "no such
                    player" when the truth is "pool not loaded yet" or "type
                    more" (a live auctioneer must trust an empty result). */}
                {selectedNomId == null && nomQ.length >= 1 && playersPayload == null && (
                  <p className="con-tempty" data-testid="nominate-loading">
                    {playersConnected ? "Loading the player pool..." : "Connection lost - retrying..."}
                  </p>
                )}
                {selectedNomId == null && playersPayload != null && nomQ.length === 1 && (
                  <p className="con-tempty">Type at least 2 letters to search.</p>
                )}
                {selectedNomId == null && playersPayload != null && nomQ.length >= 2 && nomMatches.length === 0 && (
                  <p className="con-tempty" data-testid="nominate-noresults">
                    No unsold player matches &quot;{nomQuery.trim()}&quot;.
                  </p>
                )}
                {selectedNom && (
                  <p className="con-nomsel" data-testid="nominate-selected">
                    On the block: <strong>{selectedNom.displayName ?? selectedNom.name}</strong>{" "}
                    ({selectedNom.position} - {selectedNom.teamShort ?? "?"} - T{selectedNom.tier ?? "?"})
                  </p>
                )}
                <button
                  data-testid="nominate"
                  className="con-btn primary"
                  disabled={selectedNomId == null || payload.nominationTurn == null || busy}
                  onClick={nominate}
                >
                  Put on block
                </button>
              </div>
            </div>
          ) : (
            <ol data-testid="up-next" className="con-qlist">
              {(payload?.upNext ?? []).length === 0 && <li className="con-qrow">queue empty</li>}
              {(payload?.upNext ?? []).map((u) => (
                <li key={u.id} className="con-qrow">
                  {u.displayName} (T{u.tier ?? "?"})
                </li>
              ))}
            </ol>
          )}

          <h2 className="con-colh con-progh">Night progress</h2>
          <p data-testid="night-progress" className="con-prog">
            sold {soldCount} | spend {money(totalSpend)} | tier-1 left {tier1Remaining} |
            squads complete {squadsComplete}/{managers.length || "?"}
          </p>

          <div className="con-btnrow">
            <button
              data-testid="end-phase-one"
              className="con-btn blue"
              onClick={() => {
                if (window.confirm("End phase one and open nominations?")) {
                  write("/api/lot", "POST", { action: "end_phase_one" });
                }
              }}
            >
              End phase one
            </button>
          </div>
        </section>
      </div>

      {/* ---- Stage 7 / mockup H item 4: skip-aware undo, per-lot correction.
          Replaces walking back multiple lots to fix one sale: each recent
          sale gets its own void, confirm-gated with a reason prompt (DELETE
          /api/draft/[id]). The no-bid reopen half of the mockup is a
          follow-up (a no-bid lot has no sale row to key off), left as the
          muted note below. ---- */}
      <section className="con-recent-panel" data-testid="recent-lots-panel">
        <h2 className="con-colh">Recent lots</h2>
        {(payload?.recentSales ?? []).length === 0 ? (
          <p className="con-tempty">No sales recorded yet.</p>
        ) : (
          <div className="con-lotlist" data-testid="recent-lots-list">
            {(payload?.recentSales ?? []).slice(0, 10).map((s) => {
              // Waiver-era wins carry no lot number; label them as waiver signings.
              const label = s.lotNo != null ? `lot ${s.lotNo}` : "waiver signing";
              const msg = voidedMsgBySaleId[s.saleId];
              const time = new Date(s.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <div key={s.saleId} className="con-lotrow" data-testid={`recent-lot-${s.saleId}`}>
                  <div className="con-lotrow-main">
                    <span className="con-lotrow-no">{s.lotNo != null ? `Lot ${s.lotNo}` : "Waiver"}</span>
                    <span className="con-lotrow-name">{s.displayName ?? s.playerName}</span>
                    <span className="con-lotrow-meta">
                      {s.managerShort ?? "?"} - {money(s.price)} - {time}
                    </span>
                  </div>
                  <div className="con-lotrow-actions">
                    <button
                      type="button"
                      data-testid={`void-lot-${s.saleId}`}
                      className="con-btn ghost small"
                      disabled={busy || voidBusySaleId === s.saleId || msg != null}
                      onClick={() => voidLot(s.saleId, label)}
                    >
                      Void
                    </button>
                  </div>
                  {msg && (
                    <p className="con-lotrow-msg" data-testid={`void-lot-msg-${s.saleId}`}>
                      {msg}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <p className="con-tempty con-recent-note">
          No-bid lots reopen via nomination in phase 2.
        </p>
      </section>

      {/* ---- waiver resolution (Stage 6, only during a waiver period) ---- */}
      {currentPeriod?.kind === "waiver" && (
        <section className="con-waiver-panel" data-testid="waiver-panel">
          <h2 className="con-colh">Waiver resolution - {currentPeriod.label}</h2>
          <div className="con-btnrow">
            <button
              data-testid="waiver-dry-run"
              className="con-btn quiet"
              disabled={waiverBusy}
              onClick={() => runWaiverResolve(true)}
            >
              Dry run
            </button>
            <button
              data-testid="waiver-apply"
              className="con-btn blue"
              disabled={waiverBusy}
              onClick={() => {
                if (
                  window.confirm(
                    `Apply the waiver resolution for ${currentPeriod.label}? This writes sales and drops, closes the period and cannot be undone.`,
                  )
                ) {
                  runWaiverResolve(false);
                }
              }}
            >
              Apply resolution
            </button>
          </div>

          {waiverError && (
            <p className="con-waiver-error" data-testid="waiver-error">
              {waiverError}
            </p>
          )}

          {waiverResult && (
            <div data-testid="waiver-result">
              <p className="con-waiver-summary">
                {waiverResult.dryRun ? "Dry run" : "Applied"} - seed <code>{waiverResult.seed}</code>,{" "}
                {waiverResult.winCount} won of {waiverResult.bidCount} bids across{" "}
                {waiverResult.formCount} forms.
              </p>
              <table className="rb-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Manager</th>
                    <th>Player</th>
                    <th>Amount</th>
                    <th>Outcome</th>
                    <th>Why</th>
                    <th>Price</th>
                  </tr>
                </thead>
                <tbody>
                  {waiverResult.outcomes.slice(0, 20).map((o) => (
                    <tr key={o.sequence}>
                      <td>{o.sequence}</td>
                      <td>{waiverResult.managers.find((m) => m.managerId === o.managerId)?.short ?? o.managerId}</td>
                      <td>{o.playerId}</td>
                      <td>{money(o.amount)}</td>
                      <td>{o.outcome}</td>
                      <td>{outcomeReason(o)}</td>
                      <td>{money(o.price)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ---- bottom TV bar ---- */}
      <div className="con-tvbar">
        <span className="con-tvlabel">TV is showing</span>
        {TV_VIEWS.map((v) => (
          <button
            key={v}
            data-testid={`tv-${v}`}
            className={`con-tvopt${payload?.tvView === v ? " on" : ""}`}
            onClick={() => write("/api/lot", "POST", { action: "set_tv", view: v })}
          >
            {v}
          </button>
        ))}
      </div>

      <footer>
        <small data-testid="version">v{payload?.version ?? "-"}</small>
      </footer>
    </main>
  );
}
