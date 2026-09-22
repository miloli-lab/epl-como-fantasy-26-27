// PURE test suite for the BID PRIORITY engine (lib/waiver-engine-core.mjs
// computeResolutionPriority). No DB, and no real submissions are read: every
// league in here is synthetic, generated from a seeded random source.
//
// The headline test is EQUIVALENCE. Requirement A of the feature is that a
// form with no priority data, or whose priority equals its dollar order, must
// resolve EXACTLY as the original engine did, so that a manager who never
// resubmits is untouched. That is proved here by fuzzing thousands of random
// synthetic leagues through BOTH engines and comparing the outcome logs field
// by field, not by reasoning about the code.
//
// Usage: node scripts/test-waiver-priority.mjs
import { computeResolution, computeResolutionPriority } from "../lib/waiver-engine-core.mjs";

let failed = false;
function report(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
  if (!ok) failed = true;
}

/** Deterministic PRNG so a failure is always reproducible from its seed. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const POSITIONS = ["GK", "DEF", "MID", "FWD"];

/** A random synthetic league: managers, their drops, and their bids. */
function randomLeague(rand) {
  const managerCount = 2 + Math.floor(rand() * 5); // 2..6
  const freeAgents = [];
  for (let i = 0; i < 12; i++) {
    freeAgents.push({ playerId: 1000 + i, position: POSITIONS[Math.floor(rand() * 4)] });
  }
  const forms = [];
  for (let m = 1; m <= managerCount; m++) {
    const dropCount = Math.floor(rand() * 4); // 0..3
    const drops = [];
    for (let d = 0; d < dropCount; d++) {
      drops.push({
        playerId: 5000 + m * 10 + d,
        position: POSITIONS[Math.floor(rand() * 4)],
        priority: d + 1,
      });
    }
    const bidCount = Math.floor(rand() * 6); // 0..5
    const picked = new Set();
    const bids = [];
    for (let b = 0; b < bidCount; b++) {
      const fa = freeAgents[Math.floor(rand() * freeAgents.length)];
      if (picked.has(fa.playerId)) continue; // one bid per player per form
      picked.add(fa.playerId);
      bids.push({
        playerId: fa.playerId,
        position: fa.position,
        // Small amounts and a coarse ladder make exact ties common, which is
        // where the tie-break rules actually get exercised.
        amount: 1 + Math.floor(rand() * 8) * 10,
        bidOrder: bids.length + 1,
        preTaken: rand() < 0.08,
      });
    }
    forms.push({
      managerId: m,
      short: `M${m}`,
      startRemaining: Math.floor(rand() * 300),
      drops,
      bids,
    });
  }
  return forms;
}

/** Compare the fields that existed before priority shipped. */
function sameLog(a, b) {
  if (a.outcomes.length !== b.outcomes.length) return "outcome count";
  for (let i = 0; i < a.outcomes.length; i++) {
    const x = a.outcomes[i];
    const y = b.outcomes[i];
    for (const f of ["sequence", "managerId", "playerId", "amount", "outcome", "price", "droppedPlayerId", "budgetAfter"]) {
      if (x[f] !== y[f]) return `row ${i} field ${f}: ${x[f]} vs ${y[f]}`;
    }
  }
  const ma = [...a.managers].sort((p, q) => p.managerId - q.managerId);
  const mb = [...b.managers].sort((p, q) => p.managerId - q.managerId);
  for (let i = 0; i < ma.length; i++) {
    for (const f of ["paid", "endRemaining"]) {
      if (ma[i][f] !== mb[i][f]) return `manager ${ma[i].managerId} ${f}: ${ma[i][f]} vs ${mb[i][f]}`;
    }
    if (JSON.stringify(ma[i].released.slice().sort()) !== JSON.stringify(mb[i].released.slice().sort())) {
      return `manager ${ma[i].managerId} released set`;
    }
  }
  return null;
}

// =====================================================================
// 1. EQUIVALENCE FUZZ - requirement A
// =====================================================================
{
  const RUNS = 4000;
  let mismatch = null;
  let withBids = 0;
  for (let i = 0; i < RUNS && !mismatch; i++) {
    const rand = rng(i + 1);
    const forms = randomLeague(rand);
    if (forms.some((f) => f.bids.length > 0)) withBids++;
    const seed = `fuzz-${i}`;
    const oldResult = computeResolution({ forms, seed });
    // No priority data at all: the engine must read that as dollar order.
    const newResult = computeResolutionPriority({ forms, seed });
    const diff = sameLog(oldResult, newResult);
    if (diff) mismatch = `run ${i} (no priority): ${diff}`;
  }
  report(`equivalence: ${RUNS} synthetic leagues, no priority data`, mismatch === null, mismatch ?? `${withBids} had bids`);
}

{
  // Priority explicitly SET, equal to dollar order (amount desc, form order).
  const RUNS = 4000;
  let mismatch = null;
  for (let i = 0; i < RUNS && !mismatch; i++) {
    const rand = rng(100000 + i);
    const forms = randomLeague(rand);
    const seed = `fuzz-eq-${i}`;
    const oldResult = computeResolution({ forms, seed });
    const ranked = forms.map((f) => {
      const order = [...f.bids].sort((a, b) => b.amount - a.amount || a.bidOrder - b.bidOrder);
      const rankOf = new Map(order.map((b, idx) => [b.playerId, idx + 1]));
      return { ...f, bids: f.bids.map((b) => ({ ...b, priority: rankOf.get(b.playerId) })) };
    });
    const newResult = computeResolutionPriority({ forms: ranked, seed });
    const diff = sameLog(oldResult, newResult);
    if (diff) mismatch = `run ${i} (priority = dollar order): ${diff}`;
  }
  report(`equivalence: ${RUNS} synthetic leagues, priority set to dollar order`, mismatch === null, mismatch ?? "");
}

// =====================================================================
// 2. REQUIREMENT B - a lowball first choice beats the manager's own
//    higher-dollar fallback
// =====================================================================
{
  const forms = [{
    managerId: 1, short: "M1", startRemaining: 500,
    drops: [{ playerId: 900, position: "MID", priority: 1 }],
    bids: [
      { playerId: 10, position: "MID", amount: 5, bidOrder: 2, priority: 1 },  // Barcola
      { playerId: 11, position: "MID", amount: 50, bidOrder: 1, priority: 2 }, // Gross
    ],
  }];
  const r = computeResolutionPriority({ forms, seed: "b1" });
  const won = r.outcomes.filter((o) => o.outcome === "won");
  const blocked = r.outcomes.find((o) => o.playerId === 11);
  report("B: the $5 first choice wins and the $50 fallback is skipped",
    won.length === 1 && won[0].playerId === 10 && won[0].price === 5 &&
    blocked.outcome === "skipped_capacity",
    `won ${won.map((o) => o.playerId)}, fallback ${blocked.outcome}`);
  report("B: the log names the bid that used the slot",
    blocked.blockedByPlayerId === 10, `blockedBy ${blocked.blockedByPlayerId}`);
  report("B: the manager keeps the difference", r.managers[0].endRemaining === 495,
    `${r.managers[0].endRemaining}`);
  // Same league on the OLD engine takes the expensive one, which is the bug.
  const old = computeResolution({ forms, seed: "b1" });
  const oldWon = old.outcomes.filter((o) => o.outcome === "won");
  report("B: the old engine would have taken the $50 fallback instead",
    oldWon.length === 1 && oldWon[0].playerId === 11, `${oldWon.map((o) => o.playerId)}`);
}

// =====================================================================
// 3. REQUIREMENT C - between managers, dollars still decide
// =====================================================================
{
  const forms = [
    { managerId: 1, short: "M1", startRemaining: 500,
      drops: [{ playerId: 900, position: "MID", priority: 1 }],
      bids: [{ playerId: 10, position: "MID", amount: 5, bidOrder: 1, priority: 1 }] },
    { managerId: 2, short: "M2", startRemaining: 500,
      drops: [{ playerId: 901, position: "MID", priority: 1 }],
      bids: [{ playerId: 10, position: "MID", amount: 10, bidOrder: 1, priority: 1 }] },
  ];
  const r = computeResolutionPriority({ forms, seed: "c1" });
  const won = r.outcomes.find((o) => o.outcome === "won");
  report("C: the bigger bid wins a contested player, whatever priority says",
    won.managerId === 2 && won.price === 10, `manager ${won.managerId} at ${won.price}`);
  const loser = r.outcomes.find((o) => o.managerId === 1 && o.playerId === 10);
  report("C: the smaller bid reads as taken", loser.outcome === "player_taken", loser.outcome);
}

{
  // Exact tie: the smaller purse wins, exactly as the original engine does.
  const forms = [
    { managerId: 1, short: "M1", startRemaining: 120,
      drops: [{ playerId: 900, position: "FWD", priority: 1 }],
      bids: [{ playerId: 10, position: "FWD", amount: 60, bidOrder: 1, priority: 1 }] },
    { managerId: 2, short: "M2", startRemaining: 95,
      drops: [{ playerId: 901, position: "FWD", priority: 1 }],
      bids: [{ playerId: 10, position: "FWD", amount: 60, bidOrder: 1, priority: 1 }] },
  ];
  const r = computeResolutionPriority({ forms, seed: "tie" });
  const won = r.outcomes.find((o) => o.outcome === "won");
  const lost = r.outcomes.find((o) => o.outcome === "lost_tie");
  report("C: an exact tie goes to the smaller purse and the loser reads lost_tie",
    won.managerId === 2 && lost != null && lost.managerId === 1,
    `winner ${won.managerId}, loser ${lost?.managerId}`);
}

// =====================================================================
// 4. The blocked-then-freed case: a lower-priority bid held up by an
//    unresolved higher-priority one must resolve, not deadlock
// =====================================================================
{
  const forms = [
    { managerId: 1, short: "M1", startRemaining: 100,
      drops: [{ playerId: 900, position: "MID", priority: 1 }],
      bids: [
        { playerId: 10, position: "MID", amount: 100, bidOrder: 1, priority: 1 },
        { playerId: 11, position: "MID", amount: 30, bidOrder: 2, priority: 2 },
      ] },
    { managerId: 2, short: "M2", startRemaining: 500,
      drops: [{ playerId: 901, position: "MID", priority: 1 }],
      bids: [{ playerId: 10, position: "MID", amount: 150, bidOrder: 1, priority: 1 }] },
  ];
  const r = computeResolutionPriority({ forms, seed: "free" });
  const m1 = r.managers.find((m) => m.managerId === 1);
  report("blocked then freed: M1 loses his first choice and still lands his second",
    m1.wins.length === 1 && m1.wins[0].playerId === 11 && m1.endRemaining === 70,
    `${JSON.stringify(m1.wins)} remaining ${m1.endRemaining}`);
  // The original engine reaches the same place here, so this is also an A case.
  const old = computeResolution({ forms, seed: "free" });
  report("blocked then freed: identical to the original engine", sameLog(old, r) === null, sameLog(old, r) ?? "");
}

// =====================================================================
// 5. Money running out mid-resolution, with priority diverging
// =====================================================================
{
  const forms = [{
    managerId: 1, short: "M1", startRemaining: 60,
    drops: [
      { playerId: 900, position: "MID", priority: 1 },
      { playerId: 901, position: "MID", priority: 2 },
    ],
    bids: [
      { playerId: 10, position: "MID", amount: 10, bidOrder: 3, priority: 1 },
      { playerId: 11, position: "MID", amount: 50, bidOrder: 1, priority: 2 },
      { playerId: 12, position: "MID", amount: 40, bidOrder: 2, priority: 3 },
    ],
  }];
  const r = computeResolutionPriority({ forms, seed: "money" });
  const m = r.managers[0];
  const funded = r.outcomes.find((o) => o.playerId === 12);
  report("funds: takes the $10 first choice then the $50, and runs out for the $40",
    m.paid === 60 && m.wins.length === 2 &&
    m.wins.map((w) => w.playerId).sort().join() === "10,11" &&
    funded.outcome === "skipped_funds",
    `paid ${m.paid}, wins ${JSON.stringify(m.wins.map((w) => w.playerId))}, third ${funded.outcome}`);
}

// =====================================================================
// 6. Drop slots filling before later priorities, across positions
// =====================================================================
{
  const forms = [{
    managerId: 1, short: "M1", startRemaining: 1000,
    drops: [
      { playerId: 900, position: "MID", priority: 1 },
      { playerId: 901, position: "FWD", priority: 2 },
    ],
    bids: [
      { playerId: 10, position: "MID", amount: 5, bidOrder: 3, priority: 1 },
      { playerId: 11, position: "MID", amount: 90, bidOrder: 1, priority: 2 },
      { playerId: 12, position: "FWD", amount: 20, bidOrder: 2, priority: 3 },
      { playerId: 13, position: "GK", amount: 70, bidOrder: 4, priority: 4 },
    ],
  }];
  const r = computeResolutionPriority({ forms, seed: "slots" });
  const byPlayer = new Map(r.outcomes.map((o) => [o.playerId, o]));
  report("slots: one MID slot goes to the first choice, the pricier MID is capacity-skipped",
    byPlayer.get(10).outcome === "won" && byPlayer.get(11).outcome === "skipped_capacity",
    `${byPlayer.get(10).outcome} / ${byPlayer.get(11).outcome}`);
  report("slots: a different position is unaffected by the MID block",
    byPlayer.get(12).outcome === "won", byPlayer.get(12).outcome);
  report("slots: a bid with no nominated drop of that position can never win",
    byPlayer.get(13).outcome === "skipped_position", byPlayer.get(13).outcome);
}

// =====================================================================
// 7. Determinism: same inputs and seed, same answer, whatever the input order
// =====================================================================
{
  const rand = rng(424242);
  const forms = randomLeague(rand).map((f) => ({
    ...f,
    bids: f.bids.map((b, i) => ({ ...b, priority: f.bids.length - i })), // reversed
  }));
  const a = computeResolutionPriority({ forms, seed: "det" });
  const b = computeResolutionPriority({ forms: [...forms].reverse(), seed: "det" });
  const key = (r) => JSON.stringify(r.outcomes.map((o) => [o.managerId, o.playerId, o.outcome, o.price]).sort());
  report("determinism: shuffling the forms never changes the result", key(a) === key(b));
}

process.exit(failed ? 1 : 0);
