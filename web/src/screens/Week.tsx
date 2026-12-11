import { useEffect, useState } from "react";
import { useGame } from "../lib/api";
import type { Match } from "../lib/types";
import { dayTime, pts, weekRange } from "../lib/format";
import { Scoreboard } from "../components/Scoreboard";
import { Pitch } from "../components/Pitch";

export function Week() {
  const { api, state, run, go } = useGame();
  const [matches, setMatches] = useState<Match[] | null>(null);
  const g = state.gameweek;

  useEffect(() => {
    if (!g) { setMatches([]); return; }
    run(() => api.gameweekMatches(g.id)).then((m) => m && setMatches(m));
  }, [api, run, g?.id, g?.status, state.now]); // eslint-disable-line react-hooks/exhaustive-deps

  const first = matches?.filter((m) => !m.cancelled).map((m) => m.kickoff).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  const last = state.last_result;
  const filled = state.lineup?.slots.filter((s) => s.player).length ?? 0;

  return (
    <div className="screen week">
      <div className="page-head">
        <h1>Spielwoche</h1>
        {g && <span className="quiet">{weekRange(g.starts_at, g.ends_at)}</span>}
      </div>
      <Scoreboard state={state} firstKickoff={first} />

      {state.card_count === 0 && (
        <div className="callout">
          <p>Noch keine Karten. Öffne zuerst deine drei Starter-Packs, dann stellst du hier deine fünf Spieler auf.</p>
          <button type="button" className="btn primary" onClick={() => go("packs")}>Packs öffnen</button>
        </div>
      )}

      {g && state.lineup && (
        <section className="section">
          <div className="section-head">
            <h2>Aufstellung</h2>
            <span className="quiet">{filled} von 5 besetzt{state.lineup.captain_slot ? "" : filled ? ", kein Kapitän" : ""}</span>
          </div>
          <Pitch />
          <p className="hint">Tippe auf eine Position. Jeder Spieler bleibt tauschbar, bis sein Spiel anfängt.</p>
        </section>
      )}

      {last && (
        <section className="panel last">
          <h2>Letzte Spielwoche</h2>
          <p>
            {last.starts_at && last.ends_at ? `${weekRange(last.starts_at, last.ends_at)}: ` : ""}
            <strong>{pts(last.points)}</strong> von {last.threshold} Punkten.{" "}
            {last.reached ? `Ziel erreicht, Stufe ${last.level_before} geschafft.`
              : !last.has_lineup ? "Keine Aufstellung abgegeben."
              : last.protected ? "Ziel verfehlt, wegen einer Absage aber geschützt."
              : "Ziel verfehlt, zurück auf Stufe 1."}
          </p>
        </section>
      )}

      {g && (
        <section className="section">
          <h2>Spiele dieser Woche</h2>
          {matches === null ? <p className="quiet">Spielplan wird geladen …</p>
            : matches.length === 0 ? <p className="quiet">Keine Spiele angesetzt.</p> : (
            <ul className="panel list fixtures">
              {matches.map((m) => (
                <li key={m.id} className={m.cancelled ? "cancelled" : ""}>
                  <span className="fx-time">{dayTime(m.kickoff)}</span>
                  <span className="fx-teams"><span>{m.home}</span><span>{m.away}</span></span>
                  {m.cancelled ? <span className="fx-res off">abgesagt</span>
                    : <span className="fx-res"><span>{m.home_goals ?? ""}</span><span>{m.away_goals ?? ""}</span></span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
