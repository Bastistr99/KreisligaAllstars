import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Game, GameCtx, useGame } from "./lib/api";
import type { Api, GameState } from "./lib/types";
import { kickoff } from "./lib/format";
import { Week } from "./screens/Week";
import { Packs } from "./screens/Packs";
import { Collection } from "./screens/Collection";
import { Rounds, RoundDetail } from "./screens/Rounds";
import { Login, Onboarding, Brand } from "./screens/Start";
import { ConfirmButton } from "./components/ConfirmButton";

// Einfache Hash-Namen (#woche, #packs, #runde-12, #join-ABC123): funktionieren auf GitHub Pages und eingebettet
const readRoute = () => window.location.hash.replace(/^#\/?/, "") || "woche";

export function App({ api }: { api: Api }) {
  const [session, setSession] = useState<"loading" | "none" | "ok">("loading");
  const [state, setState] = useState<GameState | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const timer = useRef<number>();
  const pendingJoin = useRef<string | null>(null);

  const notify = useCallback((msg: string, kind: "info" | "error" = "info") => {
    setToast({ msg, kind });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), kind === "error" ? 6000 : 3500);
  }, []);

  const reload = useCallback(async () => {
    try { setState(await api.gameState()); } catch (e) { notify((e as Error).message, "error"); }
  }, [api, notify]);

  const run = useCallback(async <T,>(f: () => Promise<T>) => {
    try { return await f(); } catch (e) { notify((e as Error).message, "error"); return undefined; }
  }, [notify]);

  const act = useCallback(async (f: () => Promise<unknown>, success?: string) => {
    try { await f(); if (success) notify(success); return true; } catch (e) { notify((e as Error).message, "error"); return false; }
  }, [notify]);

  const go = useCallback((r: string) => { window.location.hash = `#${r}`; }, []);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      const s = await api.getSession().catch(() => null);
      if (!alive) return;
      setSession(s ? "ok" : "none");
      if (s) await reload();
    };
    check();
    const off = api.onAuthChange(check);
    return () => { alive = false; off(); };
  }, [api, reload]);

  // Einladungslink #join-CODE: nach Anmeldung und Profil automatisch beitreten
  useEffect(() => {
    const m = route.match(/^join[-/]([A-Za-z0-9]{6})$/);
    if (m) pendingJoin.current = m[1].toUpperCase();
    if (pendingJoin.current && state?.profile) {
      const code = pendingJoin.current;
      pendingJoin.current = null;
      api.joinRound(code).then((r) => { notify(`Willkommen in „${r.name}“`); go(`runde-${r.id}`); })
        .catch((e) => { notify((e as Error).message, "error"); go("runden"); });
    }
  }, [route, state?.profile, api, go, notify]);

  const ctx = useMemo<GameCtx | null>(() => state ? { api, state, reload, notify, run, act, go } : null,
    [api, state, reload, notify, run, act, go]);

  if (session === "loading" || (session === "ok" && !state)) {
    return <div className="start"><Brand /><p className="quiet">Lädt …</p></div>;
  }
  if (session === "none") return <><Login api={api} />{toast && <Toast t={toast} />}</>;
  if (!state!.profile) return <Onboarding api={api} onDone={reload} />;

  const roundId = route.match(/^runde-(\d+)$/)?.[1];
  const screen =
    route === "packs" ? <Packs />
    : route === "sammlung" ? <Collection />
    : roundId ? <RoundDetail id={Number(roundId)} />
    : route === "runden" ? <Rounds />
    : <Week />;
  const tab = roundId ? "runden" : ["packs", "sammlung", "runden"].includes(route) ? route : "woche";

  return (
    <Game.Provider value={ctx}>
      <div className="app">
        <header className="top">
          <a href="#woche" className="brand-mark" aria-label="Kreisliga Allstars, zur Spielwoche"><span className="logo" aria-hidden="true">KA</span>Kreisliga Allstars</a>
          <div className="top-right">
            <span className="who">{state!.profile.username}</span>
            <ConfirmButton className="link-btn" confirmLabel={api.mode === "demo" ? "Wirklich alles löschen?" : "Wirklich abmelden?"}
              onConfirm={async () => {
                await api.signOut(); setState(null); setSession("loading");
                const s = await api.getSession(); setSession(s ? "ok" : "none"); if (s) await reload();
              }}>{api.mode === "demo" ? "Demo neu starten" : "Abmelden"}</ConfirmButton>
          </div>
        </header>
        {api.demo && <DemoBar />}
        <main id="main">{screen}</main>
        <nav className="tabs" aria-label="Bereiche">
          <a href="#woche" className={tab === "woche" ? "on" : ""} aria-current={tab === "woche" ? "page" : undefined}><TabIcon k="woche" />Spielwoche</a>
          <a href="#packs" className={tab === "packs" ? "on" : ""} aria-current={tab === "packs" ? "page" : undefined}>
            <TabIcon k="packs" />Packs{(state!.packs.length > 0 || state!.profile.daily_available) && <span className="dot" aria-label="neue Packs" />}
          </a>
          <a href="#sammlung" className={tab === "sammlung" ? "on" : ""} aria-current={tab === "sammlung" ? "page" : undefined}><TabIcon k="sammlung" />Sammlung</a>
          <a href="#runden" className={tab === "runden" ? "on" : ""} aria-current={tab === "runden" ? "page" : undefined}><TabIcon k="runden" />Runden</a>
        </nav>
        {toast && <Toast t={toast} />}
      </div>
    </Game.Provider>
  );
}

function DemoBar() {
  const { api, state, reload, notify } = useGame();
  const phase = api.demo!.phase();
  const [busy, setBusy] = useState(false);
  async function step() {
    setBusy(true);
    const msg = phase === "before" ? await api.demo!.kickoff() : await api.demo!.finishWeek();
    await reload();
    notify(msg);
    setBusy(false);
  }
  return (
    <div className="demobar" role="region" aria-label="Demo-Steuerung">
      <span>{api.demo!.label()}, Spielzeit <strong>{kickoff(state.now)}</strong></span>
      <button type="button" className="btn small" disabled={busy || !state.gameweek} onClick={step}>
        {phase === "before" ? "Spieltag simulieren" : "Woche abschließen"}
      </button>
    </div>
  );
}

function Toast({ t }: { t: { msg: string; kind: "info" | "error" } }) {
  return <div className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>{t.msg}</div>;
}

function TabIcon({ k }: { k: string }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (k === "woche") return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M12 4v16M3 12h18" /><circle cx="12" cy="12" r="3" /></svg>;
  if (k === "packs") return <svg {...common}><path d="M6 3l2 2 2-2 2 2 2-2 2 2 2-2v18H6z" /><path d="M9 11h6M9 15h6" /></svg>;
  if (k === "sammlung") return <svg {...common}><rect x="3" y="6" width="11" height="15" rx="1.5" /><path d="M8 3h11.5A1.5 1.5 0 0 1 21 4.5V18" /></svg>;
  return <svg {...common}><path d="M4 20h4v-6H4zM10 20h4V8h-4zM16 20h4v-9h-4z" /></svg>;
}
