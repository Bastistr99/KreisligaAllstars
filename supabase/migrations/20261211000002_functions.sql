-- Kreisliga Allstars: Spiellogik als Datenbankfunktionen
-- Import-Funktionen (ingest_*, score_*, players_needing_pages) darf nur der Service-Schluessel aufrufen.
-- Spieler-Funktionen pruefen den angemeldeten Nutzer ueber auth.uid().

-- ================================================================ Hilfen

create or replace function public.app_now()
returns timestamptz language sql stable set search_path = public as $$
  -- In Tests laesst sich die Zeit ueber app.now verstellen, wenn game_config.allow_time_override gesetzt ist.
  select case
    when (select allow_time_override from public.game_config) and nullif(current_setting('app.now', true), '') is not null
      then current_setting('app.now', true)::timestamptz
    else now()
  end;
$$;

create or replace function public.cfg()
returns public.game_config language sql stable set search_path = public as $$
  select * from public.game_config limit 1;
$$;

-- Beginn der Spielwoche (Mittwoch 0 Uhr deutscher Zeit), in der ts liegt
create or replace function public.gw_start(ts timestamptz)
returns timestamptz language sql stable as $$
  select (date_trunc('day', ts at time zone 'Europe/Berlin')
          - make_interval(days => ((extract(isodow from ts at time zone 'Europe/Berlin')::int - 3 + 7) % 7)))
         at time zone 'Europe/Berlin';
$$;

create or replace function public.gw_end(ts timestamptz)
returns timestamptz language sql stable as $$
  select ((public.gw_start(ts) at time zone 'Europe/Berlin') + interval '7 days') at time zone 'Europe/Berlin';
$$;

create or replace function public.ensure_gameweek(ts timestamptz)
returns int language plpgsql security definer set search_path = public as $$
declare v_id int;
begin
  insert into gameweeks (starts_at, ends_at) values (gw_start(ts), gw_end(ts))
  on conflict (starts_at) do nothing;
  select id into v_id from gameweeks where starts_at = gw_start(ts);
  return v_id;
end $$;

-- Sperrzeit: erster nicht abgesagter Anstoss der Mannschaft des Spielers in der Spielwoche
create or replace function public.lock_at(p_player bigint, p_gw int)
returns timestamptz language sql stable set search_path = public as $$
  select min(m.kickoff)
  from matches m join players p on p.id = p_player
  where m.gameweek_id = p_gw and not m.cancelled
    and p.team_slug in (m.home_team, m.away_team);
$$;

create or replace function public.points_pos(p public.position_code)
returns text language sql immutable as $$ select coalesce(p::text, 'MF'); $$;

create or replace function public.player_json(p_player bigint, p_owner uuid default null, p_gw int default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'slug', p.slug, 'first_name', p.first_name, 'last_name', p.last_name,
    'position', p.position, 'team_slug', p.team_slug, 'team_name', t.name,
    'tier', p.tier, 'form', p.form,
    'season_matches', p.season_matches, 'season_goals', p.season_goals, 'season_assists', p.season_assists,
    'level', c.level, 'card_id', c.id,
    'lock_at', case when p_gw is not null then lock_at(p.id, p_gw) end,
    'next_match', case when p_gw is not null then (
        select jsonb_build_object('kickoff', m.kickoff, 'home', m.home_team = p.team_slug,
               'opponent', (select name from teams where slug = case when m.home_team = p.team_slug then m.away_team else m.home_team end),
               'cancelled', m.cancelled)
        from matches m where m.gameweek_id = p_gw and p.team_slug in (m.home_team, m.away_team)
        order by m.cancelled, m.kickoff limit 1) end,
    'points', case when p_gw is not null then (select s.points from player_scores s where s.player_id = p.id and s.gameweek_id = p_gw) end
  )
  from players p
  left join teams t on t.slug = p.team_slug
  left join cards c on c.player_id = p.id and c.owner = p_owner
  where p.id = p_player;
$$;

-- Spielwoche, fuer die gerade aufgestellt wird: die laufende, sonst die naechste mit Spielen
create or replace function public.planning_gameweek()
returns public.gameweeks language sql stable set search_path = public as $$
  select g.* from gameweeks g
  where g.ends_at > app_now() and g.status <> 'final'
    and exists (select 1 from matches m where m.gameweek_id = g.id)
  order by g.starts_at limit 1;
$$;

-- ================================================================ Import (nur Service-Schluessel)

-- Kader einer Liga: Teams, Spieler, Saisonwerte und ein Schnappschuss
create or replace function public.ingest_squads(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_league text := payload->'league'->>'slug';
  v_run bigint;
  v_team jsonb;
  v_player jsonb;
  v_count int := 0;
  v_ids bigint[] := '{}';
  v_slugs text[] := '{}';
begin
  insert into leagues (slug, name, season)
  values (v_league, coalesce(payload->'league'->>'name', v_league), payload->'league'->>'season')
  on conflict (slug) do update set name = excluded.name, season = coalesce(excluded.season, leagues.season);

  insert into import_runs (league_slug, taken_at, teams)
  values (v_league, coalesce((payload->>'taken_at')::timestamptz, app_now()), jsonb_array_length(payload->'teams'))
  returning id into v_run;

  for v_team in select * from jsonb_array_elements(payload->'teams') loop
    v_slugs := v_slugs || (v_team->>'slug');
    insert into teams (slug, league_slug, name)
    values (v_team->>'slug', v_league, v_team->>'name')
    on conflict (slug) do update set league_slug = excluded.league_slug, name = excluded.name, updated_at = now();

    for v_player in select * from jsonb_array_elements(v_team->'players') loop
      v_count := v_count + 1;
      v_ids := v_ids || (v_player->>'id')::bigint;
      insert into players (id, slug, first_name, last_name, position, team_slug, league_slug,
                           season_matches, season_goals, season_assists, active, updated_at)
      values ((v_player->>'id')::bigint, v_player->>'slug', v_player->>'firstName', v_player->>'lastName',
              nullif(v_player->>'position', '')::position_code, v_team->>'slug', v_league,
              coalesce((v_player->>'matches')::int, 0), coalesce((v_player->>'goals')::int, 0),
              coalesce((v_player->>'assists')::int, 0), true, now())
      on conflict (id) do update set
        slug = excluded.slug, first_name = excluded.first_name, last_name = excluded.last_name,
        position = excluded.position, team_slug = excluded.team_slug, league_slug = excluded.league_slug,
        season_matches = excluded.season_matches, season_goals = excluded.season_goals,
        season_assists = excluded.season_assists, active = true, updated_at = now();

      insert into squad_snapshots (run_id, player_id, matches, goals, assists)
      values (v_run, (v_player->>'id')::bigint, coalesce((v_player->>'matches')::int, 0),
              coalesce((v_player->>'goals')::int, 0), coalesce((v_player->>'assists')::int, 0))
      on conflict do nothing;
    end loop;
  end loop;

  -- Wer in den geladenen Teams nicht mehr auftaucht, ist inaktiv
  update players set active = false, updated_at = now()
  where team_slug = any(v_slugs) and not (id = any(v_ids)) and active;

  update import_runs set players = v_count where id = v_run;
  perform recompute_tiers();
  return jsonb_build_object('run_id', v_run, 'players', v_count);
end $$;

-- Spielplan und Ergebnisse einer Liga
create or replace function public.ingest_matches(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_league text := payload->'league'->>'slug';
  v_m jsonb;
  v_n int := 0;
begin
  insert into leagues (slug, name, season)
  values (v_league, coalesce(payload->'league'->>'name', v_league), payload->'league'->>'season')
  on conflict (slug) do nothing;

  for v_m in select * from jsonb_array_elements(payload->'matches') loop
    insert into teams (slug, league_slug, name) values (v_m->'home'->>'slug', v_league, v_m->'home'->>'name')
    on conflict (slug) do nothing;
    insert into teams (slug, league_slug, name) values (v_m->'away'->>'slug', v_league, v_m->'away'->>'name')
    on conflict (slug) do nothing;

    insert into matches (id, slug, league_slug, home_team, away_team, kickoff, home_goals, away_goals,
                         cancelled, round, gameweek_id, updated_at)
    values ((v_m->>'id')::bigint, v_m->>'slug', v_league, v_m->'home'->>'slug', v_m->'away'->>'slug',
            (v_m->>'kickoff')::timestamptz, (v_m->>'home_goals')::int, (v_m->>'away_goals')::int,
            coalesce((v_m->>'cancelled')::boolean, false), (v_m->>'round')::int,
            ensure_gameweek((v_m->>'kickoff')::timestamptz), now())
    on conflict (id) do update set
      kickoff = excluded.kickoff, home_goals = excluded.home_goals, away_goals = excluded.away_goals,
      cancelled = excluded.cancelled, round = excluded.round, gameweek_id = excluded.gameweek_id, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('matches', v_n);
end $$;

-- Welche Spielerseiten der Import holen soll
--   before: aufgestellte Spieler der laufenden Planungswoche ohne Vorher-Stand, deren Spiel noch nicht begann
--   after:  aufgestellte Spieler aller begonnenen, nicht endgueltig gewerteten Spielwochen
create or replace function public.players_needing_pages(p_kind text)
returns table (player_id bigint, slug text, gameweek_id int)
language sql stable security definer set search_path = public as $$
  select distinct p.id, p.slug, l.gameweek_id
  from lineup_slots s
  join lineups l on l.id = s.lineup_id
  join gameweeks g on g.id = l.gameweek_id
  join players p on p.id = s.player_id
  where g.status <> 'final'
    and case p_kind
          when 'before' then g.ends_at > app_now()
                             and coalesce(lock_at(p.id, g.id), 'infinity') > app_now()
                             and not exists (select 1 from page_snapshots ps where ps.player_id = p.id
                                             and ps.gameweek_id = g.id and ps.kind = 'before')
          when 'after'  then g.starts_at <= app_now()
                             and exists (select 1 from page_snapshots ps where ps.player_id = p.id
                                         and ps.gameweek_id = g.id and ps.kind = 'before')
          else false end;
$$;

create or replace function public.ingest_page_snapshots(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_s jsonb; v_n int := 0;
begin
  for v_s in select * from jsonb_array_elements(payload->'snapshots') loop
    insert into page_snapshots (player_id, gameweek_id, kind, taken_at, matches, goals, assists, yellow, yellow_red,
                                red, sub_in, sub_out, pen_hits, pen_misses, top_eleven)
    values ((v_s->>'player_id')::bigint, (v_s->>'gameweek_id')::int, v_s->>'kind', app_now(),
            coalesce((v_s->>'matches')::int, 0), coalesce((v_s->>'goals')::int, 0), coalesce((v_s->>'assists')::int, 0),
            coalesce((v_s->>'yellow')::int, 0), coalesce((v_s->>'yellow_red')::int, 0), coalesce((v_s->>'red')::int, 0),
            coalesce((v_s->>'sub_in')::int, 0), coalesce((v_s->>'sub_out')::int, 0),
            coalesce((v_s->>'pen_hits')::int, 0), coalesce((v_s->>'pen_misses')::int, 0),
            coalesce((v_s->>'top_eleven')::int, 0))
    on conflict (player_id, gameweek_id, kind) do update set
      taken_at = excluded.taken_at, matches = excluded.matches, goals = excluded.goals, assists = excluded.assists,
      yellow = excluded.yellow, yellow_red = excluded.yellow_red, red = excluded.red, sub_in = excluded.sub_in,
      sub_out = excluded.sub_out, pen_hits = excluded.pen_hits, pen_misses = excluded.pen_misses,
      top_eleven = excluded.top_eleven
    -- ein Vorher-Stand wird nie ueberschrieben
    where page_snapshots.kind = 'after';
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('snapshots', v_n);
end $$;

-- ================================================================ Wertung

-- Form und Kartenstufen neu berechnen
create or replace function public.recompute_tiers()
returns void language plpgsql security definer set search_path = public as $$
declare c game_config := cfg();
begin
  with recent as (
    select ps.player_id, ps.base_points::numeric / ps.played as ppm,
           row_number() over (partition by ps.player_id order by g.starts_at desc) as rn
    from player_scores ps join gameweeks g on g.id = ps.gameweek_id
    where g.status = 'final' and ps.played > 0
  ), form5 as (
    select player_id, avg(ppm) as f from recent where rn <= 5 group by player_id
  )
  update players p set form = round(coalesce(
      (select f from form5 where form5.player_id = p.id),
      case when p.season_matches > 0 then
        (p.season_matches * (c.scoring->>'appearance')::numeric
         + p.season_goals * (c.scoring->'goal'->>points_pos(p.position))::numeric
         + p.season_assists * (c.scoring->>'assist')::numeric) / p.season_matches end), 2);

  update players set tier = null
  where tier is not null and not (active and not hidden and position is not null and season_matches > 0 and form is not null);

  -- pro Liga und Position, damit es in jedem Mannschaftsteil Legenden gibt
  with elig as (
    select id,
           row_number() over (partition by league_slug, position order by form desc, season_matches desc, id) as rk,
           count(*) over (partition by league_slug, position) as n
    from players
    where active and not hidden and position is not null and season_matches > 0 and form is not null
  )
  update players p set tier = case
      when e.rk <= ceil(e.n * c.legende_share) then 'legende'
      when e.rk <= ceil(e.n * (c.legende_share + c.leistungstraeger_share)) then 'leistungstraeger'
      else 'stammspieler' end::card_tier
  from elig e where e.id = p.id;
end $$;

-- Punkte aller Spieler einer Spielwoche, danach Aufstellungen und Streak.
-- p_finalize = true: endgueltig (Stufe, Belohnungen, Kartenstufen). Nur nach Ende der Spielwoche.
create or replace function public.score_gameweek(p_gw int, p_finalize boolean default false, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  g gameweeks;
  c game_config := cfg();
  lg record; pl record; r record; pb page_snapshots; pa page_snapshots;
  v_first timestamptz; v_before bigint; v_after bigint;
  v_pos text; v_base int; v_points int; v_results jsonb; v_counted int;
  v_wins int; v_draws int; v_clean int; v_conc int;
  d_sub int; d_y int; d_yr int; d_r int; d_pm int; d_te int; v_starts int; v_subs int; v_has_page boolean;
  v_players int := 0;
begin
  select * into g from gameweeks where id = p_gw for update;
  if not found then raise exception 'Spielwoche % unbekannt', p_gw; end if;
  if g.status = 'final' then return jsonb_build_object('gameweek', p_gw, 'skipped', 'bereits endgueltig'); end if;
  if p_finalize and not p_force and app_now() < g.ends_at then
    raise exception 'Spielwoche % laeuft noch bis %', p_gw, g.ends_at;
  end if;

  delete from player_scores where gameweek_id = p_gw;

  for lg in select distinct league_slug from matches where gameweek_id = p_gw loop
    select min(kickoff) into v_first from matches
    where gameweek_id = p_gw and league_slug = lg.league_slug and not cancelled;
    continue when v_first is null;

    select id into v_before from import_runs
    where league_slug = lg.league_slug and taken_at <= v_first order by taken_at desc limit 1;
    select id into v_after from import_runs
    where league_slug = lg.league_slug and taken_at > v_first and taken_at <= g.ends_at + interval '12 hours'
    order by taken_at desc limit 1;
    continue when v_before is null or v_after is null;

    for pl in
      select p.id, p.position, p.team_slug,
             greatest(a.matches - b.matches, 0) as dm,
             greatest(a.goals - b.goals, 0) as dg,
             greatest(a.assists - b.assists, 0) as da
      from players p
      join squad_snapshots a on a.player_id = p.id and a.run_id = v_after
      join squad_snapshots b on b.player_id = p.id and b.run_id = v_before
      where p.league_slug = lg.league_slug
    loop
      continue when pl.dm = 0 and pl.dg = 0 and pl.da = 0;
      v_pos := points_pos(pl.position);

      -- Ergebnisse der Mannschaft; bei weniger Einsaetzen als Spielen zaehlen die spaeteren
      v_wins := 0; v_draws := 0; v_clean := 0; v_conc := 0; v_results := '[]'; v_counted := 0;
      for r in
        select case when m.home_team = pl.team_slug then m.home_goals else m.away_goals end as gf,
               case when m.home_team = pl.team_slug then m.away_goals else m.home_goals end as ga,
               m.kickoff
        from matches m
        where m.gameweek_id = p_gw and not m.cancelled and m.home_goals is not null and m.away_goals is not null
          and pl.team_slug in (m.home_team, m.away_team)
        order by m.kickoff desc
        limit pl.dm
      loop
        v_counted := v_counted + 1;
        if r.gf > r.ga then v_wins := v_wins + 1; elsif r.gf = r.ga then v_draws := v_draws + 1; end if;
        if r.ga = 0 then v_clean := v_clean + 1; end if;
        v_conc := v_conc + greatest(r.ga - 1, 0);
        v_results := v_results || jsonb_build_object('gf', r.gf, 'ga', r.ga, 'kickoff', r.kickoff);
      end loop;

      v_base := pl.dm * (c.scoring->>'appearance')::int
              + pl.dg * (c.scoring->'goal'->>v_pos)::int
              + pl.da * (c.scoring->>'assist')::int
              + v_wins * (c.scoring->>'win')::int
              + v_draws * (c.scoring->>'draw')::int
              + v_clean * (c.scoring->'clean_sheet'->>v_pos)::int
              + v_conc * (c.scoring->'conceded_after_first'->>v_pos)::int;

      -- Spielerseite: Startelf/Einwechslung, Karten, Elfmeter, Elf der Woche
      select * into pb from page_snapshots where player_id = pl.id and gameweek_id = p_gw and kind = 'before';
      select * into pa from page_snapshots where player_id = pl.id and gameweek_id = p_gw and kind = 'after';
      v_has_page := pb.player_id is not null and pa.player_id is not null;
      d_sub := 0; d_y := 0; d_yr := 0; d_r := 0; d_pm := 0; d_te := 0; v_starts := null; v_subs := null;
      if v_has_page then
        d_sub := greatest(pa.sub_in - pb.sub_in, 0);
        d_y := greatest(pa.yellow - pb.yellow, 0);
        d_yr := greatest(pa.yellow_red - pb.yellow_red, 0);
        d_r := greatest(pa.red - pb.red, 0);
        d_pm := greatest(pa.pen_misses - pb.pen_misses, 0);
        d_te := greatest(pa.top_eleven - pb.top_eleven, 0);
        v_subs := least(d_sub, pl.dm);
        v_starts := pl.dm - v_subs;
        v_points := v_base - pl.dm * (c.scoring->>'appearance')::int
                  + v_starts * (c.scoring->>'start')::int + v_subs * (c.scoring->>'sub')::int
                  + d_y * (c.scoring->>'yellow')::int + d_yr * (c.scoring->>'yellow_red')::int
                  + d_r * (c.scoring->>'red')::int + d_pm * (c.scoring->>'penalty_miss')::int
                  + d_te * (c.scoring->>'top_eleven')::int;
      else
        v_points := v_base;
      end if;

      insert into player_scores (player_id, gameweek_id, played, base_points, points, has_page, detail)
      values (pl.id, p_gw, pl.dm, greatest(v_base, 0), greatest(v_points, 0), v_has_page,
              jsonb_strip_nulls(jsonb_build_object(
                'played', pl.dm, 'goals', pl.dg, 'assists', pl.da, 'results', v_results,
                'wins', v_wins, 'draws', v_draws, 'clean_sheets', v_clean, 'conceded_extra', v_conc,
                'starts', v_starts, 'subs', v_subs,
                'yellow', case when v_has_page then d_y end, 'yellow_red', case when v_has_page then d_yr end,
                'red', case when v_has_page then d_r end, 'penalty_misses', case when v_has_page then d_pm end,
                'top_eleven', case when v_has_page then d_te end)));
      v_players := v_players + 1;
    end loop;
  end loop;

  perform score_lineups(p_gw, p_finalize);

  update gameweeks set status = case when p_finalize then 'final' else 'provisional' end, scored_at = app_now()
  where id = p_gw;
  if p_finalize then perform recompute_tiers(); end if;

  return jsonb_build_object('gameweek', p_gw, 'players', v_players, 'final', p_finalize);
end $$;

-- Aufstellungen werten, Streak fortschreiben, Belohnungen verteilen
create or replace function public.score_lineups(p_gw int, p_finalize boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  g gameweeks; c game_config := cfg();
  u record; lu lineups; s record;
  v_total numeric; v_prot boolean; v_has boolean; v_threshold int; v_reached boolean; v_after int;
  v_reward jsonb; v_pack bigint;
begin
  select * into g from gameweeks where id = p_gw;
  for u in select * from profiles where created_at < g.ends_at loop
    select * into lu from lineups where user_id = u.user_id and gameweek_id = p_gw;
    v_total := 0; v_prot := false; v_has := false;
    if lu.id is not null then
      for s in
        select ls.slot, ls.player_id, coalesce(ps.points, 0) as pts, coalesce(cd.level, 0) as lvl, p.team_slug
        from lineup_slots ls
        join players p on p.id = ls.player_id
        left join player_scores ps on ps.player_id = ls.player_id and ps.gameweek_id = p_gw
        left join cards cd on cd.owner = u.user_id and cd.player_id = ls.player_id
        where ls.lineup_id = lu.id
      loop
        v_has := true;
        v_total := v_total + round(s.pts * (1 + s.lvl * c.level_bonus
                     + case when s.slot = lu.captain_slot then c.captain_bonus else 0 end), 1);
        -- Schutz: Spiel abgesagt und kein anderes Spiel in der Woche
        if exists (select 1 from matches m where m.gameweek_id = p_gw and m.cancelled
                   and s.team_slug in (m.home_team, m.away_team))
           and not exists (select 1 from matches m where m.gameweek_id = p_gw and not m.cancelled
                           and s.team_slug in (m.home_team, m.away_team)) then
          v_prot := true;
        end if;
      end loop;
    end if;

    v_threshold := c.thresholds[u.streak_level];
    v_reached := v_has and v_total >= v_threshold;
    v_after := case when v_reached then case when u.streak_level = 5 then 1 else u.streak_level + 1 end
                    when v_prot then u.streak_level
                    else 1 end;
    v_pack := null;

    if p_finalize then
      if v_reached then
        v_reward := c.rewards -> (u.streak_level - 1);
        insert into packs (owner, kind, size, min_tier, label)
        values (u.user_id, 'reward', (v_reward->>'cards')::int, (v_reward->>'min_tier')::card_tier,
                'Belohnung Stufe ' || u.streak_level)
        returning id into v_pack;
      end if;
      update profiles set streak_level = v_after,
             streaks_completed = streaks_completed + case when v_reached and u.streak_level = 5 then 1 else 0 end
      where user_id = u.user_id;
    end if;

    insert into gameweek_results (user_id, gameweek_id, points, threshold, level_before, level_after,
                                  reached, protected, has_lineup, final, reward_pack_id)
    values (u.user_id, p_gw, v_total, v_threshold, u.streak_level, v_after, v_reached, v_prot, v_has, p_finalize, v_pack)
    on conflict (user_id, gameweek_id) do update set
      points = excluded.points, threshold = excluded.threshold, level_before = excluded.level_before,
      level_after = excluded.level_after, reached = excluded.reached, protected = excluded.protected,
      has_lineup = excluded.has_lineup, final = excluded.final, reward_pack_id = excluded.reward_pack_id;
  end loop;
end $$;

-- Vom Import nach jedem Lauf aufgerufen: alle begonnenen Spielwochen werten,
-- endgueltig, sobald sie vorbei sind
create or replace function public.score_due()
returns jsonb language plpgsql security definer set search_path = public as $$
declare g gameweeks; v_out jsonb := '[]';
begin
  for g in select * from gameweeks where status <> 'final' and starts_at <= app_now() order by starts_at loop
    v_out := v_out || score_gameweek(g.id, app_now() >= g.ends_at);
  end loop;
  return v_out;
end $$;

-- ================================================================ Spieler-Funktionen

create or replace function public.require_user()
returns uuid language plpgsql stable set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Bitte anmelden'; end if;
  if not exists (select 1 from profiles where user_id = auth.uid()) then
    raise exception 'Profil fehlt';
  end if;
  return auth.uid();
end $$;

-- Beim ersten Login: Profil anlegen und Starter-Packs schenken
create or replace function public.ensure_profile(p_username text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); c game_config := cfg(); i int; v_name text := trim(p_username);
begin
  if v_uid is null then raise exception 'Bitte anmelden'; end if;
  if not exists (select 1 from profiles where user_id = v_uid) then
    if v_name is null or char_length(v_name) < 3 or char_length(v_name) > 20 then
      raise exception 'Name muss 3 bis 20 Zeichen haben';
    end if;
    if exists (select 1 from profiles where lower(username) = lower(v_name)) then
      raise exception 'Name ist schon vergeben';
    end if;
    insert into profiles (user_id, username) values (v_uid, v_name);
    for i in 1..c.starter_packs loop
      insert into packs (owner, kind, size, positions, label)
      values (v_uid, 'starter', 5, array['TW', 'ABW', 'MF', 'ST', 'FELD'], 'Starter-Pack ' || i);
    end loop;
  end if;
  return (select to_jsonb(p) from profiles p where user_id = v_uid);
end $$;

create or replace function public.claim_daily_pack()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user(); v_today date := (app_now() at time zone 'Europe/Berlin')::date; v_id bigint;
begin
  if exists (select 1 from profiles where user_id = v_uid and last_daily_pack >= v_today) then
    raise exception 'Das Tagespack gibt es morgen wieder';
  end if;
  update profiles set last_daily_pack = v_today where user_id = v_uid;
  insert into packs (owner, kind, size, label)
  values (v_uid, 'daily', (cfg()).daily_pack_size, 'Tagespack ' || to_char(v_today, 'DD.MM.'))
  returning id into v_id;
  return jsonb_build_object('pack_id', v_id);
end $$;

create or replace function public.draw_player(p_owner uuid, p_pos text, p_tier card_tier, p_avoid_owned boolean, p_exclude bigint[])
returns bigint language sql volatile security definer set search_path = public as $$
  select p.id from players p
  where p.active and not p.hidden and p.tier is not null and p.position is not null
    and p.league_slug in (select slug from leagues where active)
    and (p_pos is null or (p_pos = 'FELD' and p.position <> 'TW') or p.position::text = p_pos)
    and (p_tier is null or p.tier = p_tier)
    and not (p.id = any(p_exclude))
  order by case when p_avoid_owned and exists (select 1 from cards c where c.owner = p_owner and c.player_id = p.id)
                then 1 else 0 end,
           random()
  limit 1;
$$;

create or replace function public.open_pack(p_pack_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := require_user(); c game_config := cfg();
  pk packs; i int; v_pos text; v_tier card_tier; v_r float; v_pid bigint;
  v_ids bigint[] := '{}'; v_res jsonb := '[]'; v_new boolean; v_lvl int;
  v_leg float := (c.pack_odds->>'legende')::float;
  v_lt float := (c.pack_odds->>'leistungstraeger')::float;
begin
  select * into pk from packs where id = p_pack_id and owner = v_uid for update;
  if not found then raise exception 'Pack nicht gefunden'; end if;
  if pk.opened_at is not null then return pk.contents; end if;

  for i in 1..pk.size loop
    v_pos := case when pk.positions is not null and i <= coalesce(array_length(pk.positions, 1), 0)
                  then pk.positions[i] end;
    if i = 1 and pk.min_tier = 'legende' then
      v_tier := 'legende';
    elsif i = 1 and pk.min_tier = 'leistungstraeger' then
      v_tier := case when random() < v_leg / (v_leg + v_lt) then 'legende' else 'leistungstraeger' end;
    else
      v_r := random();
      v_tier := case when v_r < v_leg then 'legende' when v_r < v_leg + v_lt then 'leistungstraeger'
                     else 'stammspieler' end;
    end if;

    v_pid := draw_player(v_uid, v_pos, v_tier, pk.kind = 'starter', v_ids);
    if v_pid is null then v_pid := draw_player(v_uid, v_pos, null, pk.kind = 'starter', v_ids); end if;
    continue when v_pid is null;
    v_ids := v_ids || v_pid;

    insert into cards (owner, player_id) values (v_uid, v_pid)
    on conflict (owner, player_id) do update set level = least(cards.level + 1, c.max_level)
    returning (xmax = 0), level into v_new, v_lvl;

    v_res := v_res || (player_json(v_pid, v_uid) || jsonb_build_object('new', v_new, 'level', v_lvl));
  end loop;

  update packs set opened_at = app_now(), contents = v_res where id = pk.id;
  return v_res;
end $$;

-- Aufstellung: Platz besetzen oder leeren (p_player = null)
create or replace function public.set_lineup_slot(p_gw int, p_slot text, p_player bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := require_user(); g gameweeks; v_lineup bigint; v_old bigint; v_pos position_code; v_lock timestamptz;
begin
  select * into g from gameweeks where id = p_gw;
  if not found or g.status = 'final' or app_now() >= g.ends_at then
    raise exception 'Fuer diese Spielwoche kann nicht mehr aufgestellt werden';
  end if;
  if p_slot not in ('TW', 'ABW', 'MF', 'ST', 'JOKER') then raise exception 'Unbekannter Platz %', p_slot; end if;

  insert into lineups (user_id, gameweek_id) values (v_uid, p_gw)
  on conflict (user_id, gameweek_id) do update set updated_at = now()
  returning id into v_lineup;

  select player_id into v_old from lineup_slots where lineup_id = v_lineup and slot = p_slot;
  if v_old is not null and v_old is distinct from p_player then
    v_lock := lock_at(v_old, p_gw);
    if v_lock is not null and v_lock <= app_now() then
      raise exception 'Der bisherige Spieler ist seit Anstoss gesperrt';
    end if;
  end if;

  if p_player is null then
    delete from lineup_slots where lineup_id = v_lineup and slot = p_slot;
    update lineups set captain_slot = null where id = v_lineup and captain_slot = p_slot;
    return jsonb_build_object('ok', true);
  end if;

  if not exists (select 1 from cards where owner = v_uid and player_id = p_player) then
    raise exception 'Diese Karte hast du nicht';
  end if;
  select position into v_pos from players where id = p_player;
  if not (p_slot = v_pos::text or (p_slot = 'JOKER' and v_pos in ('ABW', 'MF', 'ST'))) then
    raise exception 'Der Spieler passt nicht auf diesen Platz';
  end if;
  v_lock := lock_at(p_player, p_gw);
  if v_lock is not null and v_lock <= app_now() then
    raise exception 'Sein Spiel hat schon begonnen';
  end if;
  if exists (select 1 from lineup_slots where lineup_id = v_lineup and player_id = p_player and slot <> p_slot) then
    raise exception 'Der Spieler steht schon in deiner Aufstellung';
  end if;

  insert into lineup_slots (lineup_id, slot, player_id) values (v_lineup, p_slot, p_player)
  on conflict (lineup_id, slot) do update set player_id = excluded.player_id;
  return jsonb_build_object('ok', true, 'lock_at', v_lock);
end $$;

create or replace function public.set_captain(p_gw int, p_slot text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user(); lu lineups; v_old bigint; v_new bigint; v_lock timestamptz;
begin
  select * into lu from lineups where user_id = v_uid and gameweek_id = p_gw;
  if not found then raise exception 'Erst aufstellen, dann Kapitaen waehlen'; end if;
  if exists (select 1 from gameweeks where id = p_gw and (status = 'final' or app_now() >= ends_at)) then
    raise exception 'Die Spielwoche ist vorbei';
  end if;
  select player_id into v_new from lineup_slots where lineup_id = lu.id and slot = p_slot;
  if v_new is null then raise exception 'Auf diesem Platz steht niemand'; end if;
  if lu.captain_slot is not null and lu.captain_slot <> p_slot then
    select player_id into v_old from lineup_slots where lineup_id = lu.id and slot = lu.captain_slot;
    v_lock := lock_at(v_old, p_gw);
    if v_lock is not null and v_lock <= app_now() then raise exception 'Dein Kapitaen spielt schon'; end if;
  end if;
  v_lock := lock_at(v_new, p_gw);
  if v_lock is not null and v_lock <= app_now() then raise exception 'Sein Spiel hat schon begonnen'; end if;
  update lineups set captain_slot = p_slot, updated_at = now() where id = lu.id;
  return jsonb_build_object('ok', true);
end $$;

-- Alles, was die Startseite braucht, in einem Aufruf
create or replace function public.game_state()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); pr profiles; g gameweeks; lu lineups; c game_config := cfg();
  v_slots jsonb; v_res jsonb; v_today date := (app_now() at time zone 'Europe/Berlin')::date;
begin
  if v_uid is null then raise exception 'Bitte anmelden'; end if;
  select * into pr from profiles where user_id = v_uid;
  if not found then return jsonb_build_object('profile', null); end if;
  g := planning_gameweek();

  if g.id is not null then
    select * into lu from lineups where user_id = v_uid and gameweek_id = g.id;
    select coalesce(jsonb_agg(jsonb_build_object(
             'slot', sl.slot,
             'player', case when ls.player_id is not null then player_json(ls.player_id, v_uid, g.id) end,
             'captain', lu.captain_slot = sl.slot)
           order by sl.ord), '[]')
      into v_slots
    from (values ('TW', 1), ('ABW', 2), ('MF', 3), ('ST', 4), ('JOKER', 5)) as sl(slot, ord)
    left join lineup_slots ls on ls.lineup_id = lu.id and ls.slot = sl.slot;
  end if;

  -- letzte endgueltig gewertete Woche
  select to_jsonb(r) || jsonb_build_object('starts_at', gw.starts_at, 'ends_at', gw.ends_at)
    into v_res
  from gameweek_results r join gameweeks gw on gw.id = r.gameweek_id
  where r.user_id = v_uid and r.final order by gw.starts_at desc limit 1;

  return jsonb_build_object(
    'now', app_now(),
    'profile', jsonb_build_object('username', pr.username, 'streak_level', pr.streak_level,
                                  'streaks_completed', pr.streaks_completed,
                                  'daily_available', pr.last_daily_pack is null or pr.last_daily_pack < v_today),
    'gameweek', case when g.id is not null then to_jsonb(g) end,
    'thresholds', to_jsonb(c.thresholds),
    'threshold', c.thresholds[pr.streak_level],
    'lineup', case when g.id is not null then jsonb_build_object('captain_slot', lu.captain_slot, 'slots', v_slots) end,
    'packs', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'size', size, 'label', label,
                                                           'min_tier', min_tier) order by created_at), '[]')
              from packs where owner = v_uid and opened_at is null),
    'last_result', v_res,
    'current_result', case when g.id is not null then
        (select to_jsonb(r) from gameweek_results r where r.user_id = v_uid and r.gameweek_id = g.id) end,
    'card_count', (select count(*) from cards where owner = v_uid)
  );
end $$;

create or replace function public.my_cards()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(player_json(c.player_id, auth.uid(), (planning_gameweek()).id)
                            || jsonb_build_object('recent', (
                                 select coalesce(jsonb_agg(x.points order by x.starts_at desc), '[]') from (
                                   select ps.points, g.starts_at from player_scores ps join gameweeks g on g.id = ps.gameweek_id
                                   where ps.player_id = c.player_id and g.status = 'final'
                                   order by g.starts_at desc limit 3) x))
                   order by p.position, p.last_name), '[]')
  from cards c join players p on p.id = c.player_id
  where c.owner = auth.uid();
$$;

create or replace function public.gameweek_matches(p_gw int)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'kickoff', m.kickoff, 'home', h.name, 'away', a.name,
      'home_slug', m.home_team, 'away_slug', m.away_team,
      'home_goals', m.home_goals, 'away_goals', m.away_goals, 'cancelled', m.cancelled, 'league', l.name)
    order by m.kickoff, h.name), '[]')
  from matches m join teams h on h.slug = m.home_team join teams a on a.slug = m.away_team
  join leagues l on l.slug = m.league_slug
  where m.gameweek_id = p_gw;
$$;

create or replace function public.my_results()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object('starts_at', g.starts_at, 'ends_at', g.ends_at)
                   order by g.starts_at desc), '[]')
  from gameweek_results r join gameweeks g on g.id = r.gameweek_id
  where r.user_id = auth.uid();
$$;

-- ================================================================ Runden

create or replace function public.create_round(p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user(); v_code text; v_id bigint;
begin
  loop
    select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + floor(random() * 31)::int, 1), '')
      into v_code from generate_series(1, 6);
    exit when not exists (select 1 from rounds where invite_code = v_code);
  end loop;
  insert into rounds (name, invite_code, owner) values (trim(p_name), v_code, v_uid) returning id into v_id;
  insert into round_members (round_id, user_id, joined_at) values (v_id, v_uid, app_now());
  return jsonb_build_object('id', v_id, 'invite_code', v_code);
end $$;

create or replace function public.join_round(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user(); r rounds;
begin
  select * into r from rounds where invite_code = upper(trim(p_code));
  if not found then raise exception 'Keine Runde mit diesem Code'; end if;
  if (select count(*) from round_members where round_id = r.id) >= (cfg()).max_round_members then
    raise exception 'Die Runde ist voll';
  end if;
  insert into round_members (round_id, user_id, joined_at) values (r.id, v_uid, app_now()) on conflict do nothing;
  return jsonb_build_object('id', r.id, 'name', r.name);
end $$;

create or replace function public.leave_round(p_round bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user();
begin
  delete from round_members where round_id = p_round and user_id = v_uid;
  -- Leere Runde aufraeumen, sonst geht sie an das naechste Mitglied
  if not exists (select 1 from round_members where round_id = p_round) then
    delete from rounds where id = p_round;
  else
    update rounds set owner = (select user_id from round_members where round_id = p_round order by joined_at limit 1)
    where id = p_round and owner = v_uid;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.remove_member(p_round bigint, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := require_user();
begin
  if not exists (select 1 from rounds where id = p_round and owner = v_uid) then
    raise exception 'Nur wer die Runde gegruendet hat, kann Mitglieder entfernen';
  end if;
  if p_user = v_uid then raise exception 'Zum Verlassen bitte "Runde verlassen" nutzen'; end if;
  delete from round_members where round_id = p_round and user_id = p_user;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.my_rounds()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'invite_code', r.invite_code,
           'is_owner', r.owner = auth.uid(),
           'members', (select count(*) from round_members x where x.round_id = r.id)) order by r.created_at), '[]')
  from rounds r join round_members m on m.round_id = r.id and m.user_id = auth.uid();
$$;

create or replace function public.round_table(p_round bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_last int;
begin
  if not is_round_member(p_round) then raise exception 'Du bist nicht in dieser Runde'; end if;
  select id into v_last from gameweeks where status = 'final' order by starts_at desc limit 1;
  return (
    select jsonb_build_object(
      'round', (select jsonb_build_object('id', id, 'name', name, 'invite_code', invite_code,
                                          'is_owner', owner = auth.uid()) from rounds where id = p_round),
      'last_gameweek', (select to_jsonb(g) from gameweeks g where g.id = v_last),
      'rows', coalesce(jsonb_agg(row order by (row->>'points')::numeric desc, row->>'username'), '[]'))
    from (
      select jsonb_build_object(
        'user_id', p.user_id, 'username', p.username, 'is_me', p.user_id = auth.uid(),
        'streak_level', p.streak_level, 'streaks_completed', p.streaks_completed,
        'points', coalesce((select sum(r.points) from gameweek_results r join gameweeks g on g.id = r.gameweek_id
                            where r.user_id = p.user_id and r.final and g.ends_at > m.joined_at), 0),
        'last_points', (select r.points from gameweek_results r where r.user_id = p.user_id and r.gameweek_id = v_last),
        'last_reached', (select r.reached from gameweek_results r where r.user_id = p.user_id and r.gameweek_id = v_last)
      ) as row
      from round_members m join profiles p on p.user_id = m.user_id
      where m.round_id = p_round
    ) t
  );
end $$;

-- Aufstellungen der anderen Mitglieder, erst wenn die Spielwoche endgueltig gewertet ist
create or replace function public.round_lineups(p_round bigint, p_gw int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_round_member(p_round) then raise exception 'Du bist nicht in dieser Runde'; end if;
  if not exists (select 1 from gameweeks where id = p_gw and status = 'final') then
    raise exception 'Aufstellungen sind sichtbar, sobald die Spielwoche endgueltig gewertet ist';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'username', p.username,
      'points', (select r.points from gameweek_results r where r.user_id = p.user_id and r.gameweek_id = p_gw),
      'captain_slot', l.captain_slot,
      'slots', (select coalesce(jsonb_agg(jsonb_build_object('slot', ls.slot,
                  'player', player_json(ls.player_id, p.user_id, p_gw)) order by ls.slot), '[]')
                from lineup_slots ls where ls.lineup_id = l.id))), '[]')
    from round_members m join profiles p on p.user_id = m.user_id
    left join lineups l on l.user_id = p.user_id and l.gameweek_id = p_gw
    where m.round_id = p_round
  );
end $$;

-- ================================================================ Rechte

revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function
  public.ensure_profile(text), public.claim_daily_pack(), public.open_pack(bigint),
  public.set_lineup_slot(int, text, bigint), public.set_captain(int, text),
  public.game_state(), public.my_cards(), public.gameweek_matches(int), public.my_results(),
  public.create_round(text), public.join_round(text), public.leave_round(bigint), public.remove_member(bigint, uuid),
  public.my_rounds(), public.round_table(bigint), public.round_lineups(bigint, int),
  public.is_round_member(bigint)
to authenticated;

grant execute on all functions in schema public to service_role;
