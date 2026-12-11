#!/usr/bin/env python3
"""
Kreisliga Allstars: Import von FuPa nach Supabase.

Jobs:
  matches       Spielplan, Ergebnisse, Absagen aller Ligen (taeglich)
  squads        Kader aller Teams als Schnappschuss (Mo und Mi)
  pages-before  Spielerseiten aller neu aufgestellten Spieler vor Anstoss (Fr bis So)
  pages-after   Spielerseiten der Aufgestellten nach dem Spieltag (Mo und Mi)
  score         Wertung aller begonnenen Spielwochen (vorlaeufig, endgueltig wenn vorbei)
  weekly        squads + pages-after + score, in dieser Reihenfolge (Mo und Mi)
  export-demo   echte Kader und Spielplan als JSON fuer die lokale Demo (ohne Datenbank)

Aufruf:
  SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 importer/run.py weekly
  python3 importer/run.py matches --dry-run        # schreibt nach ./out statt in die Datenbank

Ligen stehen in importer/leagues.txt (eine pro Zeile) oder in --leagues a,b.
"""
import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fupa  # noqa: E402

BERLIN = ZoneInfo("Europe/Berlin")
MIN_TEAMS, MAX_TEAMS, MIN_PLAYERS = 5, 24, 11


def log(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ Supabase

class Supabase:
    def __init__(self, url, key, dry_run=False, out_dir="out"):
        self.url, self.key, self.dry_run, self.out = (url or "").rstrip("/"), key, dry_run, Path(out_dir)
        if not dry_run and not (self.url and key):
            sys.exit("SUPABASE_URL und SUPABASE_SERVICE_KEY fehlen (oder --dry-run nutzen)")

    def rpc(self, fn, args):
        if self.dry_run:
            self.out.mkdir(parents=True, exist_ok=True)
            stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            (self.out / f"{stamp}-{fn}.json").write_text(json.dumps(args, ensure_ascii=False, indent=1))
            return [] if fn == "players_needing_pages" else {"dry_run": True}
        req = urllib.request.Request(
            f"{self.url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(), method="POST",
            headers={"apikey": self.key, "Authorization": f"Bearer {self.key}",
                     "Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read().decode()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            raise SystemExit(f"Supabase {fn}: HTTP {e.code} {e.read().decode(errors='replace')[:500]}")


# ------------------------------------------------------------------ Jobs

def job_matches(db, leagues, today):
    d_from = (today - dt.timedelta(days=14)).isoformat()
    d_to = (today + dt.timedelta(days=35)).isoformat()
    for league in leagues:
        try:
            ms = fupa.league_matches(league, d_from, d_to, today.isoformat())
        except fupa.Blocked:
            raise
        except fupa.FetchError as e:
            log(f"  ! {league}: {e}")
            continue
        if not ms:
            log(f"  {league}: keine Spiele zwischen {d_from} und {d_to}")
            continue
        res = db.rpc("ingest_matches", {"payload": {"league": {"slug": league}, "matches": ms}})
        cancelled = sum(1 for m in ms if m["cancelled"])
        log(f"  {league}: {len(ms)} Spiele, davon {cancelled} abgesagt -> {res}")


def job_squads(db, leagues):
    """Kader aller Ligen. Eine Liga wird nur gespeichert, wenn alle ihre Teams geladen wurden.
    Gibt False zurueck, wenn mindestens eine Liga fehlt (dann darf nicht gewertet werden)."""
    ok = True
    for league in leagues:
        try:
            season, slugs = fupa.league_teams(league)
            if not MIN_TEAMS <= len(slugs) <= MAX_TEAMS:
                raise fupa.FetchError(f"{len(slugs)} Teams in der Tabelle, erwartet {MIN_TEAMS} bis {MAX_TEAMS}")
            teams = []
            for slug in slugs:
                name, players = fupa.team_squad(slug)
                note = f"  (wenig Spieler bei FuPa gepflegt)" if len(players) < MIN_PLAYERS else ""
                teams.append({"slug": slug, "name": name, "players": players})
                log(f"  {name:<36} {len(players):>3} Spieler{note}")
        except fupa.Blocked:
            raise
        except fupa.FetchError as e:
            log(f"  ! {league}: nichts gespeichert ({e})")
            ok = False
            continue
        # Zeitpunkt setzt die Datenbank selbst (Schnappschuss = Zeitpunkt des Speicherns)
        res = db.rpc("ingest_squads", {"payload": {"league": {"slug": league, "season": season}, "teams": teams}})
        log(f"  {league}: gespeichert -> {res}")
    return ok


def job_pages(db, kind, season):
    todo = db.rpc("players_needing_pages", {"p_kind": kind}) or []
    log(f"  {len(todo)} Spielerseiten ({kind})")
    snaps = []
    for row in todo:
        try:
            stats = fupa.player_page(row["slug"], season)
        except fupa.Blocked:
            raise
        except fupa.FetchError as e:
            log(f"  ! {row['slug']}: {e}")
            continue
        if not stats.pop("season_found"):
            log(f"  ! {row['slug']}: keine Werte fuer {season}, nehme 0")
        snaps.append({"player_id": row["player_id"], "gameweek_id": row["gameweek_id"], "kind": kind, **stats})
    if snaps:
        log(f"  -> {db.rpc('ingest_page_snapshots', {'payload': {'snapshots': snaps}})}")


def job_score(db):
    res = db.rpc("score_due", {})
    for r in res or []:
        log(f"  Spielwoche {r.get('gameweek')}: {'endgueltig' if r.get('final') else 'vorlaeufig'}"
            f"{', ' + str(r.get('players')) + ' Spieler mit Punkten' if 'players' in r else ''}"
            f"{' (' + r['skipped'] + ')' if r.get('skipped') else ''}")
    if not res:
        log("  nichts zu werten")


def job_export_demo(leagues, today, out_path):
    """Echte Kader und kommende Spiele fuer die lokale Demo. Die Datei bleibt lokal (.gitignore)."""
    data = {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "leagues": [], "teams": [], "players": [], "matches": []}
    for league in leagues:
        try:
            season, slugs = fupa.league_teams(league)
        except fupa.FetchError as e:
            log(f"  ! {league}: {e}")
            continue
        data["leagues"].append({"slug": league, "season": season})
        for slug in slugs:
            name, players = fupa.team_squad(slug)
            data["teams"].append({"slug": slug, "name": name, "league": league})
            for p in players:
                data["players"].append({**p, "team": slug})
            log(f"  {name:<36} {len(players):>3} Spieler")
        ms = fupa.league_matches(league, today.isoformat(), (today + dt.timedelta(days=200)).isoformat(), today.isoformat())
        data["matches"] += [{"id": m["id"], "home": m["home"]["slug"], "away": m["away"]["slug"],
                             "kickoff": m["kickoff"], "cancelled": m["cancelled"]} for m in ms]
        log(f"  {league}: {len(ms)} kommende Spiele")
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False))
    log(f"  -> {out} ({len(data['players'])} Spieler, {len(data['matches'])} Spiele)")


def read_leagues(arg):
    if arg:
        return [x.strip() for x in arg.split(",") if x.strip()]
    f = Path(__file__).resolve().parent / "leagues.txt"
    return [line.split("#")[0].strip() for line in f.read_text().splitlines() if line.split("#")[0].strip()]


def current_season(today):
    y = today.year if today.month >= 7 else today.year - 1
    return f"{y}-{str(y + 1)[2:]}"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("job", choices=["matches", "squads", "pages-before", "pages-after", "score", "weekly", "export-demo"])
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[1] / "web" / "public" / "liga.json"),
                    help="Zieldatei fuer export-demo")
    ap.add_argument("--leagues", help="Liga-Slugs mit Komma, sonst importer/leagues.txt")
    ap.add_argument("--dry-run", action="store_true", help="nichts in die Datenbank schreiben, Daten nach ./out")
    ap.add_argument("--season", help="Saison fuer Spielerseiten, z. B. 2026-27 (Standard: aktuelle)")
    ap.add_argument("--today", help="Stichtag JJJJ-MM-TT statt heute (fuer Tests und Nachholen)")
    args = ap.parse_args()

    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(BERLIN).date()
    season = args.season or current_season(today)
    leagues = read_leagues(args.leagues)
    db = Supabase(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_KEY"),
                  args.dry_run or args.job == "export-demo")
    log(f"Job {args.job}, {today}, Ligen: {', '.join(leagues)}{' (Probelauf)' if args.dry_run else ''}")

    try:
        if args.job == "matches":
            job_matches(db, leagues, today)
        elif args.job == "squads":
            if not job_squads(db, leagues):
                sys.exit("Mindestens eine Liga konnte nicht geladen werden.")
        elif args.job == "pages-before":
            job_pages(db, "before", season)
        elif args.job == "pages-after":
            job_pages(db, "after", season)
        elif args.job == "score":
            job_score(db)
        elif args.job == "export-demo":
            job_export_demo(leagues, today, args.out)
        elif args.job == "weekly":
            log("Kader")
            if not job_squads(db, leagues):
                sys.exit("Mindestens eine Liga fehlt, deshalb keine Wertung. Job spaeter erneut starten.")
            log("Spielerseiten nachher")
            job_pages(db, "after", season)
            log("Wertung")
            job_score(db)
    except fupa.Blocked as e:
        sys.exit(f"ABBRUCH: {e}")
    log(f"Fertig, {fupa.requests_made} Abrufe bei FuPa.")


if __name__ == "__main__":
    main()
