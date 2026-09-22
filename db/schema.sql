-- EPL Como Fantasy 26/27 - Postgres schema
-- Target shape per handoff 04-DATA-MODEL.md. Config (budget, squad, managers)
-- lives in league.config.json, NOT here, so the schema is season-agnostic.
--
-- ADDITIVE + IDEMPOTENT (#33). This file is safe to run against a live
-- database: it only ever CREATEs tables IF NOT EXISTS and ADDs columns IF NOT
-- EXISTS. It NEVER drops or recreates a table, so `npm run db:setup` can never
-- wipe a season of record once the production database holds real data.
--   - New tables: add a `create table if not exists ...` below.
--   - New columns: add them to the create below AND to the guarded migrations
--     block at the bottom (`alter table ... add column if not exists`), so
--     fresh and existing databases converge to the same shape.
-- (The original scaffold's drop-and-recreate of the old `picks` / `gw_scores`
-- and name-keyed managers/players was removed here: no production data was ever
-- in the target shape when it mattered, and a live db:setup must not drop.)

create table if not exists managers (
  id            serial primary key,
  slot          integer not null unique check (slot >= 1),  -- 1..8, config array order
  short         text not null,        -- "Manager 1".."Manager 8" in public seeds; real via local config
  display_order integer
);

-- Player pool, sourced from the FPL API (scripts/ingest-fpl.mjs).
create table if not exists players (
  id              integer primary key,   -- FPL element id (changes yearly - snapshot per season)
  code            integer,               -- stable PL code, drives photo URL p{code}.png
  web_name        text,
  first_name      text,
  second_name     text,
  team_id         integer,
  team_short      text,
  team_code       integer,               -- badge t{team_code}.png
  position        text check (position in ('GK','DEF','MID','FWD')),
  fpl_price       numeric(4,1),          -- now_cost / 10 (NOT the auction price)
  pts             integer,
  goals           integer,
  assists         integer,
  bonus           integer,
  starts          integer,
  minutes         integer,
  clean_sheets    integer,
  saves           integer,
  pens_missed     integer,
  yellows         integer,
  reds            integer,
  selected_by     numeric(4,1),
  tier            integer,               -- snapshotted at pool freeze from config bands
  age             integer,               -- best-effort, board bio strip
  nationality     text,
  height_cm       integer,
  prev_como_owner text,                  -- from the 2025 rosters (nullable)
  prev_como_price integer,
  overall_rank    integer,               -- computed at ingest
  position_rank   integer,               -- computed at ingest
  updated         timestamptz not null default now()
);

-- The draft log. One row per sold lot. Exclusive ownership is enforced by the
-- unique constraint on player_id (no multipick in EPL Como).
-- Undo/void = DELETE the row (audit row records it); UNIQUE(player_id) then
-- allows a later re-sale. Edits = UPDATE + audit row.
create table if not exists sales (
  id          serial primary key,
  player_id   integer not null unique references players(id),
  manager_id  integer not null references managers(id),
  price       integer not null check (price > 0),
  lot_no      integer,
  phase       integer check (phase in (1, 2)),
  stage       text not null default 'auction-1',  -- season-economy stage (#31): auction-1|waivers-1|auction-2|waivers-2
  created_at  timestamptz not null default now()
);

-- NO BID + offer history (drives phase-2 eligibility).
create table if not exists lot_events (
  id          serial primary key,
  player_id   integer references players(id),
  event       text check (event in ('offered','no_bid','nominated')),
  lot_no      integer,
  phase       integer,
  created_at  timestamptz not null default now()
);

-- Ownership after trades = sales JOIN latest trade movement (resolved in a
-- view/query layer; sale price travels through trades).
create table if not exists trades (
  id           serial primary key,
  manager_a    integer references managers(id),
  manager_b    integer references managers(id),
  cash_a_to_b  integer not null default 0,
  cash_b_to_a  integer not null default 0,
  stage        text not null default 'auction-1',  -- season-economy stage (#31), matches sales.stage
  created_at   timestamptz not null default now(),
  voided       boolean not null default false
);

create table if not exists trade_players (
  trade_id     integer references trades(id),
  player_id    integer references players(id),
  from_manager integer references managers(id),
  to_manager   integer references managers(id)
);

-- Sealed AI values. NEVER joined into any response for players without a
-- current sale.
create table if not exists valuations (
  player_id    integer primary key references players(id),
  value        integer,
  generated_at timestamptz
);

create table if not exists briefs (
  player_id integer primary key references players(id),
  bullets   jsonb,
  swept_at  timestamptz
);

-- Historical per-season stats (#60/#61), populated by scripts/ingest-history.mjs
-- from a version-pinned public dataset (Vaastav/Fantasy-Premier-League), joined
-- by the stable FPL `code` - NOT player_id (element ids change yearly). PUBLIC
-- FPL stats only, no league data, so no sealing concern. This is read-only
-- reference data for the player page; it never feeds the auction, pricing or
-- valuations. A NULL numeric means the category did not exist that season (N/A,
-- e.g. expected_* before 2022-23, def_contribution before 2025-26); a player
-- simply absent from a season has no row (rendered as "Not in FPL").
create table if not exists player_history (
  code             integer not null,   -- stable FPL code (join key), not element id
  season           text not null,      -- "2024-25"
  position         text,               -- position that season
  total_points     integer,            -- official FPL total (shown exactly, from source)
  minutes          integer,
  starts           integer,
  goals            integer,
  assists          integer,
  clean_sheets     integer,
  goals_conceded   integer,
  saves            integer,
  pens_saved       integer,
  pens_missed      integer,
  bonus            integer,
  yellows          integer,
  reds             integer,
  own_goals        integer,
  def_contribution integer,            -- N/A (null) before 2025-26
  xg               numeric,            -- expected goals; N/A (null) before 2022-23
  xa               numeric,            -- expected assists
  xgi              numeric,            -- expected goal involvements
  xgc              numeric,            -- expected goals conceded
  influence        numeric,
  creativity       numeric,
  threat           numeric,
  ict_index        numeric,
  primary key (code, season)
);

-- Provenance for the historical ingest (single row): where the data came from
-- and the exact pinned source commit, so the dataset is reproducible.
create table if not exists player_history_meta (
  id           integer primary key check (id = 1),
  source       text,
  commit_sha   text,
  seasons      text,
  generated_at timestamptz
);

-- Draft-morning reveal band (#70). The steal/fair/overpay verdict band is NOT a
-- fixed config number: the valuations job (scripts/generate-valuations.mjs)
-- calibrates it from the day's valuations and writes it here (singleton, id=1).
-- The reveal/ledger read fair_band and fall back to config.valueBadgeThreshold
-- when this row is absent - the AI must never block the auction, so a job that
-- never ran degrades gracefully rather than breaking the verdict. The extra
-- columns record how the band was derived, for the morning sanity check.
create table if not exists valuation_meta (
  id           integer primary key check (id = 1),
  fair_band    integer,        -- +/- dollars within which a sale reads FAIR
  band_pct     numeric,        -- fraction of the median valuation used
  median_value integer,        -- median of the day's valuations
  sample_size  integer,        -- how many valuations fed the calibration
  generated_at timestamptz
);

-- End-of-night recap archive (#32). Leftover money (Y1) per manager after the
-- August auction is a NUMBER OF RECORD under the season-economy model (#28): it
-- becomes next February's war chest, so it must survive as a durable snapshot,
-- not be re-derived after later stages change the wallet. Per-manager leftover,
-- spend, and squad count are snapshotted (spend/squad are for display and are
-- otherwise derivable); the full rosters stay derivable from the sales/trades
-- ledger and are NOT copied here. One row per (season, manager); re-running the
-- archive upserts. `season` comes from league.config.json, never hardcoded.
create table if not exists season_recap (
  id            serial primary key,
  season        text not null,
  manager_slot  integer not null,
  manager_short text not null,
  spent         integer not null,
  leftover      integer not null,
  squad_count   integer not null,
  created_at    timestamptz not null default now(),
  unique (season, manager_slot)
);

create table if not exists audit_log (
  id         serial primary key,
  actor      text,
  action     text,       -- 'sale.create','sale.edit','sale.void','trade.create',...
  entity     text,
  entity_id  integer,
  before     jsonb,
  after      jsonb,
  reason     text,
  created_at timestamptz not null default now()
);

-- Singleton row (id = 1); bump version on every write so clients poll cheaply.
-- ALL auction mutations must go through withAuctionLock (lib/draft-core.mjs) -
-- the FOR UPDATE on this singleton serialises writes.
create table if not exists app_state (
  id                integer primary key check (id = 1),
  phase             integer not null default 1,
  paused            boolean not null default false,
  current_player_id integer,             -- on the block (null between lots)
  tv_view           text not null default 'block'
                    check (tv_view in ('block','reveal','squads','ledger','paused')),
  reveal_until      timestamptz,         -- when tv_view='reveal': expiry instant set by
                                         -- recordSale; NULL = persist until changed
                                         -- (what the console set_tv override writes)
  nomination_turn   integer,             -- manager slot whose nomination it is (phase 2)
  lot_queue         jsonb,               -- shuffled order (player ids), phase 1
  pool_frozen       boolean not null default false,
  version           bigint not null default 1
);

-- Idempotent migration for DBs created before reveal_until existed.
alter table app_state add column if not exists reveal_until timestamptz;

-- Season-economy stage tag (#31): every money event knows which stage it
-- belongs to (auction-1 | waivers-1 | auction-2 | waivers-2). Existing rows
-- backfill to auction-1 via the NOT NULL DEFAULT. No read derives on stage yet;
-- this is the forward-compatible seam so February never has to untangle
-- August's rows. See docs/SEASON-ECONOMY.md and issue #28.
alter table sales  add column if not exists stage text not null default 'auction-1';
alter table trades add column if not exists stage text not null default 'auction-1';

-- ---------------------------------------------------------------------------
-- Waiver era (docs/DESIGN-WAIVERS.md section 5). The season runs in PERIODS:
-- the August auction (retro-fitted as period 1, "Bid 1"), then monthly blind-
-- bid waivers, then the January rebid. Row set comes from league.config.json
-- ("periods", seeded idempotently by scripts/db-setup.mjs); STATUS is runtime
-- state and moves only through the lifecycle code
-- (locked -> open -> resolving -> closed), never through the seed.
create table if not exists periods (
  id        serial primary key,
  season    text not null,          -- league season code, e.g. COMO2526
  kind      text not null check (kind in ('rebid','waiver')),
  label     text not null unique,   -- "Bid 1", "Waiver 1", ... (also the stage tag on money rows)
  seq       integer not null unique,
  opens_at  timestamptz,            -- informational; null = not yet opened / TBD
  cutoff_at timestamptz,            -- submission cutoff; null = date TBD (Bid 2)
  status    text not null default 'locked'
            check (status in ('locked','open','resolving','closed'))
);

-- The frozen archive of a closed period: budgets, squads, ledger, trades,
-- charts and awards as they stood at close. Written exactly once at close
-- (or by the Bid 1 backfill); archived pages render from this payload and
-- never recompute. Extends the season_recap precedent to whole periods.
create table if not exists period_snapshots (
  period_id integer primary key references periods(id),
  payload   jsonb not null,
  frozen_at timestamptz not null default now()
);

-- Which period is live right now (null = pre-waiver-era auction behavior).
alter table app_state add column if not exists current_period_id integer references periods(id);

-- Every money row knows its period. Existing auction rows keep their original
-- stage string ('auction-1'); the backfill stamps their period_id to period 1.
-- New waiver-era writes set stage = the period LABEL and period_id together.
alter table sales  add column if not exists period_id integer references periods(id);
alter table trades add column if not exists period_id integer references periods(id);

create index if not exists sales_period_idx on sales(period_id);
create index if not exists trades_period_idx on trades(period_id);

-- Drops change what "exclusive ownership" means (docs/DESIGN-WAIVERS.md 5).
-- A dropped player's sales row is RETAINED (spend is sunk, no refunds) and
-- marked released; the player is then a free agent and may be won again in a
-- later period, which inserts a SECOND sales row for the same player. The
-- backstop therefore becomes: at most one ACTIVE (not released) sale per
-- player, enforced by a partial unique index that replaces the original
-- UNIQUE(player_id) constraint. Order matters: add the column, build the
-- stronger index, only then drop the old constraint - never a window with no
-- backstop. Data is never touched.
alter table sales add column if not exists released boolean not null default false;
create unique index if not exists sales_active_player_uq on sales(player_id) where released = false;
alter table sales drop constraint if exists sales_player_id_key;

-- Executed drops only (nominations live in waiver_drops): the record that a
-- player left a squad at a period's resolution. Ownership resolution becomes
-- sales JOIN trade movements MINUS drops; the released flag on sales is the
-- indexed denormalisation of this table, written in the same transaction.
create table if not exists drops (
  id         serial primary key,
  period_id  integer not null references periods(id),
  manager_id integer not null references managers(id),
  player_id  integer not null references players(id),
  created_at timestamptz not null default now()
);
create index if not exists drops_period_idx on drops(period_id);

-- One row per resolved waiver round: the published seed makes the walk
-- replayable; UNIQUE(period_id) makes double resolution structurally
-- impossible.
create table if not exists waiver_results (
  id          serial primary key,
  period_id   integer not null unique references periods(id),
  seed        text not null,
  resolved_at timestamptz not null default now()
);

-- The full processing log, one row per bid in walk order: powers the period
-- summary, the token history page, the reveal replay, and disputes.
create table if not exists waiver_outcomes (
  id                serial primary key,
  result_id         integer not null references waiver_results(id),
  sequence          integer not null,
  manager_id        integer not null references managers(id),
  player_id         integer not null references players(id),
  amount            integer not null,
  outcome           text not null check (outcome in
                      ('won','player_taken','skipped_funds','skipped_position',
                       'skipped_capacity','lost_tie')),
  price             integer,          -- paid price on 'won', else null
  dropped_player_id integer references players(id),  -- the released drop on 'won'
  unique (result_id, sequence)
);

-- Sat-out managers (owner ruling: out for the season, league plays with 7).
-- A sat-out manager is skipped by the waiver form dropdown, the engine, and
-- the phase-2 nomination rotation; their frozen wallet row stays in every
-- archive as the record.
alter table managers add column if not exists sat_out boolean not null default false;

-- Manager tokens: the waiver form's credential (docs/DESIGN-WAIVERS.md 3B/3C).
-- One memorable word per manager, compared case-insensitively, HASHED at rest
-- (sha256 of the folded token), never present in any payload or log. Reissue =
-- rotate the hash. This is a separate, manager-scoped write gate; it never
-- grants commissioner rights.
create table if not exists manager_tokens (
  manager_id integer primary key references managers(id),
  token_hash text not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

-- Waiver submissions: every form ever submitted is kept (the audit trail and
-- the token history page). The EFFECTIVE form for a (period, manager) is the
-- latest submitted_at before the cutoff; everything earlier is superseded.
create table if not exists waiver_submissions (
  id           serial primary key,
  period_id    integer not null references periods(id),
  manager_id   integer not null references managers(id),
  submitted_at timestamptz not null default now()
);
create index if not exists waiver_submissions_pm_idx
  on waiver_submissions(period_id, manager_id, submitted_at);

-- Nominated drops with the manager's stated priority order. Position derives
-- from players; drops execute only against wins at resolution.
create table if not exists waiver_drops (
  id            serial primary key,
  submission_id integer not null references waiver_submissions(id),
  player_id     integer not null references players(id),
  priority      integer not null check (priority >= 1),
  unique (submission_id, player_id)
);

-- Blind bids. bid_order preserves the order bids appear on the form: the
-- engine's tie-break for equal amounts WITHIN one manager (spec 4.2 rule 2c).
create table if not exists waiver_bids (
  id            serial primary key,
  submission_id integer not null references waiver_submissions(id),
  player_id     integer not null references players(id),
  amount        integer not null check (amount > 0),
  bid_order     integer not null,
  unique (submission_id, player_id)
);

create index if not exists sales_manager_idx on sales(manager_id);
create index if not exists lot_events_player_idx on lot_events(player_id);
create index if not exists audit_log_created_idx on audit_log(created_at);

-- Bid PRIORITY (waiver 1, Sep 2026): the manager's own preference order over
-- their bids, independent of the dollar amounts, so a cheap top target can
-- claim a drop slot ahead of a pricier fallback. NULL on every row written
-- before the feature, and NULL is read as "dollar order", which resolves
-- exactly as the pre-priority engine did.
alter table waiver_bids add column if not exists priority integer;

-- Which of the manager's OWN winning bids consumed the slot or the money this
-- bid needed. Powers the log line "skipped: higher-priority bid already used
-- this slot"; purely explanatory, never an input to the walk.
alter table waiver_outcomes add column if not exists blocked_by_player_id integer references players(id);
