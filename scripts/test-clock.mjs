// Shared by the waiver-era suites (not a suite itself; test-all lists suites
// explicitly). The real config carries real cutoff dates, so once a real
// cutoff passed, every "before the cutoff" step in those suites hit the live
// blackout and failed. This shifts every dated WAIVER cutoff so the first one
// sits 30 days from now, keeping their order and spacing. Rebid periods are
// left alone (Bid 1 is closed by the backfill regardless of its date).
const DAY = 24 * 60 * 60 * 1000;

/** @param {any} cfg a built league config; returns a copy, never mutates. */
export function withFutureCutoffs(cfg) {
  const dated = (cfg.periods ?? []).filter((p) => p.kind === "waiver" && p.cutoffAt);
  if (dated.length === 0) return cfg;
  const first = Math.min(...dated.map((p) => Date.parse(p.cutoffAt)));
  const shift = Date.now() + 30 * DAY - first;
  return {
    ...cfg,
    periods: cfg.periods.map((p) =>
      p.kind === "waiver" && p.cutoffAt
        ? { ...p, cutoffAt: new Date(Date.parse(p.cutoffAt) + shift).toISOString() }
        : p,
    ),
  };
}
