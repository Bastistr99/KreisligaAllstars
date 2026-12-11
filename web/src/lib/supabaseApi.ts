import { createClient, SupabaseClient } from "@supabase/supabase-js";
import type { Api, GameState, Match, Player, RoundInfo, RoundLineup, RoundTable, Slot, WeekResult } from "./types";

// Echte Verbindung: alle Spielregeln laufen in der Datenbank, hier nur Aufrufe.
export function supabaseApi(url: string, anonKey: string): Api {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.rpc(fn, args ?? {});
    if (error) throw new Error(cleanMessage(error.message));
    return data as T;
  }

  const redirectTo = () => window.location.href.split("#")[0];

  return {
    mode: "supabase",
    async getSession() {
      const { data } = await sb.auth.getSession();
      const u = data.session?.user;
      return u ? { userId: u.id, email: u.email ?? undefined } : null;
    },
    onAuthChange(cb) {
      const { data } = sb.auth.onAuthStateChange(() => cb());
      return () => data.subscription.unsubscribe();
    },
    async signInWithEmail(email) {
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo() } });
      if (error) throw new Error(error.message);
    },
    async signInWithGoogle() {
      const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectTo() } });
      if (error) throw new Error(error.message);
    },
    async signOut() {
      await sb.auth.signOut();
    },
    ensureProfile: async (username) => void (await rpc("ensure_profile", { p_username: username })),
    gameState: () => rpc<GameState>("game_state"),
    myCards: () => rpc<Player[]>("my_cards"),
    claimDailyPack: () => rpc<{ pack_id: number }>("claim_daily_pack"),
    openPack: (id) => rpc<Player[]>("open_pack", { p_pack_id: id }),
    setLineupSlot: async (gw: number, slot: Slot, playerId: number | null) =>
      void (await rpc("set_lineup_slot", { p_gw: gw, p_slot: slot, p_player: playerId })),
    setCaptain: async (gw: number, slot: Slot) => void (await rpc("set_captain", { p_gw: gw, p_slot: slot })),
    gameweekMatches: (gw) => rpc<Match[]>("gameweek_matches", { p_gw: gw }),
    myResults: () => rpc<WeekResult[]>("my_results"),
    createRound: (name) => rpc("create_round", { p_name: name }),
    joinRound: (code) => rpc("join_round", { p_code: code }),
    leaveRound: async (id) => void (await rpc("leave_round", { p_round: id })),
    removeMember: async (id, userId) => void (await rpc("remove_member", { p_round: id, p_user: userId })),
    myRounds: () => rpc<RoundInfo[]>("my_rounds"),
    roundTable: (id) => rpc<RoundTable>("round_table", { p_round: id }),
    roundLineups: (id, gw) => rpc<RoundLineup[]>("round_lineups", { p_round: id, p_gw: gw }),
  };
}

// Datenbankfehler kommen mit Technik-Praefix, die Spielregeln mit deutschem Text
function cleanMessage(msg: string): string {
  return msg.replace(/^.*?ERROR:\s*/i, "").replace(/\s*\(SQLSTATE.*$/, "");
}
