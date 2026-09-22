"use client";

// The rulebook (#52): a plain, scrolling rules document for the auction and
// the proposed season economy. This is deliberately NOT the scaled 1600x900
// TV canvas the board/squads/ledger screens use - it is prose, so it reads
// like a page, not a broadcast graphic. No data fetching and no polling: the
// rules are static content, not live room state. Content mirrors docs/PRD.md,
// league.config.json, docs/DATA-MODEL.md, and docs/SEASON-ECONOMY.md; those
// documents are the source of truth if this page and they ever disagree.

import Link from "next/link";
import { PhoneNav, useIsPhone } from "@/components/tv-common";

// ---- Diagrams (inline SVG, tokens only via the .rb-diagram classes in
// globals.css - never a hardcoded fill/stroke here). -------------------------

/** Diagram 1: Phase 1 offers Tiers 1-4 once; Tier 5 and anything unsold roll
 * into Phase 2's nomination rotation, which runs until every squad is full. */
function TwoPhaseDiagram() {
  return (
    <svg className="rb-diagram-svg" viewBox="0 0 760 210" role="img" aria-label="Two-phase auction flow">
      <rect className="rb-box" x="6" y="80" width="92" height="50" rx="8" />
      <text className="rb-label" x="52" y="109" textAnchor="middle">Pool frozen</text>

      <line className="rb-line" x1="98" y1="105" x2="126" y2="105" />
      <polygon className="rb-arrowhead" points="126,100 126,110 134,105" />

      <rect className="rb-box" x="134" y="20" width="224" height="170" rx="10" />
      <text className="rb-kicker" x="246" y="42" textAnchor="middle">PHASE 1</text>
      <text className="rb-label-strong" x="246" y="64" textAnchor="middle">Tiers 1-4, offered once</text>
      <text className="rb-label-mut" x="246" y="80" textAnchor="middle">price order, shuffled within tier</text>
      <line className="rb-line" x1="154" y1="96" x2="338" y2="96" />
      <text className="rb-label" x="246" y="120" textAnchor="middle">bid &rarr; SOLD</text>
      <text className="rb-label" x="246" y="142" textAnchor="middle">no bid &rarr; NO BID</text>
      <text className="rb-label-mut" x="246" y="158" textAnchor="middle">(unsold rolls to Phase 2)</text>
      <text className="rb-label-mut" x="246" y="178" textAnchor="middle">next name known only once a lot closes</text>

      <line className="rb-line" x1="358" y1="105" x2="386" y2="105" />
      <polygon className="rb-arrowhead" points="386,100 386,110 394,105" />
      <text className="rb-label-mut" x="376" y="95" textAnchor="middle">end of Tier 4</text>

      <rect className="rb-box" x="394" y="20" width="224" height="170" rx="10" />
      <text className="rb-kicker" x="506" y="42" textAnchor="middle">PHASE 2</text>
      <text className="rb-label-strong" x="506" y="64" textAnchor="middle">Nomination rotation</text>
      <text className="rb-label-mut" x="506" y="80" textAnchor="middle">Tier 5 + any unsold player</text>
      <text className="rb-label-mut" x="506" y="96" textAnchor="middle">must nominate if a slot is open</text>
      <text className="rb-label" x="506" y="128" textAnchor="middle">$1 min, runs until 15/15</text>

      <line className="rb-line" x1="618" y1="105" x2="646" y2="105" />
      <polygon className="rb-arrowhead" points="646,100 646,110 654,105" />

      <rect className="rb-accentbox" x="654" y="80" width="100" height="50" rx="8" />
      <text className="rb-label-strong" x="704" y="109" textAnchor="middle">15/15</text>
    </svg>
  );
}

/** Diagram 2: the reserve rule as a split bar - remaining budget minus the
 * carved-out reserve leaves the max bid - with the worked example labelled. */
function ReserveRuleDiagram() {
  return (
    <svg className="rb-diagram-svg" viewBox="0 0 760 150" role="img" aria-label="Max-bid reserve rule, worked example">
      <text className="rb-kicker" x="20" y="20">EXAMPLE: $500 REMAINING, 4 OPEN SLOTS (3 OTHER OPEN SLOTS)</text>

      <rect className="rb-chipbox" x="20" y="34" width="600" height="56" rx="10" />
      <text className="rb-label-strong" x="320" y="58" textAnchor="middle">MAX BID</text>
      <text className="rb-label" x="320" y="76" textAnchor="middle">$497</text>

      <rect className="rb-accentbox" x="628" y="34" width="72" height="56" rx="10" />
      <text className="rb-label-strong" x="664" y="58" textAnchor="middle">RESERVE</text>
      <text className="rb-label" x="664" y="76" textAnchor="middle">$3</text>

      <text className="rb-label-mut" x="20" y="112">reserve = minimum opening bid ($1) &times; other open slots (3) = $3</text>
      <text className="rb-label-mut" x="20" y="132">$500 remaining - $3 reserve = $497 max bid</text>
    </svg>
  );
}

/** Diagram 3: the tier ladder - T1 widest and highest opening bid at top,
 * stepping down to T5's league-wide $1 minimum. */
function TierLadderDiagram() {
  const rows = [
    { tier: "T1", band: "FPL price ≥ 12.0", bid: "Opens $50", x: 20, w: 680, accent: true },
    { tier: "T2", band: "FPL price ≥ 9.0", bid: "Opens $25", x: 52, w: 616, accent: false },
    { tier: "T3", band: "FPL price ≥ 7.0", bid: "Opens $10", x: 84, w: 552, accent: false },
    { tier: "T4", band: "over 5.5, under 7.0", bid: "Opens $5", x: 116, w: 488, accent: false },
    { tier: "T5", band: "5.5 and under", bid: "Opens $1", x: 148, w: 424, accent: false },
  ];
  return (
    <svg className="rb-diagram-svg" viewBox="0 0 760 350" role="img" aria-label="Tier ladder, opening bids by tier">
      {rows.map((r, i) => {
        const y = 20 + i * 62;
        return (
          <g key={r.tier}>
            <rect className={r.accent ? "rb-accentbox" : "rb-box"} x={r.x} y={y} width={r.w} height="50" rx="8" />
            <text className="rb-kicker" x={r.x + 16} y={y + 30}>{r.tier}</text>
            <text className="rb-label" x={r.x + 56} y={y + 30}>{r.band}</text>
            <text className="rb-label-strong" x={r.x + r.w - 18} y={y + 30} textAnchor="end">{r.bid}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** Diagram 4: the provisional season timeline - four spending moments on one
 * wallet that rolls forward, Aug through May. */
function SeasonTimelineDiagram() {
  const stops = [
    { x: 80, month: "AUG", label: "Auction 1", sub: "+$3,000" },
    { x: 290, month: "AUG - JAN", label: "Waiver window 1", sub: "+$500" },
    { x: 500, month: "FEB", label: "Rebid", sub: "+$2,000" },
    { x: 690, month: "FEB - MAY", label: "Waiver window 2", sub: "+$500" },
  ] as const;
  return (
    <svg className="rb-diagram-svg" viewBox="0 0 760 200" role="img" aria-label="Provisional season timeline, Aug to May">
      <line className="rb-line" x1="20" y1="70" x2="740" y2="70" />
      {stops.map((s) => (
        <g key={s.label}>
          <text className="rb-label-mut" x={s.x} y="34" textAnchor="middle">{s.month}</text>
          <circle className="rb-tierbar" cx={s.x} cy="70" r="6" />
          <line className="rb-line" x1={s.x} y1="76" x2={s.x} y2="98" />
          <text className="rb-label-strong" x={s.x} y="116" textAnchor="middle">{s.label}</text>
          <text className="rb-label-mut" x={s.x} y="132" textAnchor="middle">{s.sub}</text>
        </g>
      ))}
      <line className="rb-accentline" x1="20" y1="168" x2="712" y2="168" />
      <polygon className="rb-accentarrow" points="712,162 712,174 726,168" />
      <text className="rb-label-mut" x="380" y="190" textAnchor="middle">one wallet rolls forward for the whole season</text>
    </svg>
  );
}

// ---- Page body (shared by the phone and desktop wrappers below). -----------

function RulebookBody() {
  return (
    <>
      <header className="rb-header">
        <span className="rb-eyebrow">EPL COMO FANTASY</span>
        <h1 className="rb-title">Rulebook</h1>
        <p className="rb-subtitle">
          The v1 auction rules below are settled. The season-economy section at the end (v2) is a
          provisional proposal and does not affect the Aug 2 auction.
        </p>
      </header>

      <section className="rb-section">
        <div className="rb-kick">OVERVIEW</div>
        <h2 className="rb-h2">The war-room model</h2>
        <div className="rb-card rb-prose">
          <p>
            EPL Como Fantasy runs the league&apos;s live, in-person auction draft as a single,
            config-driven web tool. One shared page serves the TV in the room, laptops, and phones -
            there are no logins and no private data. Every screen shows only information any manager
            could already work out for themselves: every budget, every live max bid, every squad,
            the remaining player pool, and the full sale log.
          </p>
          <p>
            All screens poll the shared state roughly every 2 seconds. The auctioneer&apos;s console
            is the only screen that writes - everyone else is a read-only mirror of the same room.
          </p>
          <p>
            Season scoring does not live here. Once the auction ends, each manager enters their squad
            on the official FPL Draft site, and the season is scored there.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">THE BASICS</div>
        <h2 className="rb-h2">Budget and squad</h2>
        <div className="rb-card rb-prose">
          <p>
            Eight managers each start the draft with $3,000 of auction money. Each manager must fill
            a 15-player squad: 2 goalkeepers, 5 defenders, 5 midfielders, 3 forwards.
          </p>
          <p>
            None of these numbers are hardcoded. Manager count, budget, and squad shape all come from
            the league configuration - manager count is even derived from the length of the roster
            list. If the league changes any of these before draft day, the tool follows the config.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">HOW THE DRAFT RUNS</div>
        <h2 className="rb-h2">The two-phase auction</h2>
        <div className="rb-card rb-prose">
          <p>
            <strong>Phase 1 (Tiers 1-4):</strong> every player in Tiers 1 to 4 is offered exactly once,
            in order of FPL price from highest to lowest, shuffled within each price tier so the order
            is not fully predictable. Bidding happens by voice in the room; the auctioneer records the
            winning manager and price. If nobody bids, the player is marked NO BID and stays available
            for Phase 2 - there is no ad-hoc re-queuing mid-phase. The room only learns the next
            player&apos;s name once the current lot closes. Phase 1 ends at the end of Tier 4.
          </p>
          <p>
            <strong>Phase 2 (nomination):</strong> once Tier 4 is done, the auctioneer triggers phase 2.
            It covers all of Tier 5 plus any unsold or NO BID players from the earlier tiers. Managers
            take turns nominating in a fixed rotation, skipping any manager whose squad is already full;
            a manager with an open slot must nominate (no passing). A nominated player goes up at a
            minimum opening bid of $1. The nomination continues until every squad reaches 15 of 15.
          </p>
          <div className="rb-diagram">
            <TwoPhaseDiagram />
            <div className="rb-diagram-caption">
              Phase 1 offers Tiers 1-4 once; Tier 5 and anything unsold roll into Phase 2&apos;s
              nomination rotation.
            </div>
          </div>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">PRICING</div>
        <h2 className="rb-h2">Tiers and opening bids</h2>
        <div className="rb-card rb-prose">
          <p>
            Every player&apos;s tier is set by their FPL price, and each tier carries a minimum
            opening bid. These are the league&apos;s current defaults - all are editable in config:
          </p>
          <table className="rb-table">
            <thead>
              <tr>
                <th>Tier</th>
                <th>FPL price</th>
                <th>Opening bid</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Tier 1</td><td>&ge; 12.0</td><td>$50</td></tr>
              <tr><td>Tier 2</td><td>&ge; 9.0</td><td>$25</td></tr>
              <tr><td>Tier 3</td><td>&ge; 7.0</td><td>$10</td></tr>
              <tr><td>Tier 4</td><td>over 5.5, under 7.0</td><td>$5</td></tr>
              <tr><td>Tier 5</td><td>5.5 and under</td><td>$1</td></tr>
            </tbody>
          </table>
          <p>
            The lowest tier&apos;s opening bid ($1) is the league-wide minimum opening bid - the number
            the max-bid reserve rule below is built on. Tiers 1 to 4 run in Phase 1; Tier 5 is bid for
            by nomination in Phase 2.
          </p>
          <div className="rb-diagram">
            <TierLadderDiagram />
            <div className="rb-diagram-caption">
              Higher tiers carry higher opening bids; Tier 5 sets the league-wide $1 minimum.
            </div>
          </div>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">RULES OF THE ROOM</div>
        <h2 className="rb-h2">Bidding and validation</h2>
        <div className="rb-card rb-prose">
          <p>
            There is no in-app bidding, no clock, and no per-manager login. Bidding happens verbally
            in the room and the commissioner enters the result. Every recorded sale is still validated
            on the server before it is accepted:
          </p>
          <ul>
            <li>the player is not already owned - ownership is exclusive, one manager per player</li>
            <li>the winning manager has an open slot for that player&apos;s position</li>
            <li>the price is at least the tier&apos;s opening bid</li>
            <li>the price is at most the manager&apos;s max bid</li>
          </ul>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">THE SAFETY NET</div>
        <h2 className="rb-h2">The max-bid reserve rule</h2>
        <div className="rb-card rb-prose">
          <p>
            A manager&apos;s maximum legal bid is their remaining budget minus the minimum opening bid
            multiplied by the number of their OTHER open slots (the slots left after the one they might
            be about to fill). The minimum opening bid is the lowest tier&apos;s opening bid, which is
            $1.
          </p>
          <p>
            This guarantees every manager can always afford to complete their squad - nobody can bid
            themselves into a corner. It is computed live for all 8 managers and shown everywhere on
            screen, though it only really bites near the very end, since the floor is $1.
          </p>
          <div className="rb-diagram">
            <ReserveRuleDiagram />
            <div className="rb-diagram-caption">
              Worked example: a manager with $500 left and 4 open slots (3 OTHER open slots) has a max
              bid of $500 - ($1 &times; 3) = $497.
            </div>
          </div>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">THE REVEAL</div>
        <h2 className="rb-h2">Sealed valuations</h2>
        <div className="rb-card rb-prose">
          <p>
            On the morning of the draft, a fair-price valuation is generated for every player,
            calibrated to the league&apos;s economy. It stays sealed - hidden from everyone, including
            the auctioneer - until the hammer falls. Once a player is sold, the board shows the price
            paid next to the valuation, with a verdict:
          </p>
          <div className="rb-legend">
            <span className="rb-legend-item"><span className="pill up">STEAL</span><span className="rb-legend-label">paid well under value</span></span>
            <span className="rb-legend-item"><span className="pill flat">FAIR</span><span className="rb-legend-label">near value</span></span>
            <span className="rb-legend-item"><span className="pill down">OVERPAY</span><span className="rb-legend-label">paid well over value</span></span>
          </div>
          <p>
            The band that separates a steal from a fair price from an overpay is not a fixed dollar
            figure. It is set on draft morning, calibrated to that day&apos;s valuations and the state
            of the league economy, rather than hardcoded.
          </p>
          <p>
            Sealing is enforced on the server, not just hidden with styling: a sealed valuation never
            appears in any data sent to a browser for a player who has not yet sold.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">TRADES</div>
        <h2 className="rb-h2">Trades and the veto</h2>
        <div className="rb-card rb-prose">
          <p>
            Trades are free - there is no brokerage fee - and allowed both during the auction and all
            year round. During a pause in the draft, the auctioneer can enter a trade between two
            managers: players, cash, or both.
          </p>
          <p>
            <strong>A trade swaps players only. It does not move money.</strong> Each
            manager&apos;s spent and remaining budget stay exactly as they were, unless cash is
            part of the deal - then only that cash moves. Trading a player away does not give you
            his price back, and taking one on does not add his price to your spend.
          </p>
          <p>
            <strong>Every player keeps his recorded price</strong> - the price he was originally
            bought for, at the auction or at a waiver - no matter how many times he is traded.
            That recorded price is what shows against him on the ledger, and it is what the
            current owner pays to retain him at the January rebid.
          </p>
          <p>
            Trades are guarded: no manager&apos;s budget can go negative, position quotas are
            respected, and no squad can end up over 15 players. Both managers&apos; budgets and max
            bids recalculate instantly, and every trade is announced.
          </p>
          <p>
            <strong>One pause:</strong> trades stop from a waiver cutoff until that round&apos;s
            results publish, so the engine always resolves against the exact budgets and squads the
            forms were submitted against. They reopen the moment results are out, and players won at
            a waiver are tradeable straight away.
          </p>
          <p>
            <strong>The veto vote:</strong> every trade goes to a veto vote automatically. Nobody
            has to call for one. The moment a trade is recorded, the other managers have
            <strong> 24 hours to vote</strong>, and if more than half of them vote to veto, the trade
            is void. Only managers who are not party to the trade count, and anyone who does not vote
            in time simply abstains. For an eight-manager league a two-way trade needs 4 of the other
            6 to veto, and a three-way trade needs 3 of the other 5.
          </p>
          <p>
            The vote is run by the Commissioners by hand, not by the tool, and it is how the league
            polices lopsided or repeat trade-backs. A vetoed trade is cancelled outright rather than
            reversed with a second trade, so the record shows it as having never happened.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">THE SEASON</div>
        <h2 className="rb-h2">Waiver periods</h2>
        <div className="rb-card rb-prose">
          <p>
            After the auction, the season runs in periods: monthly blind-bid waiver rounds, with a
            live rebid auction in January. Every period gets its own tab on the rail at the top of
            the site - the current one is live, future ones are locked, and past ones are frozen
            archives that never change.
          </p>
          <p>
            Waiver forms are due on the <strong>last Saturday of the month at 5:00pm Sydney time</strong>
            {" "}(no round in December - it rolls into the January rebid). The countdown on the
            period&apos;s page is the authoritative clock.
          </p>
          <p>
            When a round resolves, the period closes and freezes: its final budgets, squads, ledger,
            trades and charts become a permanent archive, and the next period opens. The August
            auction is archived the same way as the first period, &quot;Bid 1&quot;.
          </p>
          <p>
            Money only goes down through play. Waiver wins, retention and cash sent in trades come
            out of your wallet, and nothing you do puts money back. Wallets only go up through
            league-wide cash injections, which are the same for every manager and announced in
            advance.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">NO REFUNDS</div>
        <h2 className="rb-h2">What you pay is gone</h2>
        <div className="rb-card rb-prose">
          <p>
            <strong>There are no refunds on a player, ever, under any circumstance.</strong> The
            money you pay at a hammer, or on a winning waiver bid, leaves your wallet
            permanently. It does not come back if:
          </p>
          <ul>
            <li>you drop him at a waiver, or trade him away;</li>
            <li>he leaves the Premier League entirely, transferred abroad or otherwise;</li>
            <li>he suffers a season-ending or career-ending injury;</li>
            <li>he is suspended, loses form, loses his place, or simply never plays again;</li>
            <li>he retires.</li>
          </ul>
          <p>
            The list is illustrative, not exhaustive. The rule is the simple one: once the money
            is spent it is spent, whatever later happens to the player. Your remaining budget only
            ever falls.
          </p>
          <p>
            <strong>Price that in when you bid.</strong> A big bid on an injury-prone player, or on
            one the rumour mill has leaving in January, is a real risk to your money and not just
            to your points. Nobody is made whole afterwards: there is no insurance, no hardship
            fund and no Commissioner discretion to appeal to.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">BLIND BIDS</div>
        <h2 className="rb-h2">The waiver form</h2>
        <div className="rb-card rb-prose">
          <p>
            Each manager submits through the site using their private token - one memorable word,
            issued by the Commissioners. The token is the only credential; if you lose it, a
            Commissioner reissues it. The form has four steps:
          </p>
          <ol>
            <li>
              <strong>Who you are:</strong> pick your name, enter your token. Your remaining budget
              and squad load.
            </li>
            <li>
              <strong>Nominate drops:</strong> mark which of your players you are willing to lose,
              in priority order. Nominating is not releasing - nobody leaves your squad unless you
              actually win a replacement. Drops set your win rights, position by position: nominate
              two forwards and one midfielder and you can win at most two forwards and one
              midfielder.
            </li>
            <li>
              <strong>Blind bids:</strong> any number of bids on free agents, whole dollars, minimum
              $1. Each bid can go up to your full remaining wallet - bids do not reserve money, you
              only pay for wins. A bid on a position where you nominated no drop can never win; the
              form warns you but does not stop you.
            </li>
            <li>
              <strong>Rank your bids.</strong> Put them in the order you actually want them, using
              the arrows. Your first choice gets first call on your money and your drop slots, even
              if it is not your biggest bid - so you can want a player badly and still only bid $5
              on him. Leave the order alone and it stays biggest-first, which is exactly how the
              form has always behaved.
            </li>
            <li>
              <strong>Review and submit.</strong> Resubmit as many times as you like - the latest
              form before the cutoff is the one that counts, and your token history page keeps every
              version.
            </li>
          </ol>
          <p>
            <strong>Who you can bid on.</strong> Any free agent: every Premier League player in the
            pool that nobody currently owns. That is not just players who went through the auction -
            it is everyone never bought on the night, plus anyone dropped in an earlier waiver round.
            Players dropped in the round being resolved do not become biddable until the next period.
            The form&apos;s search only offers valid targets, so you cannot accidentally bid on an
            owned player.
          </p>
          <p>
            <strong>Everything is sealed.</strong> Nobody - including the Commissioners - can see
            anyone&apos;s bids or drops until the round resolves. Your nominated drops stay invisible
            to the room even after you submit; they only surface in the results, and only the ones
            that actually executed.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">RESOLUTION</div>
        <h2 className="rb-h2">How waiver winners are decided</h2>
        <div className="rb-card rb-prose">
          <p>
            At the cutoff the engine collects every manager&apos;s final form and works out every
            award in one go. <strong>There is no waiver priority ladder</strong> - no running order
            that rewards whoever claimed least recently. Money, your own drop nominations and the
            order you ranked your bids decide everything.
          </p>
          <ol>
            <li>
              A bid <strong>wins</strong> if the player is still unclaimed this round, you still have
              the money, and you still hold an unused drop slot for that position. Winning pays your
              bid, consumes that slot, and releases your highest-priority nominated drop in that
              position.
            </li>
            <li>
              <strong>Equal bids on the same player:</strong> the smaller purse wins - the bid that
              is the larger share of its manager&apos;s remaining budget. The $60 that is most of
              your wallet beats the $60 that is pocket change.
            </li>
            <li>
              <strong>Your own bids are taken in the order you ranked them.</strong> The engine works
              down your list from your first choice, giving you each player you can still afford and
              still have a free drop slot for. That is what lets a $5 first choice beat your own $50
              fallback: the $5 bid claims the slot first, and the $50 bid is then skipped.
            </li>
            <li>
              <strong>Skipped bids cost nothing and block nothing.</strong> If the top bid on a
              player cannot win (no slot, no funds), the next-highest bid on that player is
              considered normally. Early wins can also price you out of your own later bids - those
              simply skip, unspent.
            </li>
            <li>
              <strong>Drops only happen against wins.</strong> Nominated players whose slots were
              never used stay on your squad, untouched. No form at all simply sits the round out.
            </li>
          </ol>
          <p>
            <strong>Ranking can cost you a player someone else bid less on.</strong> If you rank a
            cheap first choice above a pricier bid, and your cheap pick wins, your dearer bid is
            never contested - so another manager can end up with that player for less than you
            offered. That is the trade-off you are making when you rank, and it is deliberate.
          </p>
          <p>
            The full outcome log - every bid, with why it won or skipped, including
            &quot;skipped: a higher-priority bid already used this slot&quot; - is published with the
            results, along with the random seed used for any dead-equal ties, so the whole round can
            be replayed and checked. Squads stay at 15 throughout: every win is a one-for-one,
            same-position swap.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">FIXING MISTAKES</div>
        <h2 className="rb-h2">Corrections</h2>
        <div className="rb-card rb-prose">
          <p>
            The auctioneer can undo the most recent sale, or edit or void any past sale in the ledger.
            Every correction writes a visible entry to the audit trail, so the room can always see what
            changed and when.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">WRAP-UP</div>
        <h2 className="rb-h2">After the auction</h2>
        <div className="rb-card rb-prose">
          <p>
            Once the draft is done, the tool produces a recap and awards view (biggest overpay, steal
            of the night, and more), a per-manager checklist for entering the squad on the FPL Draft
            site, and a permanent archive of the full ledger.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">GOVERNANCE</div>
        <h2 className="rb-h2">Disputes and grey areas</h2>
        <div className="rb-card rb-prose">
          <p>
            Any rules dispute or grey area - anything the rulebook does not settle cleanly - is decided
            by a vote of the three Commissioners. If that vote is not unanimous, the head Commissioner
            has the final say.
          </p>
          <p>
            This is a group rule, decided and recorded by the Commissioners; it is not enforced by the
            tool.
          </p>
        </div>
      </section>

      <section className="rb-section">
        <div className="rb-kick">LOOKING AHEAD</div>
        <h2 className="rb-h2">
          Season economy (v2)
          <span className="rb-provisional">PROVISIONAL</span>
        </h2>
        <div className="rb-card rb-prose">
          <p>
            The waiver rules above are ratified and live, and so is the retention rule below. What
            is still open on the January rebid is its date and the size of the cash injections.
            Background lives in <code>docs/SEASON-ECONOMY.md</code>.
          </p>
          <p>
            The wallet model: each manager has one wallet for the entire season. Money left unspent
            rolls forward - banking money in August to arrive rich at the rebid is an intended,
            rewarded strategy. Waiver spending draws on that same wallet, so every waiver win
            directly reduces rebid firepower.
          </p>
          <p>
            <strong>The waiver injection is in your wallet already.</strong> Every manager has been
            credited the $500 for waiver window one, so the number the form shows you is your August
            leftover plus $500. It is $500 for the <em>whole</em> window - Waivers 1, 2 and 3 share
            it, it is not $500 a month - and whatever you do not spend rolls on to the rebid.
          </p>
          <div className="rb-diagram">
            <SeasonTimelineDiagram />
            <div className="rb-diagram-caption">
              One wallet across the whole season, Aug through May.
            </div>
          </div>
          <p>
            <strong>Retention at the January rebid (decided).</strong> To keep a player through the
            rebid you pay his recorded price again, out of your wallet. His recorded price is what
            he was originally bought for: his auction price, or his winning bid if you won him on
            waivers.
          </p>
          <p>
            For a player who has been traded, the recorded price is <em>what the original buyer
            paid</em>, and the manager who owns him at the rebid is the one who pays it. If a
            manager bought a midfielder for $380 and later traded him away, the manager holding
            him in January pays $380 to keep him.
          </p>
          <p>
            Any player you do not retain goes back into the pool and is auctioned again. You get
            no money back for him - what you paid in August stays spent.
          </p>
          <div className="rb-provisional-note">
            Still open - not yet decided:
            <ul>
              <li>the January rebid date (the owners&apos; poll is pending)</li>
              <li>rebid cash injections and amounts</li>
            </ul>
          </div>
        </div>
      </section>

      <div className="rb-footer">
        This page mirrors docs/PRD.md, league.config.json, docs/DATA-MODEL.md, docs/DESIGN-WAIVERS.md
        (the waiver-era spec of record), and docs/SEASON-ECONOMY.md - those documents are the source
        of truth if anything here is unclear.
      </div>
    </>
  );
}

// ---- Wrappers: phone gets .ph-screen (fixed top nav clearance) + PhoneNav;
// desktop gets its own page background and an unobtrusive back-to-board link,
// matching how LedgerView splits its phone/desktop branches. -----------------

export default function RulebookPage() {
  const isPhone = useIsPhone();

  if (isPhone) {
    return (
      <div className="ph-screen" data-testid="rulebook-page">
        <div className="rb-page">
          <RulebookBody />
        </div>
        <PhoneNav />
      </div>
    );
  }

  return (
    <div className="rb-desktop" data-testid="rulebook-page">
      <div className="rb-page">
        <Link href="/" className="rb-backlink">&larr; Board</Link>
        <RulebookBody />
      </div>
    </div>
  );
}
