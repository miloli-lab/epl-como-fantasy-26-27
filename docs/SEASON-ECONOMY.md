# Season economy - the wallet model (v2 proposal)

> Status: DRAFT, 9 Jul 2026. Proposed by the league owner; amounts and waiver
> mechanics not yet ratified by the group. **Nothing here changes v1 or the
> Aug 2 auction night.** This doc exists so v2 is designed against a written
> spec and so v1 code leaves the right seams open.
> Implementation note, 11 Jul: the two v1 seams below are landed in source. Sales and trades carry an additive `stage` tag, and `/recap` plus `season_recap` records the leftover August war chest. A production recap smoke passed on 11 Jul; ongoing runtime evidence belongs in issue #23. The broader wallet model remains a proposal.

## The idea in one line

Each manager has ONE wallet for the whole season. Money unspent at any stage
rolls forward into the next stage; cash injections top it up at fixed points.

## The four spending moments

| Stage | When | Money in | Money out | Balance after |
|---|---|---|---|---|
| Auction one | Aug 2 | A1 = $3,000 starting budget | X1 auction spend | Y1 = A1 - X1 |
| Waiver window one | Aug - Jan | A2 = $500 injection (settled) | X2 waiver purchases | Y2 = Y1 + A2 - X2 |
| Auction two (rebid) | early Feb, after the real transfer window closes | A3 = $2,000 injection | X3 rebid spend | Y3 = Y2 + A3 - X3 |
| Waiver window two | Feb - May | A4 = $500 injection (settled) | X4 waiver purchases | season ends |

The $500 waiver injection is $500 total for the whole window (not $500 per month).

All amounts are league config, never code.

**A2 is live (8 Sep 2026).** `league.config.json` now carries `budgetTopUp`, the
running total of injections granted since the auction, set to `500` for waiver
window one. `walletBudget(cfg)` = `budget + budgetTopUp` is the season wallet;
`deriveManager` measures remaining against it, so every live surface - the board
strip, the ledger, max bid and the waiver form's bid cap - moved together in one
change and no wallet is stored on a row. Because it is a running total, A3 raises
it to `2500` and A4 to `3000`; it is never reset to the new grant alone. `budget`
stays $3,000 (A1) so the auction record and the valuations model keep the number
they were built around, and the Bid 1 archive is a frozen snapshot that still
shows the auction-night wallets.

## Retention at the rebid (the deliberate squeeze)

**DECIDED (owner ruling, Sep 2026).** At auction two a manager may retain any
player they own by paying that player's **recorded price** again, out of their
wallet. The recorded price is what the player was originally bought for: his
August auction price, or his winning bid if he was won on waivers.

For a player who has been **traded**, the recorded price is what the ORIGINAL
BUYER paid, and the manager holding him at the rebid is the one who pays it.
A midfielder bought for $380 and later traded still costs $380 to retain, and
his new owner pays that, not the manager who bought him. This follows from the
trade money model: a trade moves the player and his recorded price, never spend.

Everyone not retained goes back into the pool, with no money back for them.
**There is no retention cap (decided 9 Jul): retain as many players as you can
afford from your February pot.**

The February injection is $2,000, not $3,000. Same retention price, smaller
pot: a $1,000 August star cost 33% of the August budget but eats 50% of the
February base pot. Effect: bargain buys and saved money appreciate; heavy
spending on one star is taxed at the rebid. This is intended.

## Waivers (mechanics decided on the rules review call)

Between auctions, managers buy waivers to swap out injured or underperforming
players. Waiver spending draws on the same wallet, so it directly reduces
February firepower. Waivers run as **monthly sealed blind-bid windows**:

- Bids are due on the **last day of each month**; the first window lands at
  the **end of September**.
- Each manager submits sealed bids through their **own token link** (a private
  per-manager login - a random token, no password, no account). The highest
  bid on each player wins.
- **No cap** on how many players you bid on, and you **win every bid you win**,
  so you bid only where you genuinely want the player. You may **drop** a won
  player back to the pool but cannot re-bid within the same window.
- Results go out, managers accept or reject their wins and drop squad players
  to make room, and the shared board updates. Managers keep the app roster in
  sync with the official FPL Draft roster (a manual step that needs time).
- Build this **after** the auction; the first window is end of September.

Banking money is an intended strategy, not an exploit (decided 9 Jul): a
manager who goes cheap in August and arrives rich in February has earned
that position. There is no carry-over cap.

## Open questions (decide before v2 build)

1. Waiver window tie-break rule.
2. Rebid date: exact date in early February.
3. Roster shape between auctions: does 2 GK / 5 DEF / 5 MID / 3 FWD hold
   through waivers?

Resolved 9 Jul by the league owner: no retention cap (retain whatever you can
afford); no carry-over cap (banking money is an intended reward).

Resolved on the rules review call: injection amounts are $500 / $2,000 / $500
(all settled; the $500 windows are per-window totals, not per month); waivers
are monthly sealed blind-bid windows with per-manager token logins, no
per-window bid cap, win-all-you-win. A won-then-dropped player goes **back to
the pool** for the next round and the winning bid is **spent - no refund**. A
month with **no bids is simply a quiet month** - no rollover mechanic (unspent
budget just stays in the wallet). Trades are free and year-round with a group
veto vote (details in docs/PRD.md and the rulebook).

## Consequences for the build

**v1 (Aug 2) is unchanged mechanically.** Two forward-compatible adjustments
landed before the auction:

1. **The recap headlines leftover money (Y1).** `/recap` shows each manager's
   live war chest and `scripts/archive-recap.mjs` snapshots it into
   `season_recap` as the end-of-night number of record.
2. **Money events carry a stage.** Sales and trades now have an additive,
   non-null `stage` column defaulting to `auction-1`. Future waiver and
   injection rows can use `waivers-1`, `auction-2` and `waivers-2` without
   untangling August's rows.

**v2 additions this model implies** (all fit the existing derive-from-ledger
rule: balances are never stored, always derived from the transaction log):

- New transaction types in the ledger: injection, waiver purchase, retention.
- Config gains a stages array: dates, injection amounts, waiver rules.
- Retention flow at rebid setup: pick keepers at August prices, releases
  return to the pool, budgets derive as Y2 + A3 - retained salaries.
- The max-bid reserve rule needs a February variant (open slots against the
  rebid pot, retained players excluded).
- The board's budget panel becomes stage-aware (shows current wallet, not
  "remaining of $3,000").
