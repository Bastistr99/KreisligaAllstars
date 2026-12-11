import type { Player } from "../lib/types";
import { TIER_LABEL } from "../lib/types";
import { form } from "../lib/format";

const POS_NAME = { TW: "Torwart", ABW: "Abwehr", MF: "Mittelfeld", ST: "Sturm" } as const;

/** Spielerkarte: Stufe als Linie oben, Name, Verein, drei Kennzahlen, Level. */
export function StickerCard({ p, onClick, badge }: { p: Player; onClick?: () => void; badge?: { text: string; kind?: "new" | "up" } }) {
  const tier = p.tier ?? "stammspieler";
  const body = (
    <>
      <span className="pcard-top">
        <span className="pos" title={p.position ? POS_NAME[p.position] : "Position unbekannt"}>{p.position ?? "?"}</span>
        {badge ? <span className={`pcard-badge ${badge.kind === "up" ? "up" : ""}`}>{badge.text}</span>
          : <span className="tier-label"><i className="tier-dot" />{p.tier ? TIER_LABEL[p.tier] : "ohne Stufe"}</span>}
      </span>
      <span className="pcard-first">{p.first_name}</span>
      <span className="pcard-last">{p.last_name}</span>
      <span className="pcard-club">{p.team_name}</span>
      <span className="pcard-stats">
        <span title="Basispunkte pro Einsatz"><small>Form</small><b>{form(p.form)}</b></span>
        <span><small>Spiele</small><b>{p.season_matches}</b></span>
        <span><small>Tore</small><b>{p.season_goals}</b></span>
      </span>
      <span className="pcard-foot">
        <span>Level {p.level ?? 0}</span>
        <Level n={p.level ?? 0} />
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className={`pcard tier-${tier}`} onClick={onClick}
      aria-label={`${p.first_name} ${p.last_name}, ${p.team_name}`}>{body}</button>
  ) : (
    <div className={`pcard tier-${tier}`}>{body}</div>
  );
}

export function Level({ n }: { n: number }) {
  return (
    <span className="level" aria-label={`Level ${n} von 5`} title={`Level ${n}: +${n * 2} % Punkte`}>
      {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= n ? "on" : ""} />)}
    </span>
  );
}

export function TierDot({ p }: { p: Player }) {
  return <span className={`tier-dot tier-${p.tier ?? "stammspieler"}`} aria-hidden="true" />;
}
