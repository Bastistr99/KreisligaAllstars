// Demo-Modus: dieselben Spielregeln wie in der Datenbank, mit einer erfundenen Liga im Browser.
// Spielstaende sind ausgedacht; Namen von Vereinen und Spielern sind Fantasie.
import type {
  Api, Gameweek, GameState, Match, PackInfo, Player, Position, RoundInfo, RoundLineup, RoundTable, Slot, Tier,
  WeekResult,
} from "../types";
import { fits } from "../types";

// ---------------------------------------------------------------- Regeln (wie game_config)

const S = {
  appearance: 6, start: 8, sub: 4,
  goal: { TW: 15, ABW: 12, MF: 10, ST: 8 } as Record<Position, number>,
  assist: 6, win: 6, draw: 2,
  clean: { TW: 8, ABW: 5, MF: 0, ST: 0 } as Record<Position, number>,
  conceded: { TW: -2, ABW: 0, MF: 0, ST: 0 } as Record<Position, number>,
  yellow: -2, yellowRed: -6, red: -10, penMiss: -4, topEleven: 8,
};
const THRESHOLDS = [45, 60, 75, 90, 110];
const REWARDS: { cards: number; min_tier?: Tier }[] = [
  { cards: 2 }, { cards: 3 }, { cards: 4 }, { cards: 5, min_tier: "leistungstraeger" }, { cards: 6, min_tier: "legende" },
];
const ODDS = { legende: 0.05, leistungstraeger: 0.2 };
const CAPTAIN = 0.2, LEVEL = 0.02, MAX_LEVEL = 5;

// ---------------------------------------------------------------- Fantasiedaten

const TEAMS = ["SV Eckfahne", "FC Kreidestrich", "TSV Abseitsfalle", "SpVgg Doppelpass", "SC Flutlicht",
  "FV Vereinsheim", "SG Querlatte", "TSV Nachspielzeit", "SV Bananenflanke", "FC Stollenschuh",
  "SC Halbzeitpfiff", "FV Elfmeterpunkt", "SV Kopfball", "TSG Rasenmäher", "SG Grätsche", "FC Torlinie"];
const FIRST = ["Lukas", "Jonas", "Felix", "Maximilian", "Tobias", "Simon", "Florian", "Julian", "Daniel", "Philipp",
  "Fabian", "Sebastian", "Dominik", "Marco", "Kevin", "Patrick", "Andreas", "Michael", "Stefan", "Johannes",
  "Benedikt", "Moritz", "Niklas", "Timo", "David", "Manuel", "Christian", "Marcel", "Alexander", "Matthias",
  "Leon", "Elias", "Luca", "Paul", "Jan", "Tim", "Nico", "Robin", "Dennis", "Sven", "Kai", "Erik", "Emre",
  "Can", "Luka", "Marko", "Hakan", "Dario"];
const LAST = ["Müller", "Schmid", "Huber", "Wagner", "Bauer", "Mayer", "Hofmann", "Weber", "Fischer", "Keller",
  "Brandl", "Riedl", "Gruber", "Bader", "Zeller", "Kienle", "Häußler", "Schwarz", "Wiedemann", "Fuchs", "Ott",
  "Berger", "Lechner", "Wolf", "Hartmann", "Kraus", "Lang", "Maier", "Seitz", "Vogel", "Böck", "Stadler",
  "Kohler", "Brenner", "Pfister", "Uhl", "Ziegler", "Rauch", "Haas", "Engel", "Kaya", "Yılmaz", "Petrović",
  "Rossi", "Novak", "Demir"];
const BOTS = ["Kalle", "Moni", "Ferdl"];
const SQUAD: Position[] = ["TW", "TW", "TW", ...Array(7).fill("ABW"), ...Array(7).fill("MF"), ...Array(5).fill("ST")];

// ---------------------------------------------------------------- Zustand

interface DPlayer {
  id: number; slug: string; first: string; last: string; pos: Position; team: string; skill: number;
  m: number; g: number; a: number; form: number | null; tier: Tier | null;
  hist: { gw: number; base: number; played: number }[];
}
interface DMatch { id: number; gw: number; home: string; away: string; kickoff: string; hg: number | null; ag: number | null; cancelled: boolean }
interface DScore { points: number; base: number; played: number }
interface DPack { id: number; kind: PackInfo["kind"]; size: number; min_tier: Tier | null; positions: string[] | null; label: string; opened: boolean; contents: Player[] | null }
interface DLineup { captain: Slot | null; slots: Partial<Record<Slot, number>> }
interface DBot { id: string; name: string; level: number; completed: number; skill: number; pending?: { lineup: Partial<Record<Slot, number>>; captain: Slot }; results: Record<number, { points: number; reached: boolean; lineup: Partial<Record<Slot, number>>; captain: Slot }> }
interface DRound { id: number; name: string; code: string; owner: string; members: Record<string, string> }
/** Echte Kader und Spielplan aus `python3 importer/run.py export-demo` (web/public/liga.json) */
export interface LigaData {
  generated: string;
  leagues: { slug: string; season: string }[];
  teams: { slug: string; name: string; league: string }[];
  players: { id: number; slug: string; firstName: string; lastName: string; position: Position | null; team: string; matches: number; goals: number; assists: number }[];
  matches: { id: number; home: string; away: string; kickoff: string; cancelled: boolean }[];
}

interface DState {
  v: 1; rng: number; now: string; phase: "before" | "played"; seq: number; real?: boolean;
  teams: { slug: string; name: string; strength: number }[];
  players: DPlayer[]; gws: Gameweek[]; matches: DMatch[];
  scores: Record<number, Record<number, DScore>>;
  profile: { username: string; level: number; completed: number; lastDaily: string | null; created: string } | null;
  cards: Record<number, { id: number; level: number }>;
  packs: DPack[]; lineups: Record<number, DLineup>; results: WeekResult[];
  bots: DBot[]; rounds: DRound[];
}

const KEY_BASE = "kreisliga-allstars-demo-v1";
const DAY = 86400000;
const START = Date.parse("2027-03-03T00:00:00+01:00"); // Mittwoch vor dem Rueckrundenstart

function rand(s: DState): number {
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(s: DState, xs: T[]): T => xs[Math.floor(rand(s) * xs.length)];
function poisson(s: DState, lambda: number): number {
  const l = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= rand(s); } while (p > l);
  return k - 1;
}
function weighted<T>(s: DState, xs: T[], w: (x: T) => number): T {
  const total = xs.reduce((a, x) => a + w(x), 0);
  let r = rand(s) * total;
  for (const x of xs) { r -= w(x); if (r <= 0) return x; }
  return xs[xs.length - 1];
}
const iso = (t: number) => new Date(t).toISOString();

/** Zeitpunkt von 0 Uhr deutscher Zeit an einem Kalendertag (beachtet Sommerzeit) */
function berlinMidnight(y: number, m: number, d: number): number {
  let t = Date.UTC(y, m - 1, d) - 3600000;
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(new Date(t)));
  if (h === 1) t -= 3600000;
  return t;
}
/** Beginn der Spielwoche (Mittwoch 0 Uhr) fuer einen Anstoss */
function gwStartOf(isoTs: string): number {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(new Date(isoTs))) p[x.type] = x.value;
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  const local = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) - ((wd - 3 + 7) % 7) * DAY);
  return berlinMidnight(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate());
}
function plusWeek(start: number): number {
  const d = new Date(start + 7 * DAY + 12 * 3600000);
  return berlinMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
const berlinDate = (isoTs: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date(isoTs));

function load(KEY: string): DState | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as DState) : null;
  } catch {
    return null;
  }
}
function save(KEY: string, s: DState) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* Vorschau ohne Speicher: dann nur im Arbeitsspeicher */ }
}

// ---------------------------------------------------------------- Welt erzeugen

function createWorld(liga?: LigaData | null): DState {
  const s: DState = {
    v: 1, rng: 20270307, now: iso(START + 10 * 3600000), phase: "before", seq: 1,
    teams: [], players: [], gws: [], matches: [], scores: {}, profile: null, cards: {}, packs: [],
    lineups: {}, results: [], bots: [], rounds: [],
  };
  s.bots = BOTS.map((name, i) => ({ id: `bot-${i}`, name, level: 1, completed: 0, skill: [0.8, 0.55, 0.3][i], results: {} }));
  if (liga && liga.teams.length >= 4 && liga.players.some((p) => p.position)) {
    fromLiga(s, liga);
    return s;
  }
  TEAMS.forEach((name, i) => {
    const slug = name.toLowerCase().replace(/ä/g, "ae").replace(/[^a-z]+/g, "-") + "-m1-2026-27";
    s.teams.push({ slug, name, strength: 0.65 + rand(s) * 0.75 });
    SQUAD.forEach((pos, j) => {
      const id = 1000 + i * 100 + j;
      const first = pick(s, FIRST), last = pick(s, LAST);
      const skill = Math.min(1, 0.25 + rand(s) * 0.6 + s.teams[i].strength * 0.15);
      const regular = j % 3 !== 2 || rand(s) < 0.4;
      const m = regular ? Math.round(6 + skill * 10) : Math.floor(rand(s) * 5);
      const gRate = { TW: 0, ABW: 0.05, MF: 0.15, ST: 0.45 }[pos] * skill;
      s.players.push({
        id, slug: `${first}-${last}-${id}`.toLowerCase(), first, last, pos, team: slug, skill,
        m, g: Math.round(m * gRate * (0.6 + rand(s) * 0.8)), a: Math.round(m * gRate * 0.6 * rand(s) * 1.5),
        form: null, tier: null, hist: [],
      });
    });
  });
  recomputeTiers(s);
  for (let w = 0; w < 14; w++) addGameweek(s, w);
  return s;
}

/** Echte Vereine, Spieler und Spielplan; nur die Ergebnisse werden simuliert */
function fromLiga(s: DState, liga: LigaData) {
  s.real = true;
  const goals = new Map<string, number>();
  for (const p of liga.players) goals.set(p.team, (goals.get(p.team) ?? 0) + p.goals);
  const gs = liga.teams.map((t) => goals.get(t.slug) ?? 0);
  const lo = Math.min(...gs), hi = Math.max(...gs, lo + 1);
  s.teams = liga.teams.map((t) => ({ slug: t.slug, name: t.name, strength: 0.65 + 0.75 * (((goals.get(t.slug) ?? 0) - lo) / (hi - lo)) }));
  const maxM = Math.max(1, ...liga.players.map((p) => p.matches));
  s.players = liga.players.filter((p) => p.position && s.teams.some((t) => t.slug === p.team)).map((p) => ({
    id: p.id, slug: p.slug, first: p.firstName, last: p.lastName, pos: p.position!, team: p.team,
    skill: Math.min(1, 0.2 + 0.45 * Math.min(1, ((p.goals + p.assists) / Math.max(p.matches, 1)) * 1.5) + 0.35 * (p.matches / maxM)),
    m: p.matches, g: p.goals, a: p.assists, form: null, tier: null, hist: [],
  }));
  recomputeTiers(s);
  const known = new Set(s.teams.map((t) => t.slug));
  const byWeek = new Map<number, LigaData["matches"]>();
  for (const m of liga.matches) {
    if (!known.has(m.home) || !known.has(m.away)) continue;
    const k = gwStartOf(m.kickoff);
    byWeek.set(k, [...(byWeek.get(k) ?? []), m]);
  }
  const starts = [...byWeek.keys()].sort((a, b) => a - b);
  for (const start of starts) {
    const gw: Gameweek = { id: s.gws.length + 1, starts_at: iso(start), ends_at: iso(plusWeek(start)), status: "open" };
    s.gws.push(gw);
    for (const m of byWeek.get(start)!) s.matches.push({ id: m.id, gw: gw.id, home: m.home, away: m.away, kickoff: m.kickoff, hg: null, ag: null, cancelled: m.cancelled });
  }
  if (!s.gws.length) for (let w = 0; w < 8; w++) addGameweek(s, w);
  s.now = iso(Date.parse(s.gws[0].starts_at) + 10 * 3600000);
}

function addGameweek(s: DState, w: number) {
  const start = s.gws.length ? Date.parse(s.gws[s.gws.length - 1].ends_at) : START;
  const gw: Gameweek = { id: s.gws.length + 1, starts_at: iso(start), ends_at: iso(plusWeek(start)), status: "open" };
  s.gws.push(gw);
  // Rundenturnier nach Kreismethode
  const n = s.teams.length, slugs = s.teams.map((t) => t.slug);
  const rot = [slugs[0], ...slugs.slice(1).map((_, k) => slugs[1 + ((k + w) % (n - 1))])];
  const cancelChance = w < 2 ? 0.6 : 0.2;
  const cancelIdx = rand(s) < cancelChance ? Math.floor(rand(s) * (n / 2)) : -1;
  for (let k = 0; k < n / 2; k++) {
    const a = rot[k], b = rot[n - 1 - k];
    const [home, away] = (w + k) % 2 ? [a, b] : [b, a];
    const slot = rand(s);
    const offset = slot < 0.15 ? 3 * DAY + 16 * 3600000 : slot < 0.35 ? 4 * DAY + 13 * 3600000 : 4 * DAY + 15 * 3600000;
    s.matches.push({ id: 900000 + gw.id * 10 + k, gw: gw.id, home, away, kickoff: iso(start + offset), hg: null, ag: null, cancelled: k === cancelIdx });
  }
}

// ---------------------------------------------------------------- Ableitungen

const teamName = (s: DState, slug: string) => s.teams.find((t) => t.slug === slug)?.name ?? slug;
const player = (s: DState, id: number) => s.players.find((p) => p.id === id)!;

function lockAt(s: DState, p: DPlayer, gw: number): string | null {
  const ks = s.matches.filter((m) => m.gw === gw && !m.cancelled && (m.home === p.team || m.away === p.team)).map((m) => m.kickoff).sort();
  return ks[0] ?? null;
}
const locked = (s: DState, p: DPlayer, gw: number) => {
  const l = lockAt(s, p, gw);
  return l !== null && l <= s.now;
};

function playerJson(s: DState, p: DPlayer, gw?: number): Player {
  const card = s.cards[p.id];
  const m = gw ? s.matches.filter((x) => x.gw === gw && (x.home === p.team || x.away === p.team))
    .sort((a, b) => Number(a.cancelled) - Number(b.cancelled) || a.kickoff.localeCompare(b.kickoff))[0] : undefined;
  return {
    id: p.id, slug: p.slug, first_name: p.first, last_name: p.last, position: p.pos, team_slug: p.team,
    team_name: teamName(s, p.team), tier: p.tier, form: p.form, season_matches: p.m, season_goals: p.g,
    season_assists: p.a, level: card ? card.level : null, card_id: card ? card.id : null,
    lock_at: gw ? lockAt(s, p, gw) : null,
    next_match: m ? { kickoff: m.kickoff, home: m.home === p.team, opponent: teamName(s, m.home === p.team ? m.away : m.home), cancelled: m.cancelled } : null,
    points: gw ? s.scores[gw]?.[p.id]?.points ?? null : null,
    recent: p.hist.slice(-3).reverse().map((h) => s.scores[h.gw]?.[p.id]?.points ?? 0),
  };
}

function planning(s: DState): Gameweek | null {
  return s.gws.find((g) => g.ends_at > s.now && g.status !== "final") ?? null;
}

function recomputeTiers(s: DState) {
  for (const p of s.players) {
    const recent = p.hist.filter((h) => h.played > 0).slice(-5);
    p.form = recent.length
      ? Math.round((recent.reduce((a, h) => a + h.base / h.played, 0) / recent.length) * 100) / 100
      : p.m > 0 ? Math.round(((p.m * S.appearance + p.g * S.goal[p.pos] + p.a * S.assist) / p.m) * 100) / 100 : null;
  }
  for (const p of s.players) p.tier = null;
  // pro Position, damit es in jedem Mannschaftsteil Legenden gibt
  for (const pos of ["TW", "ABW", "MF", "ST"] as Position[]) {
    const elig = s.players.filter((p) => p.pos === pos && p.m > 0 && p.form !== null).sort((a, b) => b.form! - a.form! || b.m - a.m || a.id - b.id);
    const n = elig.length;
    elig.forEach((p, i) => {
      p.tier = i < Math.ceil(n * 0.05) ? "legende" : i < Math.ceil(n * 0.25) ? "leistungstraeger" : "stammspieler";
    });
  }
}

// ---------------------------------------------------------------- Spieltag simulieren

function simulate(s: DState, gw: Gameweek) {
  const scores: Record<number, DScore & { pos: Position; start: boolean }> = {};
  for (const m of s.matches.filter((x) => x.gw === gw.id && !x.cancelled)) {
    const th = s.teams.find((t) => t.slug === m.home)!, ta = s.teams.find((t) => t.slug === m.away)!;
    m.hg = poisson(s, 1.25 * Math.pow(th.strength / ta.strength, 0.8) + 0.25);
    m.ag = poisson(s, 1.1 * Math.pow(ta.strength / th.strength, 0.8));
    for (const [team, gf, ga] of [[m.home, m.hg, m.ag], [m.away, m.ag, m.hg]] as [string, number, number][]) {
      const squad = s.players.filter((p) => p.team === team);
      const choose = (pos: Position, k: number) =>
        squad.filter((p) => p.pos === pos).map((p) => ({ p, r: p.skill + rand(s) * 0.5 })).sort((a, b) => b.r - a.r).slice(0, k).map((x) => x.p);
      const starters = [...choose("TW", 1), ...choose("ABW", 4), ...choose("MF", 4), ...choose("ST", 2)];
      const bench = squad.filter((p) => !starters.includes(p) && p.pos !== "TW").sort(() => rand(s) - 0.5).slice(0, 3);
      const onPitch = [...starters, ...bench];
      const ev = new Map<number, { g: number; a: number; y: number; yr: number; r: number; pm: number }>();
      onPitch.forEach((p) => ev.set(p.id, { g: 0, a: 0, y: 0, yr: 0, r: 0, pm: 0 }));
      for (let i = 0; i < gf; i++) {
        const scorer = weighted(s, onPitch, (p) => ({ TW: 0.02, ABW: 0.8, MF: 2.5, ST: 5 }[p.pos]) * (0.5 + p.skill));
        ev.get(scorer.id)!.g++;
        if (rand(s) < 0.7) {
          const helper = weighted(s, onPitch.filter((p) => p !== scorer), (p) => ({ TW: 0.1, ABW: 1, MF: 3, ST: 2 }[p.pos]));
          ev.get(helper.id)!.a++;
        }
      }
      for (const p of onPitch) {
        const e = ev.get(p.id)!;
        const r = rand(s);
        if (r < 0.006) e.r = 1; else if (r < 0.013) e.yr = 1; else if (r < 0.1) e.y = 1;
        if (rand(s) < 0.01) e.pm = 1;
        const start = starters.includes(p);
        const res = gf > ga ? S.win : gf === ga ? S.draw : 0;
        const fixed = e.g * S.goal[p.pos] + e.a * S.assist + res + (ga === 0 ? S.clean[p.pos] : 0) + Math.max(ga - 1, 0) * S.conceded[p.pos];
        const base = S.appearance + fixed;
        const points = (start ? S.start : S.sub) + fixed + e.y * S.yellow + e.yr * S.yellowRed + e.r * S.red + e.pm * S.penMiss;
        scores[p.id] = { points, base, played: 1, pos: p.pos, start };
        p.m += 1; p.g += e.g; p.a += e.a;
        p.hist.push({ gw: gw.id, base: Math.max(base, 0), played: 1 });
      }
    }
  }
  // Elf der Woche: beste 1 TW, 4 ABW, 4 MF, 2 ST
  for (const [pos, k] of [["TW", 1], ["ABW", 4], ["MF", 4], ["ST", 2]] as [Position, number][]) {
    Object.entries(scores).filter(([, v]) => v.pos === pos).sort((a, b) => b[1].points - a[1].points).slice(0, k)
      .forEach(([, v]) => { v.points += S.topEleven; });
  }
  s.scores[gw.id] = Object.fromEntries(Object.entries(scores).map(([id, v]) =>
    [id, { points: Math.max(v.points, 0), base: Math.max(v.base, 0), played: v.played }]));
}

function lineupResult(s: DState, gw: Gameweek, level: number, final: boolean): WeekResult {
  const lu = s.lineups[gw.id];
  let total = 0, prot = false, has = false;
  for (const [slot, id] of Object.entries(lu?.slots ?? {}) as [Slot, number][]) {
    has = true;
    const p = player(s, id);
    const pts = s.scores[gw.id]?.[id]?.points ?? 0;
    total += Math.round(pts * (1 + (s.cards[id]?.level ?? 0) * LEVEL + (lu!.captain === slot ? CAPTAIN : 0)) * 10) / 10;
    const ms = s.matches.filter((m) => m.gw === gw.id && (m.home === p.team || m.away === p.team));
    if (ms.some((m) => m.cancelled) && !ms.some((m) => !m.cancelled)) prot = true;
  }
  total = Math.round(total * 10) / 10;
  const threshold = THRESHOLDS[level - 1];
  const reached = has && total >= threshold;
  const after = reached ? (level === 5 ? 1 : level + 1) : prot ? level : 1;
  return { gameweek_id: gw.id, points: total, threshold, level_before: level, level_after: after, reached, protected: prot,
    has_lineup: has, final, starts_at: gw.starts_at, ends_at: gw.ends_at };
}

// ---------------------------------------------------------------- Packs

function drawPlayer(s: DState, pos: string | null, tier: Tier | null, avoidOwned: boolean, exclude: number[]): DPlayer | null {
  const pool = s.players.filter((p) => p.tier && (!pos || (pos === "FELD" ? p.pos !== "TW" : p.pos === pos)) && (!tier || p.tier === tier) && !exclude.includes(p.id));
  if (!pool.length) return null;
  const fresh = avoidOwned ? pool.filter((p) => !s.cards[p.id]) : pool;
  return pick(s, fresh.length ? fresh : pool);
}

function openPackIn(s: DState, pk: DPack): Player[] {
  const out: Player[] = [];
  const ids: number[] = [];
  const lt = ODDS.leistungstraeger, lg = ODDS.legende;
  for (let i = 0; i < pk.size; i++) {
    const pos = pk.positions?.[i] ?? null;
    let tier: Tier;
    if (i === 0 && pk.min_tier === "legende") tier = "legende";
    else if (i === 0 && pk.min_tier === "leistungstraeger") tier = rand(s) < lg / (lg + lt) ? "legende" : "leistungstraeger";
    else { const r = rand(s); tier = r < lg ? "legende" : r < lg + lt ? "leistungstraeger" : "stammspieler"; }
    const p = drawPlayer(s, pos, tier, pk.kind === "starter", ids) ?? drawPlayer(s, pos, null, pk.kind === "starter", ids);
    if (!p) continue;
    ids.push(p.id);
    const isNew = !s.cards[p.id];
    if (isNew) s.cards[p.id] = { id: s.seq++, level: 0 };
    else s.cards[p.id].level = Math.min(s.cards[p.id].level + 1, MAX_LEVEL);
    out.push({ ...playerJson(s, p, planning(s)?.id), new: isNew });
  }
  pk.opened = true;
  pk.contents = out;
  return out;
}

// ---------------------------------------------------------------- Api

export function demoApi(liga?: LigaData | null): Api {
  const KEY = liga ? `${KEY_BASE}-real-${liga.generated}` : KEY_BASE;
  let s: DState = load(KEY) ?? createWorld(liga);
  const persist = () => save(KEY, s);
  const need = () => { if (!s.profile) throw new Error("Profil fehlt"); return s.profile; };
  const gwById = (id: number) => { const g = s.gws.find((x) => x.id === id); if (!g) throw new Error("Spielwoche unbekannt"); return g; };
  const ok = async <T,>(f: () => T): Promise<T> => { const r = f(); persist(); return r; };
  const listeners = new Set<() => void>();

  const api: Api = {
    mode: "demo",
    getSession: async () => (s.profile ? { userId: "me" } : { userId: "me" }),
    onAuthChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    signInWithEmail: async () => undefined,
    signInWithGoogle: async () => undefined,
    async signOut() { api.demo!.reset(); listeners.forEach((l) => l()); },

    ensureProfile: (username) => ok(() => {
      const name = username.trim();
      if (name.length < 3 || name.length > 20) throw new Error("Name muss 3 bis 20 Zeichen haben");
      if (BOTS.some((b) => b.toLowerCase() === name.toLowerCase())) throw new Error("Name ist schon vergeben");
      if (s.profile) return;
      s.profile = { username: name, level: 1, completed: 0, lastDaily: null, created: s.now };
      for (let i = 1; i <= 3; i++) {
        s.packs.push({ id: s.seq++, kind: "starter", size: 5, min_tier: null, positions: ["TW", "ABW", "MF", "ST", "FELD"], label: `Starter-Pack ${i}`, opened: false, contents: null });
      }
      s.rounds.push({ id: s.seq++, name: "Stammtisch", code: "DEMO42", owner: "bot-0",
        members: Object.fromEntries([["me", s.now], ...s.bots.map((b) => [b.id, s.now])]) });
    }),

    async gameState(): Promise<GameState> {
      if (!s.profile) {
        return { now: s.now, profile: null, gameweek: null, thresholds: THRESHOLDS, threshold: 45, lineup: null, packs: [], last_result: null, current_result: null, card_count: 0 };
      }
      const pr = s.profile, g = planning(s);
      const lu = g ? s.lineups[g.id] : undefined;
      const slots = (["TW", "ABW", "MF", "ST", "JOKER"] as Slot[]).map((slot) => ({
        slot, captain: lu?.captain === slot,
        player: lu?.slots[slot] ? playerJson(s, player(s, lu.slots[slot]!), g!.id) : null,
      }));
      const finals = s.results.filter((r) => r.final);
      const current = g && s.phase === "played" ? lineupResult(s, g, pr.level, false) : null;
      return {
        now: s.now,
        profile: { username: pr.username, streak_level: pr.level, streaks_completed: pr.completed, daily_available: !pr.lastDaily || pr.lastDaily < berlinDate(s.now) },
        gameweek: g, thresholds: THRESHOLDS, threshold: THRESHOLDS[pr.level - 1],
        lineup: g ? { captain_slot: lu?.captain ?? null, slots } : null,
        packs: s.packs.filter((p) => !p.opened).map((p) => ({ id: p.id, kind: p.kind, size: p.size, label: p.label, min_tier: p.min_tier })),
        last_result: finals[finals.length - 1] ?? null,
        current_result: current,
        card_count: Object.keys(s.cards).length,
      };
    },

    myCards: async () => {
      const g = planning(s);
      return Object.keys(s.cards).map((id) => playerJson(s, player(s, Number(id)), g?.id))
        .sort((a, b) => (a.position ?? "").localeCompare(b.position ?? "") || a.last_name.localeCompare(b.last_name));
    },

    claimDailyPack: () => ok(() => {
      const pr = need(), today = berlinDate(s.now);
      if (pr.lastDaily && pr.lastDaily >= today) throw new Error("Das Tagespack gibt es morgen wieder");
      pr.lastDaily = today;
      const id = s.seq++;
      const [, mm, dd] = today.split("-");
      s.packs.push({ id, kind: "daily", size: 3, min_tier: null, positions: null, label: `Tagespack ${dd}.${mm}.`, opened: false, contents: null });
      return { pack_id: id };
    }),

    openPack: (id) => ok(() => {
      need();
      const pk = s.packs.find((p) => p.id === id);
      if (!pk) throw new Error("Pack nicht gefunden");
      return pk.opened ? pk.contents! : openPackIn(s, pk);
    }),

    setLineupSlot: (gwId, slot, playerId) => ok(() => {
      need();
      const g = gwById(gwId);
      if (g.status === "final" || s.now >= g.ends_at) throw new Error("Für diese Spielwoche kann nicht mehr aufgestellt werden");
      const lu = (s.lineups[gwId] ??= { captain: null, slots: {} });
      const old = lu.slots[slot];
      if (old && old !== playerId && locked(s, player(s, old), gwId)) throw new Error("Der bisherige Spieler ist seit Anstoß gesperrt");
      if (playerId === null) {
        delete lu.slots[slot];
        if (lu.captain === slot) lu.captain = null;
        return;
      }
      if (!s.cards[playerId]) throw new Error("Diese Karte hast du nicht");
      const p = player(s, playerId);
      if (!fits(slot, p.pos)) throw new Error("Der Spieler passt nicht auf diesen Platz");
      if (locked(s, p, gwId)) throw new Error("Sein Spiel hat schon begonnen");
      if (Object.entries(lu.slots).some(([k, v]) => v === playerId && k !== slot)) throw new Error("Der Spieler steht schon in deiner Aufstellung");
      lu.slots[slot] = playerId;
    }),

    setCaptain: (gwId, slot) => ok(() => {
      need();
      const lu = s.lineups[gwId];
      if (!lu) throw new Error("Erst aufstellen, dann Kapitän wählen");
      const g = gwById(gwId);
      if (g.status === "final" || s.now >= g.ends_at) throw new Error("Die Spielwoche ist vorbei");
      const id = lu.slots[slot];
      if (!id) throw new Error("Auf diesem Platz steht niemand");
      if (lu.captain && lu.captain !== slot && lu.slots[lu.captain] && locked(s, player(s, lu.slots[lu.captain]!), gwId)) throw new Error("Dein Kapitän spielt schon");
      if (locked(s, player(s, id), gwId)) throw new Error("Sein Spiel hat schon begonnen");
      lu.captain = slot;
    }),

    gameweekMatches: async (gwId): Promise<Match[]> => s.matches.filter((m) => m.gw === gwId)
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff) || teamName(s, a.home).localeCompare(teamName(s, b.home)))
      .map((m) => ({ id: m.id, kickoff: m.kickoff, home: teamName(s, m.home), away: teamName(s, m.away), home_slug: m.home, away_slug: m.away, home_goals: m.hg, away_goals: m.ag, cancelled: m.cancelled, league: s.real ? "Kreisliga" : "Kreisliga Demo" })),

    myResults: async () => [...s.results].reverse(),

    createRound: (name) => ok(() => {
      need();
      const n = name.trim();
      if (n.length < 3 || n.length > 40) throw new Error("Name der Runde: 3 bis 40 Zeichen");
      let code = "";
      do { code = Array.from({ length: 6 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[Math.floor(rand(s) * 31)]).join(""); }
      while (s.rounds.some((r) => r.code === code));
      const r: DRound = { id: s.seq++, name: n, code, owner: "me", members: { me: s.now } };
      s.rounds.push(r);
      return { id: r.id, invite_code: code };
    }),
    joinRound: (code) => ok(() => {
      need();
      const r = s.rounds.find((x) => x.code === code.trim().toUpperCase());
      if (!r) throw new Error("Keine Runde mit diesem Code");
      r.members.me ??= s.now;
      return { id: r.id, name: r.name };
    }),
    leaveRound: (id) => ok(() => {
      const r = s.rounds.find((x) => x.id === id);
      if (!r) return;
      delete r.members.me;
      const left = Object.keys(r.members);
      if (!left.length) s.rounds = s.rounds.filter((x) => x !== r);
      else if (r.owner === "me") r.owner = left[0];
    }),
    removeMember: (id, userId) => ok(() => {
      const r = s.rounds.find((x) => x.id === id);
      if (!r || r.owner !== "me") throw new Error("Nur wer die Runde gegründet hat, kann Mitglieder entfernen");
      if (userId === "me") throw new Error("Zum Verlassen bitte „Runde verlassen“ nutzen");
      delete r.members[userId];
    }),
    myRounds: async (): Promise<RoundInfo[]> => s.rounds.filter((r) => r.members.me)
      .map((r) => ({ id: r.id, name: r.name, invite_code: r.code, is_owner: r.owner === "me", members: Object.keys(r.members).length })),

    async roundTable(id): Promise<RoundTable> {
      const r = s.rounds.find((x) => x.id === id && x.members.me);
      if (!r) throw new Error("Du bist nicht in dieser Runde");
      const last = [...s.gws].reverse().find((g) => g.status === "final") ?? null;
      const rows = Object.entries(r.members).map(([uid, joined]) => {
        const finals = s.gws.filter((g) => g.status === "final" && g.ends_at > joined);
        if (uid === "me") {
          const pr = need();
          const res = (gid: number) => s.results.find((x) => x.gameweek_id === gid && x.final);
          return { user_id: "me", username: pr.username, is_me: true, streak_level: pr.level, streaks_completed: pr.completed,
            points: Math.round(finals.reduce((a, g) => a + (res(g.id)?.points ?? 0), 0) * 10) / 10,
            last_points: last ? res(last.id)?.points ?? null : null, last_reached: last ? res(last.id)?.reached ?? null : null };
        }
        const b = s.bots.find((x) => x.id === uid)!;
        return { user_id: uid, username: b.name, is_me: false, streak_level: b.level, streaks_completed: b.completed,
          points: Math.round(finals.reduce((a, g) => a + (b.results[g.id]?.points ?? 0), 0) * 10) / 10,
          last_points: last ? b.results[last.id]?.points ?? null : null, last_reached: last ? b.results[last.id]?.reached ?? null : null };
      }).sort((a, b) => b.points - a.points || a.username.localeCompare(b.username));
      return { round: { id: r.id, name: r.name, invite_code: r.code, is_owner: r.owner === "me" }, last_gameweek: last, rows };
    },

    async roundLineups(id, gwId): Promise<RoundLineup[]> {
      const r = s.rounds.find((x) => x.id === id && x.members.me);
      if (!r) throw new Error("Du bist nicht in dieser Runde");
      if (gwById(gwId).status !== "final") throw new Error("Aufstellungen sind sichtbar, sobald die Spielwoche endgültig gewertet ist");
      return Object.keys(r.members).map((uid) => {
        if (uid === "me") {
          const lu = s.lineups[gwId];
          return { username: need().username, points: s.results.find((x) => x.gameweek_id === gwId)?.points ?? null, captain_slot: lu?.captain ?? null,
            slots: (Object.entries(lu?.slots ?? {}) as [Slot, number][]).map(([slot, pid]) => ({ slot, player: playerJson(s, player(s, pid), gwId) })) };
        }
        const b = s.bots.find((x) => x.id === uid)!;
        const res = b.results[gwId];
        return { username: b.name, points: res?.points ?? null, captain_slot: res?.captain ?? null,
          slots: (Object.entries(res?.lineup ?? {}) as [Slot, number][]).map(([slot, pid]) => ({ slot, player: playerJson(s, player(s, pid), gwId) })) };
      });
    },

    demo: {
      phase: () => s.phase,
      kickoff: () => ok(() => {
        const g = planning(s);
        if (!g || s.phase !== "before") return "Gerade gibt es nichts anzupfeifen.";
        // Die anderen Manager stellen vor dem Anpfiff auf: nach Form, mit etwas Bauchgefuehl
        const playing = new Set(s.matches.filter((m) => m.gw === g.id && !m.cancelled).flatMap((m) => [m.home, m.away]));
        for (const b of s.bots) {
          const lineup: Partial<Record<Slot, number>> = {};
          for (const slot of ["TW", "ABW", "MF", "ST", "JOKER"] as Slot[]) {
            const pool = s.players.filter((p) => p.tier && fits(slot, p.pos) && playing.has(p.team) && !Object.values(lineup).includes(p.id))
              .map((p) => ({ p, r: (p.form ?? 0) * b.skill + rand(s) * 8 })).sort((x, y) => y.r - x.r).slice(0, 6);
            lineup[slot] = pick(s, pool).p.id;
          }
          b.pending = { lineup, captain: pick(s, ["ST", "MF", "JOKER"] as Slot[]) };
        }
        simulate(s, g);
        const last = s.matches.filter((m) => m.gw === g.id).map((m) => m.kickoff).sort().pop()!;
        s.now = iso(Date.parse(last) + 2.5 * 3600000);
        g.status = "provisional";
        s.phase = "played";
        const goals = s.matches.filter((m) => m.gw === g.id && !m.cancelled).reduce((a, m) => a + (m.hg ?? 0) + (m.ag ?? 0), 0);
        return `Spieltag gespielt: ${goals} Tore. Deine Punkte sind vorläufig.`;
      }),
      finishWeek: () => ok(() => {
        const g = planning(s), pr = need();
        if (!g || s.phase !== "played") return "Erst den Spieltag anpfeifen.";
        const res = lineupResult(s, g, pr.level, true);
        if (res.reached) {
          const rw = REWARDS[pr.level - 1];
          s.packs.push({ id: s.seq++, kind: "reward", size: rw.cards, min_tier: rw.min_tier ?? null, positions: null, label: `Belohnung Stufe ${pr.level}`, opened: false, contents: null });
          if (pr.level === 5) pr.completed++;
        }
        pr.level = res.level_after;
        s.results.push(res);
        for (const b of s.bots) {
          const { lineup, captain } = b.pending ?? { lineup: {}, captain: "ST" as Slot };
          const pts = Math.round((Object.entries(lineup) as [Slot, number][])
            .reduce((a, [slot, id]) => a + (s.scores[g.id]?.[id]?.points ?? 0) * (slot === captain ? 1 + CAPTAIN : 1), 0) * 10) / 10;
          const reached = pts >= THRESHOLDS[b.level - 1];
          b.results[g.id] = { points: pts, reached, lineup, captain };
          delete b.pending;
          if (reached && b.level === 5) b.completed++;
          b.level = reached ? (b.level === 5 ? 1 : b.level + 1) : 1;
        }
        g.status = "final";
        recomputeTiers(s);
        while (s.gws.filter((x) => x.status !== "final").length < 4) addGameweek(s, s.gws.length);
        s.now = iso(Date.parse(g.ends_at) + 7 * 3600000);
        s.phase = "before";
        return res.reached
          ? `Ziel geschafft: ${fmt(res.points)} von ${res.threshold} Punkten. ${res.level_after === 1 ? "Streak komplett!" : `Weiter mit Stufe ${res.level_after}.`} Belohnungspack liegt bereit.`
          : res.protected ? `${fmt(res.points)} von ${res.threshold} Punkten. Wegen der Absage bleibst du auf Stufe ${res.level_after}.`
          : `${fmt(res.points)} von ${res.threshold} Punkten. Zurück auf Stufe 1.`;
      }),
      reset() { try { localStorage.removeItem(KEY); } catch { /* egal */ } s = createWorld(liga); },
      label: () => (s.real ? "Demo mit echten Kadern, Ergebnisse simuliert" : "Demo-Liga mit erfundenen Vereinen"),
    },
  };
  return api;
}

const fmt = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
