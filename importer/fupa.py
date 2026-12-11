"""
FuPa-Client fuer Kreisliga Allstars: liest Tabelle, Kader, Spielplan und Spielerseiten.

Nur Python-Standardbibliothek. Hoeflich: ehrlicher User-Agent, Pause zwischen Abrufen,
Abbruch bei 401/403/429. Die Schnittstellen sind inoffiziell (dieselben, die fupa.net selbst laedt).
"""
import json
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from collections import Counter, OrderedDict

BASE = os.environ.get("FUPA_BASE", "https://www.fupa.net")
API = os.environ.get("FUPA_API_BASE", "https://api.fupa.net")
UA = "KreisligaAllstars-Import/2.0 (privates Hobbyprojekt; github.com/Bastistr99/KreisligaAllstars)"
DELAY_S = float(os.environ.get("FUPA_DELAY", "1.0"))
TIMEOUT_S = 20

POSITIONS = {"torwart": "TW", "abwehr": "ABW", "verteidigung": "ABW", "mittelfeld": "MF",
             "angriff": "ST", "sturm": "ST"}
CLUB_PREFIXES = {"asv", "bsv", "djk", "esv", "fc", "fsv", "fv", "sc", "sf", "sg", "sgm", "spvgg", "ssv", "sv",
                 "tsg", "tsv", "tv", "vfb", "vfl"}


class FetchError(Exception):
    pass


class Blocked(FetchError):
    """FuPa blockt oder drosselt: sofort aufhoeren."""


def _ctx():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


_CTX = _ctx()
requests_made = 0


def fetch(url, want_json=False, retries=2):
    global requests_made
    accept = "application/json" if want_json else "text/html,application/json;q=0.9"
    last = None
    for attempt in range(retries + 1):
        time.sleep(DELAY_S * (1 + 2 * attempt))
        requests_made += 1
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept,
                                                   "Accept-Language": "de-DE,de;q=0.9"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=_CTX if url.startswith("https") else None) as r:
                text = r.read().decode(r.headers.get_content_charset() or "utf-8", "replace")
            return json.loads(text) if want_json else text
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 429):
                raise Blocked(f"{url}: HTTP {e.code}, FuPa blockt oder drosselt")
            if e.code == 404:
                raise FetchError(f"{url}: HTTP 404")
            last = f"HTTP {e.code}"
        except ValueError:
            raise FetchError(f"{url}: Antwort ist kein JSON")
        except Exception as e:  # Timeout, Verbindung
            last = f"{type(e).__name__}: {e}"
    raise FetchError(f"{url}: {last} (nach {retries + 1} Versuchen)")


# ------------------------------------------------------------------ JSON aus HTML

_DEC = json.JSONDecoder()


def redux_data(html):
    """Die Seitendaten, die fupa.net als window.REDUX_DATA in die Seite schreibt."""
    m = re.search(r"window\.REDUX_DATA\s*=\s*", html)
    if not m:
        raise FetchError("Seite ohne REDUX_DATA, hat FuPa den Seitenaufbau geaendert?")
    obj, _ = _DEC.raw_decode(html, m.end())
    return obj


def walk(obj, pred, depth=0):
    if depth > 40:
        return
    if isinstance(obj, dict):
        if pred(obj):
            yield obj
        for v in obj.values():
            if isinstance(v, (dict, list)):
                yield from walk(v, pred, depth + 1)
    elif isinstance(obj, list):
        for v in obj:
            if isinstance(v, (dict, list)):
                yield from walk(v, pred, depth + 1)


def name_of(v):
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        n = v.get("name")
        if isinstance(n, str) and n.strip():
            return n.strip()
        if isinstance(n, dict):
            for k in ("full", "middle", "short"):
                if isinstance(n.get(k), str) and n[k].strip():
                    return n[k].strip()
    return None


def name_from_slug(slug):
    base = re.sub(r"-m\d+-\d{4}-\d{2}$", "", slug)
    return " ".join(w.upper() if w in CLUB_PREFIXES else w.capitalize() for w in base.split("-"))


def to_int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


# ------------------------------------------------------------------ Liga und Kader

def league_teams(league):
    """Teams der aktuellen Saison aus der Tabellenseite: (saison, [slugs])."""
    html = fetch(f"{BASE}/league/{league}/standing")
    found = re.findall(r'(?:href=|")(?:https?://[^"/]+)?/team/([a-z0-9][a-z0-9-]*)', html)
    found += re.findall(r'"slug"\s*:\s*"([a-z0-9-]+-m\d+-\d{4}-\d{2})"', html)
    found = [t for t in found if re.search(r"-\d{4}-\d{2}$", t)]
    if not found:
        raise FetchError(f"{league}: keine Teams in der Tabelle gefunden")
    season = Counter(t[-7:] for t in found).most_common(1)[0][0]
    return season, list(OrderedDict.fromkeys(t for t in found if t.endswith(season)))


def team_squad(slug):
    """Kader eines Teams: (teamname, [spieler])."""
    squad = fetch(f"{API}/v1/teams/{slug}/squad", want_json=True)
    raw = squad.get("players") if isinstance(squad, dict) else None
    if not isinstance(raw, list):
        raise FetchError(f"{slug}: Kader ohne 'players'-Liste")
    try:
        info = fetch(f"{API}/v1/teams/{slug}", want_json=True)
    except FetchError:
        info = None
    team_name = None
    if isinstance(info, dict):
        team_name = name_of(info) or name_of(info.get("club") if isinstance(info.get("club"), dict) else None)
    players = []
    for p in raw:
        if not isinstance(p, dict) or p.get("isDeactivated") or not p.get("id"):
            continue
        pos_raw = p.get("position")
        pos_raw = name_of(pos_raw) if isinstance(pos_raw, dict) else (pos_raw or "")
        players.append({
            "id": int(p["id"]),
            "slug": p.get("slug") or str(p["id"]),
            "firstName": (p.get("firstName") or "").strip(),
            "lastName": (p.get("lastName") or "").strip(),
            "position": POSITIONS.get(str(pos_raw).strip().lower()),
            "matches": to_int(p.get("matches")),
            "goals": to_int(p.get("goals")),
            "assists": to_int(p.get("assists")),
        })
    return team_name or name_from_slug(slug), players


# ------------------------------------------------------------------ Spielplan

def _is_match(d):
    return isinstance(d.get("homeTeam"), dict) and isinstance(d.get("awayTeam"), dict) and d.get("kickoff")


def normalize_match(d):
    flags = d.get("flags") or []
    rnd = d.get("round")
    rnd_no = None
    if isinstance(rnd, dict):
        for k in ("number", "name", "slug"):
            if isinstance(rnd.get(k), int):
                rnd_no = rnd[k]
                break
            if isinstance(rnd.get(k), str) and rnd[k].isdigit():
                rnd_no = int(rnd[k])
                break
    elif isinstance(rnd, int):
        rnd_no = rnd
    home, away = d["homeTeam"], d["awayTeam"]
    return {
        "id": int(d["id"]),
        "slug": d.get("slug"),
        "home": {"slug": home.get("slug"), "name": name_of(home) or name_from_slug(home.get("slug", "?"))},
        "away": {"slug": away.get("slug"), "name": name_of(away) or name_from_slug(away.get("slug", "?"))},
        "kickoff": d["kickoff"],
        "home_goals": d.get("homeGoal") if isinstance(d.get("homeGoal"), int) else None,
        "away_goals": d.get("awayGoal") if isinstance(d.get("awayGoal"), int) else None,
        "cancelled": "cancelled" in flags if isinstance(flags, list) else False,
        "round": rnd_no,
    }


def league_matches(league, date_from, date_to, today, page_size=25, max_pages=8):
    """Spiele zwischen date_from und date_to (JJJJ-MM-TT), vergangene und kommende."""
    out = OrderedDict()
    base = f"{API}/v1/competitions/{league}/seasons/current/matches"
    # vergangene Spiele rueckwaerts bis date_from
    for page in range(max_pages):
        data = fetch(f"{base}?to={today}&sort=desc&limit={page_size}&offset={page * page_size}", want_json=True)
        ms = [normalize_match(m) for m in walk(data, _is_match)]
        for m in ms:
            if m["slug"] and m["home"]["slug"] and m["away"]["slug"]:
                out[m["id"]] = m
        if len(ms) < page_size or min((m["kickoff"][:10] for m in ms), default=today) < date_from:
            break
    # kommende Spiele vorwaerts bis date_to
    for page in range(max_pages):
        data = fetch(f"{base}?from={today}&fallback=true&limit={page_size}&offset={page * page_size}", want_json=True)
        ms = [normalize_match(m) for m in walk(data, _is_match)]
        for m in ms:
            if m["home"]["slug"] and m["away"]["slug"]:
                out[m["id"]] = m
        if len(ms) < page_size or max((m["kickoff"][:10] for m in ms), default=today) > date_to:
            break
    return [m for m in out.values() if date_from <= m["kickoff"][:10] <= date_to]


# ------------------------------------------------------------------ Spielerseite

PAGE_FIELDS = {"matches": "matches", "goals": "goals", "assists": "assists", "yellowCard": "yellow",
               "yellowRedCard": "yellow_red", "redCard": "red", "substituteIn": "sub_in",
               "substituteOut": "sub_out", "penaltyHits": "pen_hits", "penaltyMisses": "pen_misses",
               "topEleven": "top_eleven"}


def player_page(slug, season):
    """Saisonwerte von der Spielerseite. season z. B. '2026-27'. Elf der Woche = Karrierewert."""
    data = redux_data(fetch(f"{BASE}/player/{slug}"))
    roles = list(walk(data, lambda d: isinstance(d.get("playerRole"), dict)))
    if not roles:
        raise FetchError(f"{slug}: keine Spielerdaten auf der Seite")
    role = roles[0]["playerRole"]
    out = {v: 0 for v in PAGE_FIELDS.values()}
    found = False
    for s in role.get("seasons") or []:
        team = s.get("team") or {}
        if not str(team.get("slug", "")).endswith(season):
            continue
        found = True
        for k, v in PAGE_FIELDS.items():
            if k != "topEleven":
                out[v] += to_int((s.get("statistics") or {}).get(k))
    total = role.get("total") or {}
    out["top_eleven"] = to_int(total.get("topEleven"))
    out["season_found"] = found
    return out
