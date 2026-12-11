import type { GameState } from "../lib/types";
import { kickoff, pts, reached, weekRange } from "../lib/format";

/** Die Anzeigetafel: Stufe 1 bis 5, Punkte gegen Ziel, ein Satz zum Stand. */
export function Scoreboard({ state, firstKickoff }: { state: GameState; firstKickoff: string | null }) {
  const pr = state.profile!;
  const g = state.gameweek;
  const cur = state.current_result;
  const points = cur ? cur.points : null;
  const target = state.threshold;
  const progress = points !== null ? Math.min(points / target, 1) : 0;

  let line: string;
  if (!g) line = "Gerade ist Pause. Sobald Spiele angesetzt sind, geht es weiter.";
  else if (cur && cur.reached) line = `Ziel erreicht, ${g.status === "final" ? "endgültig" : "vorläufig"}. Endgültig gewertet wird Mittwochfrüh.`;
  else if (cur && cur.protected) line = "Ein Spiel deiner Aufstellung fiel aus. Deine Stufe ist diese Woche geschützt.";
  else if (cur) line = `Noch ${pts(target - cur.points)} Punkte bis zum Ziel. Der Stand ist vorläufig.`;
  else if (firstKickoff && !reached(firstKickoff, state.now)) line = `Erster Anstoß ${kickoff(firstKickoff)}. Bis dahin ist alles offen.`;
  else line = "Die Spiele laufen. Punkte gibt es nach dem Spieltag.";

  return (
    <section className="board" aria-label="Anzeigetafel">
      <div className="board-top">
        <span className="board-title">Spielwoche{g ? ` ${weekRange(g.starts_at, g.ends_at)}` : ""}</span>
        {pr.streaks_completed > 0 && <span className="board-streaks">{pr.streaks_completed} × Streak geschafft</span>}
      </div>
      <div className="board-main">
        <div className="board-levels" role="img" aria-label={`Stufe ${pr.streak_level} von 5`}>
          {state.thresholds.map((t, i) => (
            <div key={i} className={`board-level ${i + 1 < pr.streak_level ? "done" : i + 1 === pr.streak_level ? "now" : ""}`}>
              <span className="board-level-no">{i + 1}</span>
              <span className="board-level-target">{t}</span>
            </div>
          ))}
        </div>
        <div className="board-score">
          <span className={`board-digits ${points === null ? "unlit" : ""}`} aria-label={points === null ? "noch keine Punkte" : `${pts(points)} Punkte`}>
            {points === null ? "0" : pts(points)}
          </span>
          <span className="board-sep">/</span>
          <span className="board-target" aria-label={`Ziel ${target}`}>{target}</span>
        </div>
      </div>
      <div className="board-bar" aria-hidden="true"><span style={{ width: `${progress * 100}%` }} /></div>
      <p className="board-line">{line}</p>
    </section>
  );
}
