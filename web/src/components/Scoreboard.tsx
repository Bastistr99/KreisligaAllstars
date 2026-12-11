import type { GameState } from "../lib/types";
import { kickoff, pts, reached } from "../lib/format";

/** Streak-Stand: Stufenleiste, Punkte gegen Ziel, ein Satz zur Lage. */
export function Scoreboard({ state, firstKickoff }: { state: GameState; firstKickoff: string | null }) {
  const pr = state.profile!;
  const g = state.gameweek;
  const cur = state.current_result;
  const points = cur ? cur.points : null;
  const target = state.threshold;
  const progress = points !== null ? Math.min(points / target, 1) : 0;

  let line: string;
  if (!g) line = "Gerade ist Pause. Sobald Spiele angesetzt sind, geht es weiter.";
  else if (cur && cur.reached) line = g.status === "final" ? "Ziel erreicht." : "Ziel erreicht, endgültig gewertet wird am Mittwochmorgen.";
  else if (cur && cur.protected) line = "Ein Spiel deiner Aufstellung ist ausgefallen. Deine Stufe ist diese Woche geschützt.";
  else if (cur) line = `Es fehlen ${pts(target - cur.points)} Punkte. Der Stand ist vorläufig.`;
  else if (firstKickoff && !reached(firstKickoff, state.now)) line = `Erster Anstoß ${kickoff(firstKickoff)}. Bis dahin ist alles offen.`;
  else line = "Die Spiele laufen. Punkte gibt es nach dem Spieltag.";

  return (
    <section className="panel streak" aria-label="Deine Streak">
      <div className="streak-top">
        <span className="streak-level">
          Stufe {pr.streak_level} von 5
          {pr.streaks_completed > 0 && <span className="quiet">{pr.streaks_completed} × Streak geschafft</span>}
        </span>
        <Status state={state} firstKickoff={firstKickoff} />
      </div>
      <div className="steps" role="img" aria-label={`Stufe ${pr.streak_level} von 5, Ziele ${state.thresholds.join(", ")} Punkte`}>
        {state.thresholds.map((t, i) => (
          <div key={i} className={`step ${i + 1 < pr.streak_level ? "done" : i + 1 === pr.streak_level ? "now" : ""}`}>
            <i />
            <span>{t}</span>
          </div>
        ))}
      </div>
      <div className="score">
        <span className={`score-big ${points === null ? "empty" : ""}`}>{points === null ? "0" : pts(points)}</span>
        <span className="score-of">von {target} Punkten</span>
      </div>
      <div className="bar" aria-hidden="true"><span style={{ width: `${progress * 100}%` }} /></div>
      <p className="streak-line">{line}</p>
    </section>
  );
}

function Status({ state, firstKickoff }: { state: GameState; firstKickoff: string | null }) {
  const g = state.gameweek;
  if (!g) return <span className="pill">Pause</span>;
  if (g.status === "final") return <span className="pill">Gewertet</span>;
  if (g.status === "provisional") return <span className="pill live">Vorläufig</span>;
  if (firstKickoff && reached(firstKickoff, state.now)) return <span className="pill live">Spiele laufen</span>;
  return <span className="pill">Aufstellung offen</span>;
}
