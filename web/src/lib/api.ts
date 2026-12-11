import { createContext, useContext } from "react";
import type { Api, GameState } from "./types";
import { supabaseApi } from "./supabaseApi";
import { demoApi, LigaData } from "./demo/engine";

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY_ = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** Mit VITE_SUPABASE_URL und VITE_SUPABASE_ANON_KEY echte Daten aus der Datenbank, sonst Demo-Modus.
 *  Liegt im Demo-Modus eine liga.json neben der App (aus importer/run.py export-demo), spielt die Demo mit echten Kadern. */
export async function createApi(): Promise<Api> {
  if (URL_ && KEY_) return supabaseApi(URL_, KEY_);
  let liga: LigaData | null = null;
  try {
    const r = await fetch("./liga.json", { cache: "no-store" });
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) liga = (await r.json()) as LigaData;
  } catch { /* keine Datei: erfundene Liga */ }
  return demoApi(liga);
}

export interface GameCtx {
  api: Api;
  state: GameState;
  reload: () => Promise<void>;
  notify: (msg: string, kind?: "info" | "error") => void;
  /** Laden: Ergebnis oder undefined bei Fehler (Fehler erscheint als Hinweis) */
  run: <T>(f: () => Promise<T>) => Promise<T | undefined>;
  /** Aendern: true bei Erfolg, optional mit Erfolgsmeldung */
  act: (f: () => Promise<unknown>, success?: string) => Promise<boolean>;
  go: (route: string) => void;
}

export const Game = createContext<GameCtx | null>(null);

export function useGame(): GameCtx {
  const g = useContext(Game);
  if (!g) throw new Error("useGame ausserhalb von <Game.Provider>");
  return g;
}
