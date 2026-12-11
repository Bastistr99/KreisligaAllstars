const TZ = "Europe/Berlin";

function parts(iso: string, opts: Intl.DateTimeFormatOptions) {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("de-DE", { timeZone: TZ, ...opts }).formatToParts(new Date(iso))) out[p.type] = p.value;
  return out;
}

/** "So 07.03., 15:00" */
export function kickoff(iso: string): string {
  const p = parts(iso, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `${p.weekday.replace(".", "")} ${p.day}.${p.month}., ${p.hour}:${p.minute}`;
}

/** "So 15:00" */
export function dayTime(iso: string): string {
  const p = parts(iso, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return `${p.weekday.replace(".", "")} ${p.hour}:${p.minute}`;
}

/** "07.03." */
export function day(iso: string): string {
  const p = parts(iso, { day: "2-digit", month: "2-digit" });
  return `${p.day}.${p.month}.`;
}

/** Spielwoche "03.03. bis 09.03." (Ende ist der folgende Mittwoch 0 Uhr) */
export function weekRange(starts: string, ends: string): string {
  return `${day(starts)} bis ${day(new Date(Date.parse(ends) - 3600000).toISOString())}`;
}

export function pts(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  return Number(n).toLocaleString("de-DE", { maximumFractionDigits: 1 });
}

export function form(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  return Number(n).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Zeitpunkte sicher vergleichen (Datenbank und Demo liefern unterschiedliche Zeitzonen-Schreibweisen) */
export function reached(ts: string | null | undefined, now: string): boolean {
  return !!ts && Date.parse(ts) <= Date.parse(now);
}
