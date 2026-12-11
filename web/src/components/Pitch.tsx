import { useEffect, useMemo, useState } from "react";
import { useGame } from "../lib/api";
import type { LineupSlot, Player, Slot } from "../lib/types";
import { SLOT_LABEL, fits } from "../lib/types";
import { dayTime, form, kickoff, pts, reached } from "../lib/format";
import { Sheet } from "./Sheet";
import { TierDot } from "./StickerCard";

const isLocked = (p: Player | null, now: string) => reached(p?.lock_at, now);

/** Die Aufstellung auf dem Platz: Sturm oben, Tor unten, Joker neben dem Mittelfeld. */
export function Pitch() {
  const { state } = useGame();
  const [open, setOpen] = useState<Slot | null>(null);
  const slots = state.lineup!.slots;
  const by = (s: Slot) => slots.find((x) => x.slot === s)!;

  return (
    <section className="pitch-wrap" aria-label="Deine Aufstellung">
      <div className="pitch">
        <div className="pitch-lines" aria-hidden="true">
          <span className="pl-frame" /><span className="pl-circle" /><span className="pl-box" /><span className="pl-small" /><span className="pl-arc" />
        </div>
        <div className="pitch-row"><SlotChip s={by("ST")} onOpen={setOpen} /></div>
        <div className="pitch-row two"><SlotChip s={by("MF")} onOpen={setOpen} /><SlotChip s={by("JOKER")} onOpen={setOpen} /></div>
        <div className="pitch-row"><SlotChip s={by("ABW")} onOpen={setOpen} /></div>
        <div className="pitch-row"><SlotChip s={by("TW")} onOpen={setOpen} /></div>
      </div>
      {open && <Picker slot={open} current={by(open)} onClose={() => setOpen(null)} />}
    </section>
  );
}

function SlotChip({ s, onOpen }: { s: LineupSlot; onOpen: (s: Slot) => void }) {
  const { state } = useGame();
  const p = s.player;
  const locked = isLocked(p, state.now);
  if (!p) {
    return (
      <button type="button" className="slot empty" onClick={() => onOpen(s.slot)}>
        <span className="slot-plus" aria-hidden="true">+</span>
        <span className="slot-pos">{SLOT_LABEL[s.slot]}</span>
      </button>
    );
  }
  const nm = p.next_match;
  return (
    <button type="button" className={`slot filled tier-${p.tier ?? "stammspieler"}`} onClick={() => onOpen(s.slot)}
      aria-label={`${SLOT_LABEL[s.slot]}: ${p.first_name} ${p.last_name}${s.captain ? ", Kapitän" : ""}`}>
      <span className="slot-pos">{SLOT_LABEL[s.slot]}</span>
      {s.captain && <span className="cap" title="Kapitän: +20 %">C</span>}
      <span className="slot-name">{p.last_name}</span>
      {p.points !== null ? <span className="slot-meta pts">{pts(p.points)} Punkte</span>
        : nm?.cancelled ? <span className="slot-meta"><em>Spiel abgesagt</em></span>
        : state.gameweek && state.gameweek.status !== "open" && locked ? <span className="slot-meta">kein Einsatz</span>
        : nm ? <span className="slot-meta">{nm.home ? "gegen" : "bei"} {nm.opponent}</span>
        : <span className="slot-meta">kein Spiel</span>}
      <span className="slot-meta">{locked && p.points === null && !(state.gameweek && state.gameweek.status !== "open") ? "läuft" : nm && !nm.cancelled && p.points === null && !locked ? dayTime(nm.kickoff) : ""}</span>
    </button>
  );
}

function Picker({ slot, current, onClose }: { slot: Slot; current: LineupSlot; onClose: () => void }) {
  const { api, state, run, act, reload } = useGame();
  const [cards, setCards] = useState<Player[] | null>(null);
  const gw = state.gameweek!.id;
  useEffect(() => { run(() => api.myCards()).then((c) => c && setCards(c)); }, [api, run]);

  const taken = new Set(state.lineup!.slots.filter((x) => x.player && x.slot !== slot).map((x) => x.player!.id));
  const options = useMemo(() => (cards ?? [])
    .filter((c) => fits(slot, c.position) && !taken.has(c.id))
    .sort((a, b) => Number(isLocked(a, state.now)) - Number(isLocked(b, state.now)) || (b.form ?? 0) - (a.form ?? 0)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [cards, slot, state.now]);
  const curLocked = isLocked(current.player, state.now);

  async function choose(id: number | null) {
    if (await act(() => api.setLineupSlot(gw, slot, id))) { await reload(); onClose(); }
  }
  async function captain() {
    if (await act(() => api.setCaptain(gw, slot), "Kapitän gesetzt")) { await reload(); onClose(); }
  }

  return (
    <Sheet title={`${SLOT_LABEL[slot]} wählen`} onClose={onClose}>
      {current.player && (
        <div className="picker-current">
          <p>
            Aufgestellt: <strong>{current.player.first_name} {current.player.last_name}</strong>
            {curLocked && " ist seit Anstoß gesperrt."}
          </p>
          {!curLocked && (
            <div className="row-actions">
              {!current.captain && <button type="button" className="btn" onClick={captain}>Zum Kapitän machen (+20 %)</button>}
              <button type="button" className="btn ghost" onClick={() => choose(null)}>Platz leeren</button>
            </div>
          )}
        </div>
      )}
      {cards === null ? <p className="quiet">Karten werden geladen …</p>
        : options.length === 0 ? (
          <p className="empty-note">
            Du hast keine Karte für {SLOT_LABEL[slot] === "Joker" ? "den Joker (Abwehr, Mittelfeld oder Sturm)" : `die Position ${SLOT_LABEL[slot]}`}.
            Öffne ein Pack, um mehr Spieler zu bekommen.
          </p>
        ) : (
          <ul className="pick-list">
            {options.map((c) => {
              const lock = isLocked(c, state.now);
              const nm = c.next_match;
              const disabled = lock || curLocked;
              return (
                <li key={c.id}>
                  <button type="button" className="pick" disabled={disabled} onClick={() => choose(c.id)}>
                    <TierDot p={c} />
                    <span className="pick-main">
                      <span className="pick-name">{c.first_name} {c.last_name}</span>
                      <span className="pick-sub">{c.team_name}, Form {form(c.form)}</span>
                    </span>
                    <span className="pick-side">
                      {nm?.cancelled ? <em>Spiel abgesagt</em> : nm ? <>{nm.home ? "gegen" : "bei"} {nm.opponent}<br />{lock ? "läuft schon" : kickoff(nm.kickoff)}</> : "kein Spiel"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
    </Sheet>
  );
}
