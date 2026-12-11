// Datenformen, wie sie die Datenbankfunktionen (supabase/migrations/*_functions.sql) liefern.
// Der Demo-Modus liefert exakt dieselben Formen.

export type Position = "TW" | "ABW" | "MF" | "ST";
export type Slot = "TW" | "ABW" | "MF" | "ST" | "JOKER";
export type Tier = "stammspieler" | "leistungstraeger" | "legende";

export interface NextMatch {
  kickoff: string;
  home: boolean;
  opponent: string;
  cancelled: boolean;
}

export interface Player {
  id: number;
  slug: string;
  first_name: string;
  last_name: string;
  position: Position | null;
  team_slug: string;
  team_name: string;
  tier: Tier | null;
  form: number | null;
  season_matches: number;
  season_goals: number;
  season_assists: number;
  level: number | null;
  card_id: number | null;
  lock_at: string | null;
  next_match: NextMatch | null;
  points: number | null;
  recent?: number[];
  new?: boolean;
}

export interface Gameweek {
  id: number;
  starts_at: string;
  ends_at: string;
  status: "open" | "provisional" | "final";
}

export interface LineupSlot {
  slot: Slot;
  player: Player | null;
  captain: boolean;
}

export interface WeekResult {
  gameweek_id: number;
  points: number;
  threshold: number;
  level_before: number;
  level_after: number;
  reached: boolean;
  protected: boolean;
  has_lineup: boolean;
  final: boolean;
  starts_at?: string;
  ends_at?: string;
}

export interface PackInfo {
  id: number;
  kind: "starter" | "daily" | "reward";
  size: number;
  label: string;
  min_tier: Tier | null;
}

export interface Profile {
  username: string;
  streak_level: number;
  streaks_completed: number;
  daily_available: boolean;
}

export interface GameState {
  now: string;
  profile: Profile | null;
  gameweek: Gameweek | null;
  thresholds: number[];
  threshold: number;
  lineup: { captain_slot: Slot | null; slots: LineupSlot[] } | null;
  packs: PackInfo[];
  last_result: WeekResult | null;
  current_result: WeekResult | null;
  card_count: number;
}

export interface Match {
  id: number;
  kickoff: string;
  home: string;
  away: string;
  home_slug: string;
  away_slug: string;
  home_goals: number | null;
  away_goals: number | null;
  cancelled: boolean;
  league: string;
}

export interface RoundInfo {
  id: number;
  name: string;
  invite_code: string;
  is_owner: boolean;
  members: number;
}

export interface RoundRow {
  user_id: string;
  username: string;
  is_me: boolean;
  streak_level: number;
  streaks_completed: number;
  points: number;
  last_points: number | null;
  last_reached: boolean | null;
}

export interface RoundTable {
  round: { id: number; name: string; invite_code: string; is_owner: boolean };
  last_gameweek: Gameweek | null;
  rows: RoundRow[];
}

export interface RoundLineup {
  username: string;
  points: number | null;
  captain_slot: Slot | null;
  slots: { slot: Slot; player: Player }[];
}

export interface DemoControls {
  phase: () => "before" | "played";
  kickoff: () => Promise<string>;
  finishWeek: () => Promise<string>;
  reset: () => void;
  label: () => string;
}

export interface Api {
  mode: "demo" | "supabase";
  getSession(): Promise<{ userId: string; email?: string } | null>;
  onAuthChange(cb: () => void): () => void;
  signInWithEmail(email: string): Promise<void>;
  signInWithGoogle(): Promise<void>;
  signOut(): Promise<void>;
  ensureProfile(username: string): Promise<void>;
  gameState(): Promise<GameState>;
  myCards(): Promise<Player[]>;
  claimDailyPack(): Promise<{ pack_id: number }>;
  openPack(packId: number): Promise<Player[]>;
  setLineupSlot(gw: number, slot: Slot, playerId: number | null): Promise<void>;
  setCaptain(gw: number, slot: Slot): Promise<void>;
  gameweekMatches(gw: number): Promise<Match[]>;
  myResults(): Promise<WeekResult[]>;
  createRound(name: string): Promise<{ id: number; invite_code: string }>;
  joinRound(code: string): Promise<{ id: number; name: string }>;
  leaveRound(id: number): Promise<void>;
  removeMember(id: number, userId: string): Promise<void>;
  myRounds(): Promise<RoundInfo[]>;
  roundTable(id: number): Promise<RoundTable>;
  roundLineups(id: number, gw: number): Promise<RoundLineup[]>;
  demo?: DemoControls;
}

export const SLOT_LABEL: Record<Slot, string> = {
  TW: "Torwart",
  ABW: "Abwehr",
  MF: "Mittelfeld",
  ST: "Sturm",
  JOKER: "Joker",
};

export const TIER_LABEL: Record<Tier, string> = {
  stammspieler: "Stammspieler",
  leistungstraeger: "Leistungsträger",
  legende: "Legende",
};

export function fits(slot: Slot, pos: Position | null): boolean {
  if (!pos) return false;
  return slot === pos || (slot === "JOKER" && pos !== "TW");
}
