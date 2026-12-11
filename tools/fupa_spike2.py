#!/usr/bin/env python3
"""
FuPa-Spike 2 fuer Kreisliga Allstars: Spielplan, Ergebnisse, Spielbericht, Spielerseite.

Prueft:
  1. Kommende Spiele: Paarungen, Anstosszeit, Spieltag, Status (abgesagt/verlegt)?
  2. Vergangene Spiele: Ergebnisse? Wie funktioniert das Blaettern (pointer)?
  3. Ein Spielbericht: Aufstellungen? Ereignisse wie Tore, Karten, Wechsel mit Minute?
  4. Eine Spielerseite: Karten, Ein-/Auswechslungen, Elfmeter, Elf der Woche?
  5. Welche api.fupa.net-Adressen nutzen diese Seiten?

Nur Python-Standardbibliothek. Aufruf:
  python3 fupa_spike2.py
  python3 fupa_spike2.py --league kreisliga-a3-donau-iller --player andreas-oefner-608712

Ausgabe: Zusammenfassung im Terminal, Rohdaten und report2.txt in ./fupa_spike_out/
"""

import argparse
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, OrderedDict

BASE = os.environ.get("FUPA_BASE", "https://www.fupa.net")
API_HOST = os.environ.get("FUPA_API_BASE", "https://api.fupa.net")
UA = "KreisligaAllstars-Spike/0.3 (privates Hobbyprojekt; github.com/Bastistr99/KreisligaAllstars)"
DELAY_S = float(os.environ.get("FUPA_DELAY", "1.0"))
TIMEOUT_S = 15
OUT_DIR = os.path.join("fupa_spike_out", "spike2")
MAX_API_PROBES = 6

_log_lines = []


def log(line=""):
    print(line)
    _log_lines.append(line)


# ------------------------------------------------------------------ HTTP

def _ctx():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


_CTX = _ctx()


class Resp:
    def __init__(self, url, status, ctype="", text="", final_url=None, error=None):
        self.url, self.status, self.ctype, self.text = url, status, ctype, text
        self.final_url, self.error = final_url or url, error

    def short(self):
        if self.error:
            return f"FEHLER ({self.error})"
        extra = f" -> {self.final_url}" if self.final_url != self.url else ""
        return f"{self.status} {self.ctype.split(';')[0] or '?'} {len(self.text):,} Zeichen{extra}"


def fetch(url, want_json=False):
    time.sleep(DELAY_S)
    print(f"  ... lade {url}", file=sys.stderr, flush=True)
    accept = "application/json" if want_json else "text/html,application/json;q=0.9,*/*;q=0.8"
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept,
                                               "Accept-Language": "de-DE,de;q=0.9"})
    try:
        ctx = _CTX if url.startswith("https") else None
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=ctx) as r:
            cs = r.headers.get_content_charset() or "utf-8"
            return Resp(url, r.status, r.headers.get("Content-Type", ""), r.read().decode(cs, "replace"), r.geturl())
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return Resp(url, e.code, e.headers.get("Content-Type", "") if e.headers else "", body)
    except Exception as e:
        return Resp(url, None, error=f"{type(e).__name__}: {e}")


def save(name, content):
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, name), "w", encoding="utf-8") as f:
        f.write(content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, indent=1))


# ------------------------------------------------------------------ JSON aus HTML

_DEC = json.JSONDecoder()
SCRIPT_RE = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)
ASSIGN_RE = re.compile(r"((?:window|self|globalThis)\.[A-Za-z_$][\w$]*)\s*=\s*")


def extract_json_blobs(html):
    blobs = []
    for i, m in enumerate(SCRIPT_RE.finditer(html)):
        attrs, content = m.group(1), m.group(2).strip()
        if not content:
            continue
        if re.search(r"""type\s*=\s*["'][^"']*json""", attrs, re.I):
            try:
                blobs.append((f"script[{i}]", json.loads(content)))
            except ValueError:
                pass
            continue
        for am in ASSIGN_RE.finditer(content):
            pos = am.end()
            if content[pos:pos + 1] in "{[":
                try:
                    obj, _ = _DEC.raw_decode(content, pos)
                    blobs.append((am.group(1), obj))
                except ValueError:
                    pass
    return blobs


def main_blob(blobs):
    """Groesster Block, in der Regel window.REDUX_DATA."""
    if not blobs:
        return None, None
    return max(blobs, key=lambda b: len(json.dumps(b[1], ensure_ascii=False)))


# ------------------------------------------------------------------ Hilfen

def norm(k):
    return re.sub(r"[^a-z]", "", str(k).lower())


def walk(obj, pred, path="$", out=None, depth=0):
    if out is None:
        out = []
    if depth > 40:
        return out
    if isinstance(obj, dict):
        if pred(obj):
            out.append((path, obj))
        for k, v in obj.items():
            if isinstance(v, (dict, list)):
                walk(v, pred, f"{path}.{k}", out, depth + 1)
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            if isinstance(v, (dict, list)):
                walk(v, pred, f"{path}[{i}]", out, depth + 1)
    return out


def pattern(path):
    return re.sub(r"\[\d+\]", "[*]", path)


def group(found):
    g = OrderedDict()
    for path, d in found:
        g.setdefault(pattern(path), []).append(d)
    return sorted(g.items(), key=lambda kv: len(kv[1]), reverse=True)


def label(v, depth=0):
    """Lesbarer Name fuer Team-/Spieler-Objekte."""
    if isinstance(v, str):
        return v
    if not isinstance(v, dict) or depth > 2:
        return "?"
    for k in ("name", "fullName", "clubName", "title"):
        x = v.get(k)
        if isinstance(x, str) and x:
            return x
        if isinstance(x, dict):
            for kk in ("full", "middle", "short"):
                if isinstance(x.get(kk), str) and x[kk]:
                    return x[kk]
    if v.get("firstName") or v.get("lastName"):
        return f"{v.get('firstName', '')} {v.get('lastName', '')}".strip()
    for k in ("team", "club", "player"):
        if isinstance(v.get(k), dict):
            return label(v[k], depth + 1)
    if isinstance(v.get("slug"), str):
        return v["slug"]
    for x in v.values():
        if isinstance(x, (str, int, float)) and not isinstance(x, bool):
            return str(x)
    return "?"


def scalars(d, limit=16):
    parts = []
    for k, v in d.items():
        if isinstance(v, dict):
            parts.append(f"{k}={{{label(v)}}}")
        elif isinstance(v, list):
            if len(v) <= 4 and all(not isinstance(x, (dict, list)) for x in v):
                parts.append(f"{k}={v}")
            else:
                parts.append(f"{k}=[{len(v)}]")
        else:
            s = str(v)
            parts.append(f"{k}={s[:40] + '...' if len(s) > 40 else s}")
        if len(parts) >= limit:
            parts.append("...")
            break
    return ", ".join(parts)


def outline(obj, depth=0, max_depth=3, lines=None, prefix="", max_lines=28):
    """Kompakter Strukturbaum fuer die Seitendaten."""
    if lines is None:
        lines = []
    if len(lines) >= max_lines or depth > max_depth:
        return lines
    if isinstance(obj, dict):
        for k, v in list(obj.items())[:14]:
            if len(lines) >= max_lines:
                break
            if isinstance(v, dict):
                lines.append(f"{prefix}{k}: {{{len(v)} Felder}}")
                outline(v, depth + 1, max_depth, lines, prefix + "  ", max_lines)
            elif isinstance(v, list):
                lines.append(f"{prefix}{k}: [{len(v)}]")
                if v and isinstance(v[0], (dict, list)):
                    outline(v[0], depth + 1, max_depth, lines, prefix + "  ", max_lines)
            elif depth >= 1:
                s = str(v)
                lines.append(f"{prefix}{k} = {s[:50]}")
    return lines


def page_data(blob):
    """Bei FuPa liegen die Seitendaten unter dataHistory[*].<SeitenName>.data."""
    if isinstance(blob, dict) and isinstance(blob.get("dataHistory"), list):
        pages = OrderedDict()
        for item in blob["dataHistory"]:
            if isinstance(item, dict):
                for name, val in item.items():
                    pages[name] = val.get("data", val) if isinstance(val, dict) else val
        return pages
    return OrderedDict([("(gesamt)", blob)])


def inventory(obj, stems, limit=30):
    """Alle Blatt-Felder, deren Name einen der Wortstaemme enthaelt, mit Beispielwert."""
    found = OrderedDict()

    def rec(o, path, depth):
        if depth > 30 or len(found) >= limit:
            return
        if isinstance(o, dict):
            for k, v in o.items():
                p = f"{path}.{k}"
                if isinstance(v, (dict, list)):
                    if any(s in norm(k) for s in stems) and isinstance(v, list):
                        found.setdefault(pattern(p), f"[{len(v)}]")
                    rec(v, p, depth + 1)
                elif any(s in norm(k) for s in stems):
                    found.setdefault(pattern(p), v)
        elif isinstance(o, list):
            for i, v in enumerate(o[:50]):
                rec(v, f"{path}[{i}]", depth + 1)

    rec(obj, "$", 0)
    return found


# ------------------------------------------------------------------ Erkennung

def is_match(d):
    ks = [norm(k) for k in d]
    return any("home" in k for k in ks) and any("away" in k or "guest" in k for k in ks)


DATE_STEMS = ("kickoff", "date", "time", "start", "anstoss")
SCORE_STEMS = ("goal", "score", "result", "tore", "ergebnis")
STATUS_STEMS = ("status", "state", "flag", "cancel", "postpon", "abgesagt", "verlegt", "live", "finished")
ROUND_STEMS = ("round", "matchday", "spieltag", "gameweek")


def pick(d, stems):
    out = OrderedDict()
    for k, v in d.items():
        if any(s in norm(k) for s in stems) and isinstance(v, list) and \
                all(not isinstance(x, (dict, list)) for x in v):
            if v:
                out[k] = v
        elif any(s in norm(k) for s in stems) and not isinstance(v, (dict, list)):
            out[k] = v
        elif any(s in norm(k) for s in stems) and isinstance(v, dict):
            for kk, vv in v.items():
                if not isinstance(vv, (dict, list)):
                    out[f"{k}.{kk}"] = vv
    return out


def side(d, which):
    keys = [k for k in d if which in norm(k) or (which == "away" and "guest" in norm(k))]
    keys.sort(key=lambda k: (not isinstance(d[k], dict), len(k)))
    return label(d[keys[0]]) if keys else "?"


def describe_match(d):
    date = pick(d, DATE_STEMS)
    score = pick(d, SCORE_STEMS)
    status = pick(d, STATUS_STEMS)
    rnd = pick(d, ROUND_STEMS)
    first_date = next(iter(date.values()), "?")
    sc = ", ".join(f"{k}={v}" for k, v in list(score.items())[:4]) or "kein Ergebnis"
    st = ", ".join(f"{k}={v}" for k, v in list(status.items())[:3])
    rd = ", ".join(f"{k}={v}" for k, v in list(rnd.items())[:2])
    return f"{first_date} | {side(d, 'home')} - {side(d, 'away')} | {sc}" + (f" | {st}" if st else "") + (f" | {rd}" if rd else "")


def is_event(d):
    ks = [norm(k) for k in d]
    has_minute = any("minute" in k for k in ks)
    has_kind = any(k in ("type", "eventtype", "kind", "action") for k in ks) or \
        any(any(s in k for s in ("goal", "card", "substitut", "player")) for k in ks)
    return has_minute and has_kind


def event_type(d):
    for k in ("type", "eventType", "kind", "action"):
        if isinstance(d.get(k), (str, int)):
            return str(d[k])
        if isinstance(d.get(k), dict):
            return label(d[k])
    return "+".join(sorted(k for k in d if any(s in norm(k) for s in ("goal", "card", "substitut"))))[:40] or "?"


def is_player(d):
    ks = {norm(k) for k in d}
    return "firstname" in ks and "lastname" in ks


def is_player_entry(d):
    """Eintrag, der einen Spieler einbettet, z. B. {player: {...}, isStarter: true}."""
    return isinstance(d.get("player"), dict) and is_player(d["player"]) and len(d) > 1


PLAYER_STEMS = ("card", "yellow", "red", "gelb", "rot", "sub", "inout", "einwechs", "auswechs", "minute",
                "penalt", "elfmeter", "teamoftheweek", "totw", "elfderwoche", "bestof", "lineup", "start",
                "bench", "goal", "assist", "match", "appearance", "season", "competition")


# ------------------------------------------------------------------ Seiten

api_urls = OrderedDict()


def collect_api_urls(html):
    host = re.escape(API_HOST.split("://", 1)[-1])
    for u in re.findall(r"https?://" + host + r"[^\"'\s<>\\{}]*", html):
        u = u.rstrip(".,;)")
        if u.rstrip("/") != API_HOST.rstrip("/"):
            api_urls.setdefault(u, None)


def analyse_matches(tag, url):
    log("")
    log(f"=== {tag}: {url}")
    r = fetch(url)
    log(f"  {r.short()}")
    res = {"ok": False, "count": 0, "dates": False, "scores": 0, "links": [], "best_slug": None}
    if r.status != 200:
        return res
    save(f"{tag}.html", r.text)
    collect_api_urls(r.text)
    blobs = extract_json_blobs(r.text)
    lbl, blob = main_blob(blobs)
    res["links"] = list(OrderedDict.fromkeys(re.findall(r'href="(/match/[^"?#]+)"', r.text)))
    log(f"  JSON-Bloecke: {len(blobs)}, groesster: {lbl}, Links auf Spielberichte: {len(res['links'])}")
    if blob is None:
        return res
    save(f"{tag}.json", blob)
    pages = page_data(blob)
    for name, data in pages.items():
        if not walk(data, is_match):
            continue
        log(f"  Seitendaten {name}:")
        for line in outline(data, max_depth=2, max_lines=12):
            log(f"    {line}")
    groups = group(walk(blob, is_match))
    if not groups:
        log("  Keine Spiel-Objekte (home/away) gefunden.")
        return res
    for pat, items in groups[:2]:
        keys = Counter(k for it in items for k in it)
        log(f"  - {len(items)} Spiele unter {pat}")
        log(f"    Felder: {', '.join(k for k, _ in keys.most_common(30))}")
        log(f"    Rohbeispiel: {scalars(items[0])}")
        for it in items[:6]:
            log(f"    {describe_match(it)}")
        if len(items) > 6:
            log(f"    ... und {len(items) - 6} weitere, letztes: {describe_match(items[-1])}")
    items = groups[0][1]
    res.update(ok=True, count=len(items),
               dates=any(pick(it, DATE_STEMS) for it in items),
               scores=sum(1 for it in items if any(isinstance(v, (int, float)) and not isinstance(v, bool)
                                                    for v in pick(it, SCORE_STEMS).values())))
    scored = [it for it in items if any(isinstance(v, (int, float)) and not isinstance(v, bool)
                                        for v in pick(it, SCORE_STEMS).values()) and isinstance(it.get("slug"), str)]
    if scored:  # juengstes Spiel mit Ergebnis, dort ist der Spielbericht am ehesten gepflegt
        res["best_slug"] = max(scored, key=lambda it: str(next(iter(pick(it, DATE_STEMS).values()), "")))["slug"]
    pag = inventory(blob, ("pointer", "cursor", "nextpage", "prevpage", "next", "prev", "pagination"), limit=8)
    if pag:
        log("  Blaettern-Felder: " + "; ".join(f"{k}={str(v)[:60]}" for k, v in pag.items()))
    return res


def analyse_match_detail(path):
    url = BASE + path
    log("")
    log(f"=== Spielbericht: {url}")
    r = fetch(url)
    log(f"  {r.short()}")
    res = {"ok": False, "events": Counter(), "players": 0}
    if r.status != 200:
        return res
    save("match.html", r.text)
    collect_api_urls(r.text)
    blobs = extract_json_blobs(r.text)
    lbl, blob = main_blob(blobs)
    if blob is None:
        log("  Kein JSON gefunden.")
        return res
    save("match.json", blob)
    res["ok"] = True
    for name, data in page_data(blob).items():
        lines = outline(data, max_depth=2, max_lines=20)
        if len(lines) > 1:
            log(f"  Seitendaten {name}:")
            for line in lines:
                log(f"    {line}")
    ev = group(walk(blob, is_event))
    if ev:
        for pat, items in ev[:2]:
            types = Counter(event_type(it) for it in items)
            res["events"].update(types)
            log(f"  - {len(items)} Ereignisse unter {pat}")
            log(f"    Typen: {', '.join(f'{t}: {n}' for t, n in types.most_common(10))}")
            log(f"    Beispiel: {scalars(items[0])}")
    else:
        log("  Keine Ereignisse mit Minute gefunden.")
    entries = [g for g in group(walk(blob, is_player_entry)) if "event" not in g[0].lower()]
    for pat, items in entries[:3]:
        log(f"  - {len(items)} Spieler-Eintraege unter {pat}")
        log(f"    Beispiel: {scalars(items[0], limit=12)}")
    pl = [g for g in group(walk(blob, is_player)) if "event" not in g[0].lower()]
    if pl and not entries:
        for pat, items in pl[:3]:
            log(f"  - {len(items)} Spieler unter {pat}")
            log(f"    Beispiel: {scalars(items[0], limit=12)}")
    res["players"] = sum(len(i) for p, i in pl if "lineup" in p.lower() or "formation" in p.lower()) or \
        sum(len(i) for _, i in pl[:2])
    inv = inventory(blob, ("card", "yellow", "red", "sub", "minute", "penalt", "lineup", "formation",
                           "scorer", "goal", "assist", "captain", "bench"), limit=20)
    if inv:
        log("  Relevante Felder: " + "; ".join(f"{k.replace('$.', '')}={str(v)[:30]}" for k, v in inv.items()))
    return res


def analyse_player(slug):
    url = f"{BASE}/player/{slug}"
    log("")
    log(f"=== Spielerseite: {url}")
    r = fetch(url)
    log(f"  {r.short()}")
    res = {"ok": False, "found": []}
    if r.status != 200:
        return res
    save("player.html", r.text)
    collect_api_urls(r.text)
    text_hits = {w: len(re.findall(w, r.text, re.I)) for w in
                 ("Elf der Woche", "Elfmeter", "eingewechselt", "ausgewechselt", "Gelb", "Rot", "Startelf")}
    log("  Begriffe im HTML: " + ", ".join(f"{w}: {n}" for w, n in text_hits.items()))
    blobs = extract_json_blobs(r.text)
    lbl, blob = main_blob(blobs)
    if blob is None:
        log("  Kein JSON gefunden.")
        return res
    save("player.json", blob)
    res["ok"] = True
    for name, data in page_data(blob).items():
        lines = outline(data, max_lines=22)
        if len(lines) > 1:
            log(f"  Seitendaten {name}:")
            for line in lines:
                log(f"    {line}")
    inv = inventory(blob, PLAYER_STEMS, limit=40)
    if inv:
        log("  Statistik-Felder:")
        for k, v in inv.items():
            log(f"    {k.replace('$.', '')} = {str(v)[:40]}")
    want = {"Karten": ("card", "yellow", "red"), "Wechsel": ("sub", "inout", "einwechs", "auswechs"),
            "Elfmeter": ("penalt", "elfmeter"), "Elf der Woche": ("teamoftheweek", "totw", "elfderwoche", "bestof"),
            "Startelf": ("lineup", "start")}
    for name, stems in want.items():
        if any(any(s in norm(k.split(".")[-1]) for s in stems) for k in inv):
            res["found"].append(name)
    return res


def probe_apis(extra):
    for u in extra:
        api_urls.setdefault(u, None)
    urls = list(api_urls)[:MAX_API_PROBES]
    if not urls:
        return
    log("")
    log("=== api.fupa.net-Adressen (aus den Seiten oder geraten)")
    for u in urls:
        r = fetch(u, want_json=True)
        line = f"  {u}: {r.short()}"
        if r.status == 200 and "json" in r.ctype:
            try:
                obj = json.loads(r.text)
                m, e, p = len(walk(obj, is_match)), len(walk(obj, is_event)), len(walk(obj, is_player))
                line += f"  [Spiele {m}, Ereignisse {e}, Spieler {p}]"
                save("api_" + re.sub(r"\W+", "_", u.split("://", 1)[-1])[:80] + ".json", obj)
            except ValueError:
                pass
        log(line)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--league", default="kreisliga-a3-donau-iller")
    ap.add_argument("--player", default="andreas-oefner-608712")
    args = ap.parse_args()
    league = re.sub(r"^.*/league/([^/?#]+).*$", r"\1", args.league)
    player = re.sub(r"^.*/player/([^/?#]+).*$", r"\1", args.player)

    log(f"FuPa-Spike 2  {time.strftime('%Y-%m-%d %H:%M')}  Python {sys.version.split()[0]}")
    up = analyse_matches("Kommende Spiele", f"{BASE}/league/{league}/matches")
    prev = analyse_matches("Vergangene Spiele", f"{BASE}/league/{league}/matches?pointer=prev")
    link = f"/match/{prev['best_slug']}" if prev.get("best_slug") else (prev["links"] or up["links"] or [None])[0]
    detail = analyse_match_detail(link) if link else {"ok": False, "events": Counter(), "players": 0}
    if not link:
        log("")
        log("=== Spielbericht: kein Link auf /match/... gefunden")
    pl = analyse_player(player)
    match_slug = link.split("/match/")[-1] if link else None
    guesses = [f"{API_HOST}/v1/players/{player}"]
    if match_slug:
        guesses.append(f"{API_HOST}/v1/matches/{match_slug}")
    probe_apis(guesses)

    log("")
    log("=== Fazit")
    log(f"  Spielplan:     {up['count']} kommende Spiele, Anstosszeit {'ja' if up['dates'] else 'nicht gefunden'}")
    log(f"  Ergebnisse:    {prev['count']} vergangene Spiele, davon {prev['scores']} mit Torzahlen")
    if detail["ok"]:
        ev = ", ".join(f"{t}: {n}" for t, n in detail["events"].most_common(6)) or "keine"
        log(f"  Spielbericht:  Ereignisse {ev}; Spieler in Aufstellungen: {detail['players']}")
    else:
        log("  Spielbericht:  nicht geladen")
    log(f"  Spielerseite:  {'gefunden: ' + ', '.join(pl['found']) if pl['found'] else 'keine Detailfelder erkannt'}")
    log("")
    log(f"Rohdaten in ./{OUT_DIR}/. Bitte den Block oben (oder {OUT_DIR}/report2.txt) in den Chat kopieren.")
    save("report2.txt", "\n".join(_log_lines) + "\n")


if __name__ == "__main__":
    main()
