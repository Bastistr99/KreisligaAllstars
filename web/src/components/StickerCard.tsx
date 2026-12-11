import type { Player } from "../lib/types";
import { TIER_LABEL } from "../lib/types";
import { form } from "../lib/format";

const POS_NAME = { TW: "Torwart", ABW: "Abwehr", MF: "Mittelfeld", ST: "Sturm" } as const;

/** Sammelsticker eines Spielers: Stufenband oben, Name gross, Form und Level unten. */
export function StickerCard({ p, onClick, badge }: { p: Player; onClick?: () => void; badge?: string }) {
  const tier = p.tier ?? "stammspieler";
  const body = (
    <>
      <span className="sticker-band">
        <span className="sticker-pos" title={p.position ? POS_NAME[p.position] : "Position unbekannt"}>{p.position ?? "?"}</span>
        <span className="sticker-tier">{p.tier ? TIER_LABEL[p.tier] : "ohne Stufe"}</span>
      </span>
      <span className="sticker-name">
        <span className="sticker-first">{p.first_name}</span>
        <span className="sticker-last">{p.last_name}</span>
      </span>
      <span className="sticker-team">{p.team_name}</span>
      <span className="sticker-foot">
        <span className="sticker-form" title="Basispunkte pro Einsatz">Form {form(p.form)}</span>
        <Level n={p.level ?? 0} />
      </span>
      {badge && <span className="sticker-badge">{badge}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className={`sticker tier-${tier}`} onClick={onClick}
      aria-label={`${p.first_name} ${p.last_name}, ${p.team_name}`}>{body}</button>
  ) : (
    <div className={`sticker tier-${tier}`}>{body}</div>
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
