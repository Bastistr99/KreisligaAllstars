import { useEffect, useMemo, useState } from "react";
import { useGame } from "../lib/api";
import type { Player, Position, Slot } from "../lib/types";
import { SLOT_LABEL, TIER_LABEL, fits } from "../lib/types";
import { form, kickoff, pts, reached } from "../lib/format";
import { StickerCard } from "../components/StickerCard";
import { Sheet } from "../components/Sheet";

const FILTERS: { key: Position | "ALLE"; label: string }[] = [
  { key: "ALLE", label: "Alle" }, { key: "TW", label: "Tor" }, { key: "ABW", label: "Abwehr" },
  { key: "MF", label: "Mittelfeld" }, { key: "ST", label: "Sturm" },
];

export function Collection() {
  const { api, run, state, go } = useGame();
  const [cards, setCards] = useState<Player[] | null>(null);
  const [filter, setFilter] = useState<Position | "ALLE">("ALLE");
  const [sort, setSort] = useState<"form" | "name">("form");
  const [detail, setDetail] = useState<Player | null>(null);

  const load = () => run(() => api.myCards()).then((c) => c && setCards(c));
  useEffect(() => { load(); }, [api, state.now]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => (cards ?? [])
    .filter((c) => filter === "ALLE" || c.position === filter)
    .sort((a, b) => sort === "form" ? (b.form ?? 0) - (a.form ?? 0) : a.last_name.localeCompare(b.last_name, "de")),
  [cards, filter, sort]);

  return (
    <div className="screen collection">
      <div className="section-head">
        <h1>Sammlung</h1>
        <span className="quiet">{cards ? `${cards.length} Karten` : ""}</span>
      </div>
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Position">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className={`chip ${filter === f.key ? "on" : ""}`} aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}>{f.label}</button>
          ))}
        </div>
        <label className="sort">
          <span>Sortieren</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as "form" | "name")}>
            <option value="form">nach Form</option>
            <option value="name">nach Name</option>
          </select>
        </label>
      </div>
      {cards === null ? <p className="quiet">Karten werden geladen …</p>
        : cards.length === 0 ? (
          <div className="callout">
            <p>Deine Sammlung ist leer. Öffne deine Starter-Packs, um die ersten Spieler zu bekommen.</p>
            <button type="button" className="btn primary" onClick={() => go("packs")}>Zu den Packs</button>
          </div>
        ) : (
          <ul className="grid">
            {list.map((c) => <li key={c.id}><StickerCard p={c} onClick={() => setDetail(c)} /></li>)}
          </ul>
        )}
      {detail && <Detail p={detail} onClose={() => setDetail(null)} onChanged={load} />}
    </div>
  );
}

function Detail({ p, onClose, onChanged }: { p: Player; onClose: () => void; onChanged: () => void }) {
  const { api, state, act, reload } = useGame();
  const g = state.gameweek;
  const locked = reached(p.lock_at, state.now);
  const inLineup = state.lineup?.slots.find((s) => s.player?.id === p.id)?.slot;
  const slots = (["TW", "ABW", "MF", "ST", "JOKER"] as Slot[]).filter((s) => fits(s, p.position));

  async function place(slot: Slot) {
    if (g && (await act(() => api.setLineupSlot(g.id, slot, p.id), `${p.last_name} ist aufgestellt (${SLOT_LABEL[slot]})`))) {
      await reload(); onChanged(); onClose();
    }
  }

  return (
    <Sheet title={`${p.first_name} ${p.last_name}`} onClose={onClose}>
      <div className="detail">
        <StickerCard p={p} />
        <dl className="facts">
          <div><dt>Verein</dt><dd>{p.team_name}</dd></div>
          <div><dt>Kartenstufe</dt><dd>{p.tier ? TIER_LABEL[p.tier] : "keine"}</dd></div>
          <div><dt>Level</dt><dd>{p.level ?? 0} von 5, +{(p.level ?? 0) * 2} % Punkte</dd></div>
          <div><dt>Form</dt><dd>{form(p.form)} Basispunkte pro Einsatz</dd></div>
          <div><dt>Saison</dt><dd>{p.season_matches} Spiele, {p.season_goals} Tore, {p.season_assists} Vorlagen</dd></div>
          <div><dt>Letzte Wochen</dt><dd>{p.recent && p.recent.length ? p.recent.map(pts).join(", ") + " Punkte" : "noch keine Wertung"}</dd></div>
          <div><dt>Nächstes Spiel</dt><dd>
            {p.next_match ? (p.next_match.cancelled ? "abgesagt" : `${p.next_match.home ? "gegen" : "bei"} ${p.next_match.opponent}, ${kickoff(p.next_match.kickoff)}`) : "kein Spiel in dieser Woche"}
          </dd></div>
        </dl>
      </div>
      {g && (
        inLineup ? <p className="quiet">Steht in deiner Aufstellung ({SLOT_LABEL[inLineup]}).</p>
        : locked ? <p className="quiet">Sein Spiel hat schon begonnen, er kann diese Woche nicht mehr aufgestellt werden.</p>
        : slots.length ? (
          <div className="row-actions">
            {slots.map((s) => <button key={s} type="button" className="btn" onClick={() => place(s)}>Als {SLOT_LABEL[s]} aufstellen</button>)}
          </div>
        ) : <p className="quiet">Ohne bekannte Position kann er nicht aufgestellt werden.</p>
      )}
    </Sheet>
  );
}
