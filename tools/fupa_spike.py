#!/usr/bin/env python3
"""
FuPa-Spike fuer Kreisliga Allstars (Go/No-Go fuer den Neubau).

Prueft fuer ein oder mehrere Teams der aktuellen Saison:
  1. Ist die Teamseite erreichbar (und unter welcher URL)?
  2. Liefert sie Spielerdaten als eingebettetes JSON statt nur als HTML mit CSS-Klassen?
  3. Gibt es Statistikfelder (Einsaetze, Tore, Assists, Karten)?
  4. Antworten naheliegende API-Endpunkte?
  5. Lebt der alte Widget-Endpoint von 2022 noch?

Nur Python-Standardbibliothek, keine Installation noetig.

Aufruf:
  python3 fupa_spike.py
  python3 fupa_spike.py https://www.fupa.net/team/ssv-illerbergthal-m1-2026-27
  python3 fupa_spike.py ssv-illerbergthal-m1-2026-27 sv-beuren-m1-2026-27
  python3 fupa_spike.py --league https://www.fupa.net/league/kreisliga-a3-donau-iller/standing

Ausgabe: Zusammenfassung im Terminal, Rohdaten und report.txt in ./fupa_spike_out/
"""

import json
import os
import re
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, OrderedDict
from html import unescape

BASE = os.environ.get("FUPA_BASE", "https://www.fupa.net")
API_BASE = os.environ.get("FUPA_API_BASE", "https://api.fupa.net")
DEFAULT_TEAMS = ["ssv-illerbergthal-m1-2026-27"]
DEFAULT_LEAGUE = "kreisliga-a3-donau-iller"
LEGACY_WIDGET = (BASE + "/fupa/widget/fupa_widget.php?type=team_widget"
                 "&type_values%5B%5D=kader&value=990247&selected_tab=1")
UA = "KreisligaAllstars-Spike/0.2 (privates Hobbyprojekt; github.com/Bastistr99/KreisligaAllstars)"
TIMEOUT_S = float(os.environ.get("FUPA_TIMEOUT", "15"))
DELAY_S = float(os.environ.get("FUPA_DELAY", "1.0"))
OUT_DIR = "fupa_spike_out"

NAME_KEYS = {"firstname", "lastname", "vorname", "nachname", "fullname",
             "displayname", "name", "playername", "surname", "givenname"}
PLAYERISH_KEYS = {"position", "jerseynumber", "shirtnumber", "trikotnummer", "birthday",
                  "birthdate", "geburtstag", "age", "alter", "nationality", "playerid",
                  "role", "positiongroup"}
STAT_EXACT = {"tore", "einsaetze", "einsatze", "gelb", "rot", "gelbrot", "spiele",
              "red", "yellow", "yellowred", "stats", "statistics", "statistik",
              "scorer", "vorlagen"}
STAT_STEMS = ("goal", "assist", "appearance", "match", "game", "minute",
              "yellow", "redcard", "card", "substitut", "lineup", "startingeleven")

_ssl_ctx = None
_log_lines = []
_forced_family = 0
_orig_getaddrinfo = socket.getaddrinfo


def _getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    if _forced_family and family in (0, socket.AF_UNSPEC):
        family = _forced_family
    return _orig_getaddrinfo(host, port, family, type, proto, flags)


socket.getaddrinfo = _getaddrinfo


def log(line=""):
    print(line)
    _log_lines.append(line)


def ssl_context():
    global _ssl_ctx
    if _ssl_ctx is None:
        try:
            import certifi  # optional, hilft bei python.org-Installationen auf macOS
            _ssl_ctx = ssl.create_default_context(cafile=certifi.where())
        except ImportError:
            _ssl_ctx = ssl.create_default_context()
    return _ssl_ctx


class Resp:
    def __init__(self, url, status, ctype="", text="", final_url=None, error=None):
        self.url, self.status, self.ctype, self.text = url, status, ctype, text
        self.final_url, self.error = final_url or url, error

    def short(self):
        if self.error:
            return f"FEHLER ({self.error})"
        extra = f" -> {self.final_url}" if self.final_url != self.url else ""
        return f"{self.status} {self.ctype.split(';')[0] or '?'} {len(self.text):,} Zeichen{extra}"


def fetch(url, accept="text/html,application/json;q=0.9,*/*;q=0.8"):
    time.sleep(DELAY_S)
    print(f"  ... lade {url}", file=sys.stderr, flush=True)
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept": accept, "Accept-Language": "de-DE,de;q=0.9"})
    ctx = ssl_context() if url.startswith("https") else None
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=ctx) as r:
            raw = r.read()
            cs = r.headers.get_content_charset() or "utf-8"
            return Resp(url, r.status, r.headers.get("Content-Type", ""),
                        raw.decode(cs, "replace"), r.geturl())
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        ctype = e.headers.get("Content-Type", "") if e.headers else ""
        return Resp(url, e.code, ctype, body)
    except urllib.error.URLError as e:
        reason = e.reason
        if isinstance(reason, ssl.SSLCertVerificationError):
            log("  ! SSL-Zertifikatsfehler. Auf macOS mit python.org-Python einmal "
                "'Install Certificates.command' im Ordner Programme/Python 3.x ausfuehren "
                "oder 'pip3 install certifi'.")
        return Resp(url, None, error=str(reason))
    except Exception as e:  # Timeout u. a.
        return Resp(url, None, error=f"{type(e).__name__}: {e}")


# ---------------------------------------------------------------- JSON-Extraktion

_DEC = json.JSONDecoder()
SCRIPT_RE = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)
ASSIGN_RE = re.compile(r"((?:window|self|globalThis)\.[A-Za-z_$][\w$]*|"
                       r"(?:var|let|const)\s+[A-Za-z_$][\w$]*)\s*=\s*")
NEXT_F_RE = re.compile(r"self\.__next_f\.push\(")
FLIGHT_ROW_RE = re.compile(r"(?m)^([0-9a-zA-Z]+):")


def _attr(attrs, name):
    m = re.search(name + r"""\s*=\s*["']([^"']+)""", attrs, re.I)
    return m.group(1) if m else None


def extract_json_blobs(html):
    """Sucht strukturierte Daten in <script>-Tags. Gibt [(label, obj)] und Notizen zurueck."""
    blobs, notes, flight = [], [], []
    for i, m in enumerate(SCRIPT_RE.finditer(html)):
        attrs, content = m.group(1), m.group(2).strip()
        if not content:
            continue
        sid, stype = _attr(attrs, "id"), (_attr(attrs, "type") or "").lower()
        label = f"script#{sid}" if sid else f"script[{i}]"
        if "json" in stype:
            try:
                blobs.append((f"{label} ({stype})", json.loads(content)))
            except ValueError:
                try:
                    blobs.append((f"{label} ({stype})", json.loads(unescape(content))))
                except ValueError:
                    notes.append(f"{label}: type={stype}, aber kein gueltiges JSON ({len(content):,} Zeichen)")
            continue
        for pm in NEXT_F_RE.finditer(content):
            try:
                arr, _ = _DEC.raw_decode(content, pm.end())
                if isinstance(arr, list) and len(arr) > 1 and isinstance(arr[1], str):
                    flight.append(arr[1])
            except ValueError:
                pass
        for am in ASSIGN_RE.finditer(content):
            name, pos = am.group(1), am.end()
            ch = content[pos:pos + 1]
            try:
                if ch in "{[":
                    obj, _ = _DEC.raw_decode(content, pos)
                    blobs.append((f"{label} {name}", obj))
                elif content.startswith("JSON.parse(", pos):
                    s, _ = _DEC.raw_decode(content, pos + len("JSON.parse("))
                    if isinstance(s, str):
                        blobs.append((f"{label} {name} (JSON.parse)", json.loads(s)))
            except ValueError:
                if ch in "{[":
                    notes.append(f"{label}: Zuweisung an {name} gefunden, aber kein striktes JSON")
    if flight:
        text = "".join(flight)
        n = 0
        for fm in FLIGHT_ROW_RE.finditer(text):
            pos = fm.end()
            if text[pos:pos + 1] in "{[":
                try:
                    obj, _ = _DEC.raw_decode(text, pos)
                    blobs.append((f"next_f row {fm.group(1)}", obj))
                    n += 1
                except ValueError:
                    pass
        notes.append(f"Next.js-Streamingdaten (self.__next_f): {len(text):,} Zeichen, {n} JSON-Zeilen geparst")
    return blobs, notes


# ---------------------------------------------------------------- Spieler-Erkennung

def norm(k):
    return re.sub(r"[^a-z]", "", str(k).lower())


def is_stat_key(k):
    nk = norm(k)
    return nk in STAT_EXACT or any(s in nk for s in STAT_STEMS)


def path_pattern(path):
    return re.sub(r"\[\d+\]", "[*]", path)


def stat_keys_in(obj, prefix="", depth=0, out=None):
    """Statistik-artige Schluessel bis Tiefe 2, inkl. Beispielwert."""
    if out is None:
        out = OrderedDict()
    if depth > 2:
        return out
    if isinstance(obj, dict):
        for k, v in obj.items():
            p = f"{prefix}.{k}" if prefix else str(k)
            if is_stat_key(k) and isinstance(v, (int, float, str)) and not isinstance(v, bool):
                out.setdefault(p, v)
            if isinstance(v, (dict, list)):
                stat_keys_in(v, p, depth + 1, out)
    elif isinstance(obj, list) and obj:
        stat_keys_in(obj[0], prefix + "[0]", depth + 1, out)
    return out


def player_score(keys):
    """2 = Vor- und Nachname, 1 = Name plus Position/Trikot/Geburtstag, 0 = nur Name plus Zahlen."""
    keys = {norm(k) for k in keys}
    if ("firstname" in keys or "vorname" in keys) and ("lastname" in keys or "nachname" in keys):
        return 2
    if keys & NAME_KEYS and keys & PLAYERISH_KEYS:
        return 1
    return 0


def looks_like_player(d):
    keys = {norm(k) for k in d}
    if player_score(d.keys()) > 0:
        return True
    # z. B. Tabellenzeilen {name, matches, goals}: nur als schwacher Kandidat
    return bool(keys & NAME_KEYS) and sum(is_stat_key(k) for k in d) >= 2


def find_players(obj, path="$", found=None, depth=0):
    if found is None:
        found = []
    if depth > 40:
        return found
    if isinstance(obj, dict):
        if looks_like_player(obj):
            found.append((path, obj))
        for k, v in obj.items():
            if isinstance(v, (dict, list)):
                find_players(v, f"{path}.{k}", found, depth + 1)
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            if isinstance(v, (dict, list)):
                find_players(v, f"{path}[{i}]", found, depth + 1)
    return found


def _label(v):
    if isinstance(v, dict):
        for k in ("name", "label", "title", "short", "key"):
            if isinstance(v.get(k), str):
                return v[k]
        return "{...}"
    return str(v)


def scalar_preview(d, limit=14):
    parts = []
    for k, v in d.items():
        if isinstance(v, (dict, list)):
            parts.append(f"{k}={'{...}' if isinstance(v, dict) else f'[{len(v)}]'}")
        else:
            s = str(v)
            parts.append(f"{k}={s[:40] + '...' if len(s) > 40 else s}")
        if len(parts) >= limit:
            parts.append("...")
            break
    return ", ".join(parts)


def summarize_players(blobs):
    """Gruppiert Spieler-Kandidaten nach Fundort. Gibt sortierte Gruppen zurueck."""
    groups = OrderedDict()
    for label, obj in blobs:
        for path, d in find_players(obj):
            key = (label, path_pattern(path))
            g = groups.setdefault(key, {"items": [], "keys": Counter()})
            g["items"].append(d)
            g["keys"].update(d.keys())
    ranked = sorted(groups.items(),
                    key=lambda kv: (player_score(kv[1]["keys"]), len(kv[1]["items"])), reverse=True)
    return ranked


def report_groups(ranked, max_groups=3):
    best = None
    for (label, pat), g in ranked[:max_groups]:
        items = g["items"]
        names = {norm(k) for k in g["keys"]}
        score = player_score(g["keys"])
        kind = {2: "Spieler", 1: "wahrscheinlich Spieler", 0: "unsicher, evtl. Tabelle/Verein"}[score]
        log(f"    - {len(items)}x [{kind}] in {label} :: {pat}")
        log(f"      Felder: {', '.join(k for k, _ in g['keys'].most_common(25))}")
        stats = stat_keys_in(items[0])
        if stats:
            log("      Statistikfelder (Beispiel): " +
                ", ".join(f"{k}={v}" for k, v in list(stats.items())[:12]))
        pos_key = next((k for k in g["keys"] if norm(k) in ("position", "positiongroup", "role")), None)
        if pos_key:
            dist = Counter(_label(it.get(pos_key)) for it in items if it.get(pos_key) is not None)
            log(f"      Positionen ({pos_key}): " + ", ".join(f"{p}: {n}" for p, n in dist.most_common(8)))
        id_keys = [k for k in g["keys"] if norm(k) in ("id", "playerid", "slug", "uuid")]
        if id_keys:
            log(f"      Moegliche stabile ID: {', '.join(id_keys)}")
        log(f"      Beispiel: {scalar_preview(items[0])}")
        if best is None and score > 0:
            best = {"count": len(items), "stats": bool(stats), "names": names}
    return best


# ---------------------------------------------------------------- Ablauf

def slug_from(arg):
    m = re.search(r"/team/([^/?#]+)", arg)
    return m.group(1) if m else arg.strip("/")


def save(slug, name, content):
    d = os.path.join(OUT_DIR, slug)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, name), "w", encoding="utf-8") as f:
        f.write(content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, indent=1))


def analyse_html(slug, tag, resp):
    blobs, notes = extract_json_blobs(resp.text)
    save(slug, f"{tag}.html", resp.text)
    for i, (label, obj) in enumerate(blobs):
        save(slug, f"{tag}.json{i:02d}.json", {"_label": label, "data": obj})
    log(f"    Eingebettete JSON-Bloecke: {len(blobs)}" +
        (f" ({', '.join(sorted({l.split(' ')[0] for l, _ in blobs})[:6])})" if blobs else ""))
    for n in notes:
        log(f"    Hinweis: {n}")
    old_classes = len(re.findall(r'class="sc-[a-z0-9]+-\d', resp.text))
    if old_classes:
        log(f"    styled-components-Klassen im HTML: {old_classes} (fragil, nicht darauf bauen)")
    ranked = summarize_players(blobs)
    if ranked:
        log("    Spieler-Kandidaten:")
        best = report_groups(ranked)
    else:
        best = None
        log("    Spieler-Kandidaten: keine im JSON gefunden")
    return best, resp.text


def find_subpages(html, slug):
    links = set(re.findall(r'href="(/team/' + re.escape(slug) + r'/[^"?#]+)"', html))
    pref = [l for l in links if re.search(r"squad|kader|player|spieler|stat", l, re.I)]
    return sorted(pref)[:3]


def check_team(arg):
    slug = slug_from(arg)
    log("")
    log(f"=== Team: {slug}")
    url = f"{BASE}/team/{slug}"
    r = fetch(url)
    log(f"  Teamseite {url}: {r.short()}")
    if r.status in (401, 403, 429, 503):
        log("  -> FuPa weist Skript-Zugriffe ab (Bot-Schutz oder Rate-Limit). Das ist selbst ein Ergebnis: "
            "automatisches Scrapen waere dann nicht verlaesslich.")
    verdict = {"slug": slug, "reachable": r.status == 200, "status": r.status or r.error,
               "players": 0, "stats": False, "source": None}
    if r.status != 200:
        if r.status == 404:
            log("  -> Slug stimmt nicht. Team auf fupa.net im Browser oeffnen und die URL als Argument uebergeben.")
        return verdict
    best, html = analyse_html(slug, "team", r)
    if best:
        verdict.update(players=best["count"], stats=best["stats"], source="Teamseite (JSON)")

    for sub in find_subpages(html, slug):
        sr = fetch(BASE + sub)
        log(f"  Unterseite {sub}: {sr.short()}")
        if sr.status == 200:
            b, _ = analyse_html(slug, re.sub(r"\W+", "_", sub.split(slug)[-1]).strip("_") or "sub", sr)
            if b and (b["count"] > verdict["players"] or (b["stats"] and not verdict["stats"])):
                verdict.update(players=b["count"], stats=b["stats"], source=f"{sub} (JSON)")

    api_urls = [f"{API_BASE}/v1/teams/{slug}", f"{API_BASE}/v1/teams/{slug}/squad",
                f"{API_BASE}/v1/teams/{slug}/players"]
    host = re.escape(API_BASE.split("://", 1)[-1])
    for u in re.findall(r"https?://" + host + r"[^\"'\s<>\\{}]*", html):
        if u not in api_urls and len(api_urls) < 8:
            api_urls.append(u)
    log("  API-Kandidaten:")
    for u in api_urls:
        ar = fetch(u, accept="application/json")
        log(f"    {u}: {ar.short()}")
        if ar.status == 200 and "json" in ar.ctype:
            try:
                obj = json.loads(ar.text)
            except ValueError:
                continue
            save(slug, "api_" + re.sub(r"\W+", "_", u.split("/v1/")[-1])[:60] + ".json", obj)
            ranked = summarize_players([(u, obj)])
            if ranked:
                b = report_groups(ranked, max_groups=2)
                if b and (b["count"] > verdict["players"] or (b["stats"] and not verdict["stats"])):
                    verdict.update(players=b["count"], stats=b["stats"], source=f"API {u}")
    return verdict


def league_slug_from(arg):
    m = re.search(r"/league/([^/?#]+)", arg)
    return m.group(1) if m else arg.strip("/")


def check_league(slug):
    """Liest die Ligatabelle und sammelt alle Team-Slugs (fuer die Saison-Konfiguration)."""
    log("")
    log(f"=== Liga: {slug}")
    url = f"{BASE}/league/{slug}/standing"
    r = fetch(url)
    log(f"  Tabelle {url}: {r.short()}")
    if r.status != 200:
        return []
    save(slug, "league_standing.html", r.text)
    found = re.findall(r'(?:href=|")(?:https?://[^"/]+)?/team/([a-z0-9][a-z0-9-]*)', r.text)
    found += re.findall(r'"slug"\s*:\s*"([a-z0-9-]+-m\d+-\d{4}-\d{2})"', r.text)
    teams = list(OrderedDict.fromkeys(t for t in found if re.search(r"-\d{4}-\d{2}$", t)))
    blobs, _ = extract_json_blobs(r.text)
    log(f"  Eingebettete JSON-Bloecke: {len(blobs)}")
    log(f"  Gefundene Teams: {len(teams)}")
    for t in teams:
        log(f"    {t}")
    return teams


def check_legacy():
    log("")
    log("=== Alter Widget-Endpoint (Code von 2022, SV Beuren 21/22)")
    r = fetch(LEGACY_WIDGET)
    alive = r.status == 200 and "fupa_table_entry_info" in r.text
    log(f"  {r.short()}  -> {'lebt noch' if alive else 'tot bzw. liefert keinen Kader mehr'}")
    return alive


def netcheck(url):
    """Testet dieselbe Seite einmal nur ueber IPv4 und einmal nur ueber IPv6."""
    global _forced_family
    log("")
    log(f"=== Netzcheck ({url})")
    results = []
    for name, fam in (("IPv4", socket.AF_INET), ("IPv6", socket.AF_INET6)):
        _forced_family = fam
        r = fetch(url)
        results.append((name, fam, r))
        log(f"  {name}: {r.short()}")
    answered = [x for x in results if x[2].status]
    if not answered:
        _forced_family = 0
        log("  -> Python bekommt weder ueber IPv4 noch IPv6 eine Antwort.")
        log("     Antwortet curl bei dir trotzdem, haelt FuPa Anfragen von Python-Skripten bewusst hin.")
        return False
    name, fam, _ = sorted(answered, key=lambda x: x[2].status != 200)[0]
    _forced_family = fam
    log(f"  -> weiter mit {name}")
    return True


def main(argv):
    league = DEFAULT_LEAGUE
    if "--league" in argv:
        i = argv.index("--league")
        if i + 1 < len(argv):
            league = league_slug_from(argv[i + 1])
            argv = argv[:i] + argv[i + 2:]
    if "--no-league" in argv:
        league = None
    teams = [a for a in argv if not a.startswith("-")] or DEFAULT_TEAMS
    log(f"FuPa-Spike v0.2  {time.strftime('%Y-%m-%d %H:%M')}  Python {sys.version.split()[0]}")
    if not netcheck(f"{BASE}/team/{slug_from(teams[0])}"):
        log("")
        log("=== Fazit")
        log("  [ROT  ] FuPa antwortet diesem Skript nicht (Timeout ueber IPv4 und IPv6).")
        log("          Bitte zusaetzlich die curl-Zeilen aus dem Chat einzeln ausfuehren und mitschicken.")
        os.makedirs(OUT_DIR, exist_ok=True)
        with open(os.path.join(OUT_DIR, "report.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(_log_lines) + "\n")
        return
    verdicts = [check_team(t) for t in teams]
    league_teams = check_league(league) if league else None
    legacy = check_legacy()

    log("")
    log("=== Fazit")
    for v in verdicts:
        if not v["reachable"]:
            light = "ROT  "
            msg = f"Teamseite nicht erreichbar ({v['status']})"
        elif v["players"] and v["stats"]:
            light = "GRUEN"
            msg = f"{v['players']} Spieler mit Statistikfeldern, Quelle: {v['source']}"
        elif v["players"]:
            light = "GELB "
            msg = f"{v['players']} Spieler, aber ohne Statistikfelder, Quelle: {v['source']}"
        else:
            light = "ROT  "
            msg = "keine strukturierten Spielerdaten, nur HTML-Scraping moeglich"
        log(f"  [{light}] {v['slug']}: {msg}")
    if league_teams is not None:
        log(f"  Liga {league}: {len(league_teams)} Teams aus der Tabelle gelesen"
            + ("" if league_teams else " (keine gefunden, Slug oder Seitenaufbau pruefen)"))
    log(f"  Alter Widget-Endpoint: {'lebt' if legacy else 'tot'}")
    log("")
    log(f"Rohdaten liegen in ./{OUT_DIR}/. Bitte den Block oben (oder {OUT_DIR}/report.txt) in den Chat kopieren.")
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, "report.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(_log_lines) + "\n")


if __name__ == "__main__":
    main(sys.argv[1:])
