-- Kreisliga Allstars: Tabellen, Konfiguration und Zugriffsregeln
-- Laeuft in einem Supabase-Projekt (Postgres 15+). Reihenfolge: dieses Skript, dann ..._functions.sql

-- ---------------------------------------------------------------- Konfiguration

create table public.game_config (
  id                   boolean primary key default true check (id),
  scoring              jsonb   not null,
  thresholds           int[]   not null,           -- Punkteziel je Stufe 1..5
  rewards              jsonb   not null,           -- Belohnungspack je Stufe 1..5
  pack_odds            jsonb   not null,           -- Chance je Kartenstufe
  starter_packs        int     not null default 3,
  daily_pack_size      int     not null default 3,
  captain_bonus        numeric not null default 0.20,
  level_bonus          numeric not null default 0.02,
  max_level            int     not null default 5,
  max_round_members    int     not null default 30,
  legende_share        numeric not null default 0.05,
  leistungstraeger_share numeric not null default 0.20,
  allow_time_override  boolean not null default false,  -- nur fuer Tests
  updated_at           timestamptz not null default now()
);

insert into public.game_config (scoring, thresholds, rewards, pack_odds) values (
  '{
     "appearance": 6, "start": 8, "sub": 4,
     "goal":   {"TW": 15, "ABW": 12, "MF": 10, "ST": 8},
     "assist": 6, "win": 6, "draw": 2,
     "clean_sheet":          {"TW": 8, "ABW": 5, "MF": 0, "ST": 0},
     "conceded_after_first": {"TW": -2, "ABW": 0, "MF": 0, "ST": 0},
     "yellow": -2, "yellow_red": -6, "red": -10,
     "penalty_miss": -4, "top_eleven": 8
   }',
  '{45,60,75,90,110}',
  '[{"cards": 2}, {"cards": 3}, {"cards": 4},
    {"cards": 5, "min_tier": "leistungstraeger"},
    {"cards": 6, "min_tier": "legende"}]',
  '{"legende": 0.05, "leistungstraeger": 0.20, "stammspieler": 0.75}'
);

-- ---------------------------------------------------------------- FuPa-Daten

create type public.position_code as enum ('TW', 'ABW', 'MF', 'ST');
create type public.card_tier     as enum ('stammspieler', 'leistungstraeger', 'legende');

create table public.leagues (
  slug        text primary key,                    -- kreisliga-a3-donau-iller
  name        text not null,
  season      text,                                -- 2026-27
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.teams (
  slug         text primary key,                   -- ssv-illerbergthal-m1-2026-27
  league_slug  text not null references public.leagues(slug),
  name         text not null,
  updated_at   timestamptz not null default now()
);

create table public.players (
  id              bigint primary key,              -- FuPa-ID
  slug            text not null,
  first_name      text not null,
  last_name       text not null,
  position        public.position_code,            -- null = unbekannt, nicht in Packs
  team_slug       text references public.teams(slug),
  league_slug     text references public.leagues(slug),
  season_matches  int not null default 0,
  season_goals    int not null default 0,
  season_assists  int not null default 0,
  form            numeric(6,2),                    -- Basispunkte pro Einsatz
  tier            public.card_tier,                -- null = nicht in Packs
  active          boolean not null default true,   -- im aktuellen Kader und nicht deaktiviert
  hidden          boolean not null default false,  -- auf Wunsch des Spielers ausgeblendet
  updated_at      timestamptz not null default now()
);
create index players_team_idx on public.players(team_slug);
create index players_pool_idx on public.players(league_slug, tier) where active and not hidden;

create table public.import_runs (
  id           bigserial primary key,
  league_slug  text not null references public.leagues(slug),
  kind         text not null default 'squads' check (kind in ('squads')),
  taken_at     timestamptz not null default now(),
  teams        int,
  players      int
);
create index import_runs_league_idx on public.import_runs(league_slug, taken_at desc);

create table public.squad_snapshots (
  run_id     bigint not null references public.import_runs(id) on delete cascade,
  player_id  bigint not null references public.players(id) on delete cascade,
  matches    int not null,
  goals      int not null,
  assists    int not null,
  primary key (run_id, player_id)
);

create table public.gameweeks (
  id         serial primary key,
  starts_at  timestamptz not null unique,          -- Mittwoch 0 Uhr deutscher Zeit
  ends_at    timestamptz not null,                 -- naechster Mittwoch 0 Uhr
  status     text not null default 'open' check (status in ('open', 'provisional', 'final')),
  scored_at  timestamptz
);

create table public.matches (
  id           bigint primary key,                 -- FuPa-ID
  slug         text,
  league_slug  text not null references public.leagues(slug),
  home_team    text not null references public.teams(slug),
  away_team    text not null references public.teams(slug),
  kickoff      timestamptz not null,
  home_goals   int,
  away_goals   int,
  cancelled    boolean not null default false,
  round        int,
  gameweek_id  int references public.gameweeks(id),
  updated_at   timestamptz not null default now()
);
create index matches_gw_idx on public.matches(gameweek_id);
create index matches_home_idx on public.matches(home_team, kickoff);
create index matches_away_idx on public.matches(away_team, kickoff);

create table public.page_snapshots (
  player_id    bigint not null references public.players(id) on delete cascade,
  gameweek_id  int not null references public.gameweeks(id) on delete cascade,
  kind         text not null check (kind in ('before', 'after')),
  taken_at     timestamptz not null default now(),
  matches      int not null default 0,
  goals        int not null default 0,
  assists      int not null default 0,
  yellow       int not null default 0,
  yellow_red   int not null default 0,
  red          int not null default 0,
  sub_in       int not null default 0,
  sub_out      int not null default 0,
  pen_hits     int not null default 0,
  pen_misses   int not null default 0,
  top_eleven   int not null default 0,
  primary key (player_id, gameweek_id, kind)
);

create table public.player_scores (
  player_id    bigint not null references public.players(id) on delete cascade,
  gameweek_id  int not null references public.gameweeks(id) on delete cascade,
  played       int not null default 0,
  base_points  int not null,                       -- ohne Spielerseite, fuer die Form
  points       int not null,                       -- mit Spielerseite, falls vorhanden
  has_page     boolean not null default false,
  detail       jsonb not null default '{}',
  primary key (player_id, gameweek_id)
);

-- ---------------------------------------------------------------- Spiel

create table public.profiles (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  username           text not null unique check (char_length(username) between 3 and 20),
  streak_level       int not null default 1 check (streak_level between 1 and 5),
  streaks_completed  int not null default 0,
  last_daily_pack    date,
  created_at         timestamptz not null default now()
);

create table public.cards (
  id          bigserial primary key,
  owner       uuid not null references public.profiles(user_id) on delete cascade,
  player_id   bigint not null references public.players(id),
  level       int not null default 0 check (level between 0 and 5),
  created_at  timestamptz not null default now(),
  unique (owner, player_id)
);

create table public.packs (
  id          bigserial primary key,
  owner       uuid not null references public.profiles(user_id) on delete cascade,
  kind        text not null check (kind in ('starter', 'daily', 'reward')),
  size        int not null check (size between 1 and 10),
  min_tier    public.card_tier,                    -- garantierte Stufe fuer die erste Karte
  positions   text[],                              -- TW, ABW, MF, ST, FELD oder null = beliebig
  label       text not null,
  created_at  timestamptz not null default now(),
  opened_at   timestamptz,
  contents    jsonb
);
create index packs_owner_idx on public.packs(owner) where opened_at is null;

create table public.lineups (
  id            bigserial primary key,
  user_id       uuid not null references public.profiles(user_id) on delete cascade,
  gameweek_id   int not null references public.gameweeks(id) on delete cascade,
  captain_slot  text check (captain_slot in ('TW', 'ABW', 'MF', 'ST', 'JOKER')),
  updated_at    timestamptz not null default now(),
  unique (user_id, gameweek_id)
);

create table public.lineup_slots (
  lineup_id  bigint not null references public.lineups(id) on delete cascade,
  slot       text not null check (slot in ('TW', 'ABW', 'MF', 'ST', 'JOKER')),
  player_id  bigint not null references public.players(id),
  primary key (lineup_id, slot),
  unique (lineup_id, player_id)
);

create table public.gameweek_results (
  user_id         uuid not null references public.profiles(user_id) on delete cascade,
  gameweek_id     int not null references public.gameweeks(id) on delete cascade,
  points          numeric(6,1) not null,
  threshold       int not null,
  level_before    int not null,
  level_after     int not null,
  reached         boolean not null,
  protected       boolean not null default false,
  has_lineup      boolean not null default true,
  final           boolean not null default false,
  reward_pack_id  bigint references public.packs(id),
  primary key (user_id, gameweek_id)
);

create table public.rounds (
  id           bigserial primary key,
  name         text not null check (char_length(name) between 3 and 40),
  invite_code  text not null unique,
  owner        uuid not null references public.profiles(user_id) on delete cascade,
  created_at   timestamptz not null default now()
);

create table public.round_members (
  round_id   bigint not null references public.rounds(id) on delete cascade,
  user_id    uuid not null references public.profiles(user_id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (round_id, user_id)
);

-- ---------------------------------------------------------------- Zugriffsregeln
-- Lesen: oeffentliche Spieldaten fuer angemeldete Nutzer, eigene Daten nur fuer den Besitzer.
-- Schreiben: nur ueber die Funktionen in ..._functions.sql (security definer).

alter table public.game_config      enable row level security;
alter table public.leagues          enable row level security;
alter table public.teams            enable row level security;
alter table public.players          enable row level security;
alter table public.import_runs      enable row level security;
alter table public.squad_snapshots  enable row level security;
alter table public.gameweeks        enable row level security;
alter table public.matches          enable row level security;
alter table public.page_snapshots   enable row level security;
alter table public.player_scores    enable row level security;
alter table public.profiles         enable row level security;
alter table public.cards            enable row level security;
alter table public.packs            enable row level security;
alter table public.lineups          enable row level security;
alter table public.lineup_slots     enable row level security;
alter table public.gameweek_results enable row level security;
alter table public.rounds           enable row level security;
alter table public.round_members    enable row level security;

create policy "read config"   on public.game_config   for select to authenticated using (true);
create policy "read leagues"  on public.leagues       for select to authenticated using (true);
create policy "read teams"    on public.teams         for select to authenticated using (true);
create policy "read players"  on public.players       for select to authenticated using (not hidden);
create policy "read weeks"    on public.gameweeks     for select to authenticated using (true);
create policy "read matches"  on public.matches       for select to authenticated using (true);
create policy "read scores"   on public.player_scores for select to authenticated using (true);
create policy "read profiles" on public.profiles      for select to authenticated using (true);

create policy "own cards"   on public.cards            for select to authenticated using (owner = auth.uid());
create policy "own packs"   on public.packs            for select to authenticated using (owner = auth.uid());
create policy "own lineups" on public.lineups          for select to authenticated using (user_id = auth.uid());
create policy "own slots"   on public.lineup_slots     for select to authenticated
  using (exists (select 1 from public.lineups l where l.id = lineup_id and l.user_id = auth.uid()));
create policy "own results" on public.gameweek_results for select to authenticated using (user_id = auth.uid());

-- Runden: Mitglieder sehen ihre Runden (Hilfsfunktion vermeidet Rekursion in der Regel)
create or replace function public.is_round_member(p_round bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.round_members where round_id = p_round and user_id = auth.uid());
$$;

create policy "member rounds"  on public.rounds        for select to authenticated using (public.is_round_member(id));
create policy "member members" on public.round_members for select to authenticated using (public.is_round_member(round_id));

-- Anonyme Besucher sehen nichts
revoke all on all tables in schema public from anon;
