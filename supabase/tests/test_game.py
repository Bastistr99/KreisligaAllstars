"""
Szenario-Test der Spiellogik gegen ein lokales Postgres (ohne Supabase).

  DATABASE_URL=postgresql://postgres@localhost:5432/postgres python3 supabase/tests/test_game.py

Legt eine frische Datenbank ka_test an, spielt die Migrationen ein und prueft:
Import, Starter-/Tagespacks, Aufstellung mit Sperre, Wertung vorlaeufig und endgueltig,
Streak mit Schutz bei Absage, Belohnungen, Runden und Zugriffsrechte.
"""
import json
import os
import sys
import uuid
from pathlib import Path

import psycopg
import psycopg.conninfo

ROOT = Path(__file__).resolve().parents[1]
ADMIN_URL = os.environ.get("DATABASE_URL", "postgresql://postgres@localhost:5432/postgres")
TEST_DB = "ka_test"

checks = 0


def ok(cond, msg):
    global checks
    checks += 1
    if not cond:
        raise AssertionError(msg)
    print(f"  ok  {msg}")


def setup():
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        c.execute(f"drop database if exists {TEST_DB} with (force)")
        c.execute(f"create database {TEST_DB}")
    conn = psycopg.connect(psycopg.conninfo.make_conninfo(ADMIN_URL, dbname=TEST_DB), autocommit=True)
    for f in [ROOT / "tests" / "supabase_stub.sql", *sorted((ROOT / "migrations").glob("*.sql"))]:
        conn.execute(f.read_text())
    conn.execute("update game_config set allow_time_override = true")
    return conn


class DB:
    def __init__(self, conn):
        self.c = conn

    def at(self, ts):
        self.c.execute("select set_config('app.now', %s, false)", (ts,))

    def service(self):
        self.c.execute("reset role")
        self.c.execute("select set_config('request.jwt.claim.sub', '', false)")
        self.c.execute("set role service_role")

    def user(self, uid):
        self.c.execute("reset role")
        self.c.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),))
        self.c.execute("set role authenticated")

    def anon(self):
        self.c.execute("reset role")
        self.c.execute("select set_config('request.jwt.claim.sub', '', false)")
        self.c.execute("set role anon")

    def admin(self):
        self.c.execute("reset role")

    def rpc(self, fn, *args):
        ph = ", ".join("%s::jsonb" if isinstance(a, (dict, list)) else "%s::text" if isinstance(a, str) else "%s"
                       for a in args)
        vals = [json.dumps(a) if isinstance(a, (dict, list)) else a for a in args]
        return self.c.execute(f"select public.{fn}({ph})", vals).fetchone()[0]

    def q(self, sql, *args):
        return self.c.execute(sql, args).fetchall()

    def one(self, sql, *args):
        return self.c.execute(sql, args).fetchone()[0]

    def fails(self, fn, *args, contains=""):
        try:
            self.rpc(fn, *args)
        except psycopg.Error as e:
            return contains.lower() in str(e).lower()
        return False

    def sql_fails(self, sql, *args):
        try:
            self.c.execute(sql, args).fetchall() if sql.lstrip().lower().startswith("select") else self.c.execute(sql, args)
        except psycopg.Error:
            return True
        return False


# ------------------------------------------------------------------ Testdaten

TEAMS = ["a", "b", "c", "d"]
POS = ["TW", "TW", "ABW", "ABW", "ABW", "ABW", "ABW", "MF", "MF", "MF", "MF", "MF", "ST", "ST", "ST"]


def pid(team, i):
    return 1000 * (TEAMS.index(team) + 1) + i


def squad_payload(taken_at, bumps=None):
    """bumps: {player_id: (dm, dg, da)} relativ zum Grundstand"""
    bumps = bumps or {}
    teams = []
    for t in TEAMS:
        players = []
        for i, pos in enumerate(POS):
            p = pid(t, i)
            dm, dg, da = bumps.get(p, (0, 0, 0))
            base_m = 10 if i not in (1, 14) else 0  # zwei Spieler ohne Einsatz
            players.append({"id": p, "slug": f"spieler-{p}", "firstName": f"Vor{i}", "lastName": f"{t.upper()}{i}",
                            "position": pos, "matches": base_m + dm, "goals": (i % 4) + dg, "assists": (i % 3) + da})
        teams.append({"slug": f"team-{t}-m1-2026-27", "name": f"Team {t.upper()}", "players": players})
    return {"league": {"slug": "test-liga", "name": "Testliga", "season": "2026-27"}, "taken_at": taken_at, "teams": teams}


def match(mid, home, away, kickoff, hg=None, ag=None, cancelled=False):
    return {"id": mid, "slug": f"m{mid}", "home": {"slug": f"team-{home}-m1-2026-27", "name": f"Team {home.upper()}"},
            "away": {"slug": f"team-{away}-m1-2026-27", "name": f"Team {away.upper()}"},
            "kickoff": kickoff, "home_goals": hg, "away_goals": ag, "cancelled": cancelled, "round": 17}


def matches_payload(ms):
    return {"league": {"slug": "test-liga", "name": "Testliga"}, "matches": ms}


def page(player, gw, kind, **kw):
    d = {"player_id": player, "gameweek_id": gw, "kind": kind, "matches": 10, "sub_in": 2, "yellow": 1,
         "yellow_red": 0, "red": 0, "pen_misses": 0, "top_eleven": 3}
    d.update(kw)
    return d


# ------------------------------------------------------------------ Szenario

def main():
    db = DB(setup())
    alice, bob = uuid.uuid4(), uuid.uuid4()
    db.admin()
    db.c.execute("insert into auth.users (id, email) values (%s, 'a@x.de'), (%s, 'b@x.de')", (alice, bob))

    print("Import")
    db.at("2027-03-01T10:00:00+01:00")
    db.service()
    r = db.rpc("ingest_squads", squad_payload("2027-03-01T10:00:00+01:00"))
    ok(r["players"] == 60, "60 Spieler importiert")
    sun1 = "2027-03-07T15:00:00+01:00"
    db.rpc("ingest_matches", matches_payload([match(1, "a", "b", sun1), match(2, "c", "d", sun1),
                                              match(3, "a", "c", "2027-03-14T15:00:00+01:00"),
                                              match(4, "b", "d", "2027-03-14T15:00:00+01:00")]))
    gws = db.q("select id, starts_at at time zone 'Europe/Berlin', ends_at at time zone 'Europe/Berlin' from gameweeks order by starts_at")
    ok(len(gws) == 2, "2 Spielwochen angelegt")
    ok(str(gws[0][1]) == "2027-03-03 00:00:00" and str(gws[0][2]) == "2027-03-10 00:00:00", "Spielwoche 1 laeuft Mi 03.03. bis Mi 10.03.")
    gw1, gw2 = gws[0][0], gws[1][0]
    tiers = dict(db.q("select tier::text, count(*) from players group by 1"))
    ok(tiers.get("legende") == 4 and tiers.get("leistungstraeger") == 9 and tiers.get(None) == 8,
       f"Kartenstufen pro Position: 4 Legenden, 9 Leistungstraeger, 8 ohne Einsatz ohne Stufe ({tiers})")
    ok(db.one("select count(distinct position) from players where tier = 'legende'") == 4, "je Position eine Legende")

    print("Profile und Packs")
    db.user(alice)
    ok(db.fails("game_state") is False, "game_state ohne Profil geht")
    st = db.rpc("game_state")
    ok(st["profile"] is None, "ohne Profil: profile = null")
    db.rpc("ensure_profile", "Alice")
    db.user(bob)
    ok(db.fails("ensure_profile", "alice", contains="vergeben"), "Name doppelt (Gross/Klein) wird abgelehnt")
    db.rpc("ensure_profile", "Bob")
    db.user(alice)
    st = db.rpc("game_state")
    ok(len(st["packs"]) == 3, "3 Starter-Packs")
    ok(st["gameweek"]["id"] == gw1, "Planungswoche ist Spielwoche 1")
    for p in st["packs"]:
        cards = db.rpc("open_pack", p["id"])
        pos = [c["position"] for c in cards]
        ok(pos[:4] == ["TW", "ABW", "MF", "ST"] and pos[4] != "TW", f"Starter-Pack: TW, ABW, MF, ST, Feld ({pos})")
    ok(db.one("select count(*) from cards where owner = %s", alice) == 15, "15 Karten ohne Doppelte")
    again = db.rpc("open_pack", st["packs"][0]["id"])
    ok(len(again) == 5 and db.one("select count(*) from cards where owner = %s", alice) == 15, "Pack zweimal oeffnen aendert nichts")
    d = db.rpc("claim_daily_pack")
    ok(db.fails("claim_daily_pack", contains="morgen"), "zweites Tagespack am selben Tag abgelehnt")
    daily = db.rpc("open_pack", d["pack_id"])
    ok(len(daily) == 3, "Tagespack mit 3 Karten")
    db.at("2027-03-02T09:00:00+01:00")
    ok(db.rpc("game_state")["profile"]["daily_available"] is True, "am naechsten Tag wieder Tagespack")

    print("Aufstellung")
    # Fuer feste Werte: Alice bekommt gezielt Karten (direkt in die Tabelle, als Admin)
    db.admin()
    want = {"TW": pid("a", 0), "ABW": pid("a", 2), "MF": pid("c", 7), "ST": pid("b", 12), "JOKER": pid("a", 8)}
    for p in want.values():
        db.c.execute("insert into cards (owner, player_id) values (%s, %s) on conflict do nothing", (alice, p))
    db.c.execute("update cards set level = 0 where owner = %s", (alice,))
    db.c.execute("insert into cards (owner, player_id, level) values (%s, %s, 0) on conflict do nothing", (bob, pid("d", 1)))
    db.user(alice)
    ok(db.fails("set_lineup_slot", gw1, "TW", pid("a", 2), contains="passt nicht"), "Abwehrspieler nicht ins Tor")
    ok(db.fails("set_lineup_slot", gw1, "JOKER", pid("a", 0), contains="passt nicht"), "Torwart nicht als Joker")
    ok(db.fails("set_lineup_slot", gw1, "TW", pid("d", 1), contains="hast du nicht"), "fremde Karte abgelehnt")
    for slot, p in want.items():
        db.rpc("set_lineup_slot", gw1, slot, p)
    ok(db.fails("set_lineup_slot", gw1, "JOKER", pid("a", 2), contains="schon in deiner"), "derselbe Spieler nicht zweimal")
    db.rpc("set_captain", gw1, "ST")
    st = db.rpc("game_state")
    ok(sum(1 for s in st["lineup"]["slots"] if s["player"]) == 5 and st["lineup"]["captain_slot"] == "ST",
       "5 Spieler aufgestellt, Kapitaen Sturm")
    ok(st["lineup"]["slots"][0]["player"]["next_match"]["opponent"] == "Team B", "naechster Gegner wird angezeigt")

    rnd = db.rpc("create_round", "Stammtisch")
    ok(len(rnd["invite_code"]) == 6, f"Runde gegruendet, Einladungscode {rnd['invite_code']}")
    db.user(bob)
    ok(db.fails("round_table", rnd["id"], contains="nicht in dieser"), "Fremde sehen die Runde nicht")
    db.rpc("join_round", rnd["invite_code"].lower())
    db.user(alice)

    print("Vorher-Stand der Spielerseiten (Samstag)")
    db.at("2027-03-06T08:00:00+01:00")
    db.service()
    need = {r[0] for r in db.q("select player_id from players_needing_pages('before')")}
    ok(need == set(want.values()), "alle 5 Aufgestellten brauchen einen Vorher-Stand")
    db.rpc("ingest_page_snapshots", {"snapshots": [page(p, gw1, "before") for p in want.values()]})
    ok(db.q("select count(*) from players_needing_pages('before')")[0][0] == 0, "danach nichts mehr offen")

    print("Sperre nach Anstoss")
    db.at("2027-03-07T15:30:00+01:00")
    db.user(alice)
    ok(db.fails("set_lineup_slot", gw1, "TW", None, contains="gesperrt"), "gesperrter Torwart nicht tauschbar")
    ok(db.fails("set_captain", gw1, "TW", contains="spielt schon"), "Kapitaen nach Anstoss fest")
    # MF aus Team C: Spiel abgesagt -> bleibt tauschbar
    db.service()
    db.rpc("ingest_matches", matches_payload([match(1, "a", "b", sun1, 2, 0), match(2, "c", "d", sun1, cancelled=True)]))
    db.user(alice)
    db.rpc("set_lineup_slot", gw1, "MF", pid("c", 7))
    ok(True, "Spieler mit abgesagtem Spiel bleibt tauschbar")

    print("Vorlaeufige Wertung (Montag)")
    db.at("2027-03-08T08:00:00+01:00")
    db.service()
    bumps = {pid("a", 0): (1, 0, 0), pid("a", 2): (1, 1, 0), pid("a", 8): (1, 0, 1), pid("b", 12): (1, 0, 0),
             pid("a", 3): (1, 0, 0), pid("b", 0): (1, 0, 0)}
    db.rpc("ingest_squads", squad_payload("2027-03-08T08:00:00+01:00", bumps))
    afters = [page(p, gw1, "after", matches=11) for p in want.values()]
    afters[0]["top_eleven"] = 4                              # Torwart in der Elf der Woche
    afters[3].update(sub_in=3, yellow=2)                    # Stuermer eingewechselt, Gelb
    need_after = {r[0] for r in db.q("select player_id from players_needing_pages('after')")}
    ok(need_after == set(want.values()), "Nachher-Stand fuer alle Aufgestellten faellig")
    db.rpc("ingest_page_snapshots", {"snapshots": afters})
    out = db.rpc("score_due")
    ok(out[0]["final"] is False, "Montag: nur vorlaeufig")
    pts = dict(db.q("select player_id, points from player_scores where gameweek_id = %s", gw1))
    base = dict(db.q("select player_id, base_points from player_scores where gameweek_id = %s", gw1))
    ok(pts[pid("a", 0)] == 30 and base[pid("a", 0)] == 20, f"Torwart: Startelf 8 + Sieg 6 + zu null 8 + Elf der Woche 8 = 30 ({pts[pid('a', 0)]})")
    ok(pts[pid("a", 2)] == 31, f"Abwehr: Startelf 8 + Tor 12 + Sieg 6 + zu null 5 = 31 ({pts[pid('a', 2)]})")
    ok(pts[pid("a", 8)] == 20, f"Joker MF: Startelf 8 + Vorlage 6 + Sieg 6 = 20 ({pts[pid('a', 8)]})")
    ok(pts[pid("b", 12)] == 2, f"Stuermer: eingewechselt 4 + Gelb -2, Niederlage = 2 ({pts[pid('b', 12)]})")
    ok(pid("c", 7) not in pts, "Spieler mit abgesagtem Spiel: keine Punkte")
    ok(base[pid("b", 0)] == 4, f"gegnerischer Torwart (0:2): Einsatz 6, 2. Gegentor -2 = 4 ({base[pid('b', 0)]})")
    res = db.q("select points, threshold, reached, protected, final, level_after from gameweek_results where user_id = %s", alice)[0]
    ok(float(res[0]) == 83.4, f"Alice: 30 + 31 + 0 + 2 x 1,2 + 20 = 83,4 ({res[0]})")
    ok(res[1] == 45 and res[2] and res[3] and not res[4], "Ziel 45 erreicht, geschuetzt, noch vorlaeufig")
    ok(db.one("select streak_level from profiles where user_id = %s", alice) == 1, "Stufe aendert sich vorlaeufig nicht")
    db.user(alice)
    ok(db.fails("score_gameweek", gw1, True, contains="permission"), "Nutzer duerfen nicht werten")

    print("Endgueltige Wertung (Mittwoch)")
    db.at("2027-03-10T06:00:00+01:00")
    db.service()
    db.rpc("ingest_squads", squad_payload("2027-03-10T06:00:00+01:00", bumps))
    out = db.rpc("score_due")
    ok(out[0]["final"] is True, "Mittwoch: endgueltig")
    ok(db.one("select status from gameweeks where id = %s", gw1) == "final", "Spielwoche 1 ist final")
    ok(db.one("select streak_level from profiles where user_id = %s", alice) == 2, "Alice steigt auf Stufe 2")
    ok(db.one("select count(*) from packs where owner = %s and kind = 'reward' and size = 2", alice) == 1, "Belohnungspack mit 2 Karten")
    rb = db.q("select has_lineup, reached, level_after from gameweek_results where user_id = %s", bob)[0]
    ok(rb == (False, False, 1), "Bob ohne Aufstellung: verfehlt, Stufe 1")
    again = db.rpc("score_due")
    ok(all(o["gameweek"] == gw2 for o in again) and db.one("select count(*) from packs where owner = %s and kind = 'reward'", alice) == 1,
       "zweiter Lauf wertet Woche 1 nicht erneut")
    db.user(alice)
    ok(db.fails("set_lineup_slot", gw1, "TW", pid("a", 0), contains="nicht mehr"), "alte Spielwoche gesperrt")
    st = db.rpc("game_state")
    ok(st["gameweek"]["id"] == gw2 and st["threshold"] == 60, "jetzt Spielwoche 2, Ziel 60")
    ok(st["last_result"]["final"] is True and st["last_result"]["reached"] is True, "letztes Ergebnis in game_state")
    cards = db.rpc("my_cards")
    ok(any(c["recent"] == [30] for c in cards if c["id"] == pid("a", 0)), "Karte zeigt letzte Punkte")

    print("Runden")
    db.user(bob)
    tab = db.rpc("round_table", rnd["id"])
    rows = tab["rows"]
    ok([r["username"] for r in rows] == ["Alice", "Bob"] and float(rows[0]["points"]) == 83.4, "Tabelle: Alice vor Bob")
    lus = db.rpc("round_lineups", rnd["id"], gw1)
    ok(any(l["username"] == "Alice" and len(l["slots"]) == 5 for l in lus), "Bob sieht Alices Aufstellung nach der Wertung")
    ok(db.fails("round_lineups", rnd["id"], gw2, contains="sobald"), "laufende Woche bleibt verdeckt")
    ok(db.fails("remove_member", rnd["id"], alice, contains="gegruendet"), "nur Gruender entfernt Mitglieder")
    db.user(alice)
    db.rpc("remove_member", rnd["id"], bob)
    ok(len(db.rpc("round_table", rnd["id"])["rows"]) == 1, "Gruender entfernt Bob")

    print("Schutz bei Absage")
    sun2 = "2027-03-14T15:00:00+01:00"
    db.at("2027-03-11T10:00:00+01:00")
    db.user(alice)
    db.rpc("set_lineup_slot", gw2, "TW", pid("a", 0))
    db.rpc("set_lineup_slot", gw2, "ABW", pid("a", 2))
    db.service()
    db.rpc("ingest_matches", matches_payload([match(3, "a", "c", sun2, cancelled=True), match(4, "b", "d", sun2, 1, 1)]))
    db.at("2027-03-17T06:00:00+01:00")
    db.rpc("ingest_squads", squad_payload("2027-03-17T06:00:00+01:00", bumps))
    db.rpc("score_due")
    r2 = db.q("select points, reached, protected, level_after from gameweek_results where user_id = %s and gameweek_id = %s", alice, gw2)[0]
    ok(float(r2[0]) == 0 and not r2[1] and r2[2] and r2[3] == 2, "Ziel verfehlt, aber geschuetzt: bleibt Stufe 2")
    ok(db.one("select streak_level from profiles where user_id = %s", alice) == 2, "Profil weiter Stufe 2")

    print("Zugriffsrechte")
    db.user(bob)
    ok(db.one("select count(*) from cards") == 1, "Bob sieht nur seine eigene Karte")
    ok(db.one("select count(*) from lineups") == 0, "Bob sieht keine fremden Aufstellungen")
    ok(db.sql_fails("insert into cards (owner, player_id) values (%s, %s)", bob, pid("a", 0)), "direktes Einfuegen von Karten verboten")
    ok(db.fails("ingest_squads", squad_payload("2027-03-17T07:00:00+01:00"), contains="permission"), "Nutzer duerfen nicht importieren")
    db.anon()
    ok(db.sql_fails("select count(*) from players"), "anonyme Besucher sehen keine Spieler")

    print(f"\nAlle {checks} Pruefungen bestanden.")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as e:
        print(f"  FEHLER  {e}")
        sys.exit(1)
