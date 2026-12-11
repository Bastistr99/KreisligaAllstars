"""
End-to-End-Test des Imports: nachgebautes FuPa + nachgebautes Supabase-REST auf einem lokalen Postgres.

  DATABASE_URL=postgresql://postgres@localhost:5432/postgres python3 importer/tests/test_import_e2e.py

Spielt eine Spielwoche durch: Spielplan, Kader, Aufstellung, Vorher-Stand, Ergebnisse,
vorlaeufige und endgueltige Wertung. Prueft ausserdem den Abbruch bei 429.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import psycopg
import psycopg.conninfo

REPO = Path(__file__).resolve().parents[2]
ADMIN_URL = os.environ.get("DATABASE_URL", "postgresql://postgres@localhost:5432/postgres")
TEST_DB = "ka_import_test"
SEASON = "2026-27"
TEAMS = [f"team-{c}-m1-{SEASON}" for c in "abcdefgh"]
POS = ["Torwart", "Torwart"] + ["Abwehr"] * 5 + ["Mittelfeld"] * 5 + ["Angriff"] * 3

state = {"now": None, "bumps": {}, "results": {}, "cancelled": set(), "pages": {}, "block": set()}
checks = 0


def ok(cond, msg):
    global checks
    checks += 1
    if not cond:
        print(f"  FEHLER  {msg}")
        sys.exit(1)
    print(f"  ok  {msg}")


def pid(t, i):
    return 10000 + 100 * t + i


def squad(t):
    out = []
    for i, pos in enumerate(POS):
        p = pid(t, i)
        dm, dg, da = state["bumps"].get(p, (0, 0, 0))
        out.append({"id": p, "slug": f"spieler-{p}", "firstName": f"Vor{i}", "lastName": f"T{t}N{i}",
                    "isDeactivated": i == 14 and t == 0, "position": pos, "image": {"path": "x"},
                    "matches": 8 + dm, "goals": i % 3 + dg, "assists": i % 2 + da, "flags": [0], "age": None})
    return {"players": out, "coaches": [{"id": 1, "firstName": "Coach", "lastName": "X", "role": "Trainer"}]}


MATCHES = [  # id, home, away, kickoff
    (501, 0, 1, "2027-03-07T15:00:00+01:00"), (502, 2, 3, "2027-03-07T15:00:00+01:00"),
    (503, 4, 5, "2027-03-07T14:30:00+01:00"), (504, 6, 7, "2027-03-06T16:00:00+01:00"),
    (601, 1, 0, "2027-03-14T15:00:00+01:00"), (602, 3, 2, "2027-03-14T15:00:00+01:00"),
]


def match_json(mid, h, a, ko):
    hg, ag = state["results"].get(mid, (None, None))
    flags = ["cancelled"] if mid in state["cancelled"] else None
    return {"id": mid, "slug": f"m-{mid}", "homeTeam": {"slug": TEAMS[h], "name": {"full": f"Team {h}"}},
            "awayTeam": {"slug": TEAMS[a], "name": {"full": f"Team {a}"}}, "kickoff": ko,
            "homeGoal": hg, "awayGoal": ag, "flags": flags, "round": {"id": 99, "number": 17, "type": "league"}}


class FuPa(BaseHTTPRequestHandler):
    def send(self, code, body, ct="application/json"):
        data = (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(code)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/league/test-liga/standing":
            links = "".join(f'<a href="/team/{s}">x</a>' for s in TEAMS) + '<a href="/team/alt-m1-2021-22">alt</a>'
            return self.send(200, f"<html>{links}</html>", "text/html")
        m = re.match(r"^/api/v1/teams/([^/]+)(/squad)?$", u.path)
        if m and m.group(1) in TEAMS:
            t = TEAMS.index(m.group(1))
            if m.group(1) in state["block"]:
                return self.send(429, {"error": "too many"})
            return self.send(200, squad(t) if m.group(2) else {"id": t, "name": {"full": f"Team {t}"}})
        if u.path == "/api/v1/competitions/test-liga/seasons/current/matches":
            off = int(q.get("offset", ["0"])[0])
            if off:
                return self.send(200, [])
            if "to" in q:
                items = [match_json(*x) for x in MATCHES if x[3][:10] <= q["to"][0]]
            else:
                items = [match_json(*x) for x in MATCHES if x[3][:10] >= q["from"][0]]
            return self.send(200, [{"day": "x", "matches": items}])
        m = re.match(r"^/player/spieler-(\d+)$", u.path)
        if m:
            p = int(m.group(1))
            st = {"matches": 8, "goals": 0, "assists": 0, "yellowCard": 1, "yellowRedCard": 0, "redCard": 0,
                  "substituteIn": 2, "substituteOut": 1, "penaltyHits": 0, "penaltyMisses": 0}
            st.update(state["pages"].get(p, {}))
            data = {"dataHistory": [{"PlayerPage": {"data": {"playerRole": {
                "total": {"matches": 100, "topEleven": st.pop("topEleven", 2)},
                "seasons": [{"team": {"slug": TEAMS[0]}, "statistics": st},
                            {"team": {"slug": "team-a-m1-2025-26"}, "statistics": {"matches": 20, "yellowCard": 5}}]}}}}]}
            return self.send(200, f"<html><script>window.REDUX_DATA = {json.dumps(data)};</script></html>", "text/html")
        return self.send(404, {"error": "not found"})

    def log_message(self, *a):
        pass


class Rest(BaseHTTPRequestHandler):
    conn = None

    def do_POST(self):
        fn = self.path.rsplit("/", 1)[-1]
        args = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or b"{}")
        c = Rest.conn
        c.execute("reset role")
        c.execute("select set_config('app.now', %s, false)", (state["now"],))
        c.execute("set role service_role")
        try:
            if fn == "players_needing_pages":
                res = c.execute("select coalesce(jsonb_agg(t), '[]') from public.players_needing_pages(%s) t",
                                (args["p_kind"],)).fetchone()[0]
            elif "payload" in args:
                res = c.execute(f"select public.{fn}(%s::jsonb)", (json.dumps(args["payload"]),)).fetchone()[0]
            else:
                res = c.execute(f"select public.{fn}()").fetchone()[0]
            code, body = 200, res
        except psycopg.Error as e:
            code, body = 400, {"message": str(e)}
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{srv.server_address[1]}"


def run(job, today, *extra, expect_ok=True):
    env = dict(os.environ, FUPA_BASE=FUPA, FUPA_API_BASE=FUPA + "/api", FUPA_DELAY="0",
               SUPABASE_URL=REST, SUPABASE_SERVICE_KEY="test")
    p = subprocess.run([sys.executable, str(REPO / "importer" / "run.py"), job, "--leagues", "test-liga",
                        "--today", today, "--season", SEASON, *extra], env=env, capture_output=True, text=True,
                       cwd=tempfile.gettempdir())
    out = p.stdout + p.stderr
    if expect_ok and p.returncode != 0:
        print(out)
        ok(False, f"Job {job} fehlgeschlagen")
    return p.returncode, out


def main():
    global FUPA, REST
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        c.execute(f"drop database if exists {TEST_DB} with (force)")
        c.execute(f"create database {TEST_DB}")
    db = psycopg.connect(psycopg.conninfo.make_conninfo(ADMIN_URL, dbname=TEST_DB), autocommit=True)
    for f in [REPO / "supabase/tests/supabase_stub.sql", *sorted((REPO / "supabase/migrations").glob("*.sql"))]:
        db.execute(f.read_text())
    db.execute("update game_config set allow_time_override = true")
    Rest.conn = psycopg.connect(psycopg.conninfo.make_conninfo(ADMIN_URL, dbname=TEST_DB), autocommit=True)
    FUPA, REST = serve(FuPa), serve(Rest)

    def q(sql, *a):
        db.execute("reset role")
        cur = db.execute(sql, a)
        return cur.fetchall() if cur.description else []

    def as_user(uid, sql, *a):
        db.execute("reset role")
        db.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),))
        db.execute("select set_config('app.now', %s, false)", (state["now"],))
        db.execute("set role authenticated")
        return db.execute(sql, a).fetchone()[0]

    print("Mittwoch 03.03.: Spielplan und Kader")
    state["now"] = "2027-03-03T07:00:00+01:00"
    code, out = run("matches", "2027-03-03")
    ok(q("select count(*) from matches")[0][0] == 6, "6 Spiele importiert")
    ok(q("select count(*) from gameweeks")[0][0] == 2, "2 Spielwochen angelegt")
    code, out = run("squads", "2027-03-03")
    ok(q("select count(*) from players")[0][0] == 8 * 15 - 1, "119 Spieler (1 deaktivierter ausgelassen)")
    ok(q("select name from teams where slug = %s", TEAMS[0])[0][0] == "Team 0", "Teamname aus der Team-Schnittstelle")
    ok(q("select count(*) from teams")[0][0] == 8, "alte Saison aus der Tabelle ignoriert")
    ok(q("select position::text from players where id = %s", pid(0, 0))[0][0] == "TW", "Position Torwart -> TW")

    print("Aufstellung")
    uid = uuid.uuid4()
    q("insert into auth.users (id) values (%s)", uid)
    as_user(uid, "select ensure_profile('Basti')")
    lineup = {"TW": pid(0, 0), "ABW": pid(0, 2), "MF": pid(1, 7), "ST": pid(2, 12), "JOKER": pid(0, 8)}
    for p in lineup.values():
        q("insert into cards (owner, player_id) values (%s, %s) on conflict do nothing", uid, p)
    gw1 = q("select id from gameweeks order by starts_at limit 1")[0][0]
    for slot, p in lineup.items():
        as_user(uid, "select set_lineup_slot(%s, %s, %s)", gw1, slot, p)

    print("Samstag 06.03.: Vorher-Stand")
    state["now"] = "2027-03-06T08:00:00+01:00"
    code, out = run("pages-before", "2027-03-06")
    ok("5 Spielerseiten (before)" in out, "5 Spielerseiten geladen")
    ok(q("select count(*) from page_snapshots where kind = 'before'")[0][0] == 5, "5 Vorher-Staende gespeichert")
    ok(q("select yellow from page_snapshots where player_id = %s", pid(0, 0))[0][0] == 1, "nur Saison 2026-27 gezaehlt (Gelb 1, nicht 6)")

    print("Montag 08.03.: Ergebnisse und vorlaeufige Wertung")
    state["results"] = {501: (2, 0), 502: (1, 1), 503: (0, 3), 504: (2, 2)}
    state["bumps"] = {pid(0, 0): (1, 0, 0), pid(0, 2): (1, 1, 0), pid(1, 7): (1, 0, 0), pid(2, 12): (1, 1, 0),
                      pid(0, 8): (1, 0, 1)}
    state["pages"] = {pid(2, 12): {"substituteIn": 3, "yellowCard": 2}, pid(0, 0): {"topEleven": 3}}
    state["now"] = "2027-03-08T08:00:00+01:00"
    run("matches", "2027-03-08")
    code, out = run("weekly", "2027-03-08")
    ok("vorlaeufig" in out, "Wertung vorlaeufig")
    pts = dict(q("select player_id, points from player_scores where gameweek_id = %s", gw1))
    ok(pts.get(pid(0, 0)) == 30, f"Torwart Team 0 (2:0): 8 + 6 + 8 + Elf der Woche 8 = 30 ({pts.get(pid(0, 0))})")
    ok(pts.get(pid(2, 12)) == 12, f"Stuermer Team 2 (1:1): eingewechselt 4 + Tor 8 + Remis 2 - Gelb 2 = 12 ({pts.get(pid(2, 12))})")
    res = q("select points, reached, final from gameweek_results where user_id = %s", uid)[0]
    ok(not res[2], f"vorlaeufig: {res[0]} Punkte")

    print("Mittwoch 10.03.: endgueltig")
    state["now"] = "2027-03-10T06:30:00+01:00"
    run("matches", "2027-03-10")
    code, out = run("weekly", "2027-03-10")
    ok("endgueltig" in out, "Wertung endgueltig")
    ok(q("select status from gameweeks where id = %s", gw1)[0][0] == "final", "Spielwoche final")
    lvl = q("select streak_level from profiles where user_id = %s", uid)[0][0]
    ok(lvl == 2, f"Stufe 2 erreicht ({res[0]} Punkte, Ziel 45)")

    print("Abbruch bei 429")
    state["block"] = {TEAMS[3]}
    runs_before = q("select count(*) from import_runs")[0][0]
    state["now"] = "2027-03-15T08:00:00+01:00"
    code, out = run("weekly", "2027-03-15", expect_ok=False)
    ok(code != 0 and "ABBRUCH" in out, "Job bricht bei 429 ab")
    ok(q("select count(*) from import_runs")[0][0] == runs_before, "kein halber Schnappschuss gespeichert")

    print("Probelauf ohne Datenbank")
    state["block"] = set()
    code, out = run("squads", "2027-03-15", "--dry-run")
    ok(code == 0 and "Probelauf" in out, "Probelauf schreibt nur Dateien")

    print(f"\nAlle {checks} Pruefungen bestanden.")


if __name__ == "__main__":
    main()
