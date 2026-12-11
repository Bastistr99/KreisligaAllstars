import { useState } from "react";
import { useGame } from "../lib/api";
import type { PackInfo, Player } from "../lib/types";
import { TIER_LABEL } from "../lib/types";
import { StickerCard } from "../components/StickerCard";

export function Packs() {
  const { api, state, act, run, reload } = useGame();
  const [opening, setOpening] = useState<{ pack: PackInfo; cards: Player[] } | null>(null);

  async function claim() {
    if (await act(() => api.claimDailyPack())) await reload();
  }
  async function open(pack: PackInfo) {
    const cards = await run(() => api.openPack(pack.id));
    if (cards) setOpening({ pack, cards });
  }

  return (
    <div className="screen packs">
      <div className="section-head">
        <h1>Packs</h1>
        <span className="quiet">{state.card_count} Karten in deiner Sammlung</span>
      </div>

      <div className={`daily ${state.profile!.daily_available ? "" : "used"}`}>
        <div>
          <h2>Tagespack</h2>
          <p>{state.profile!.daily_available ? "Drei Karten, einmal pro Tag." : "Heute schon abgeholt. Morgen gibt es das nächste."}</p>
        </div>
        <button type="button" className="btn primary" disabled={!state.profile!.daily_available} onClick={claim}>Abholen</button>
      </div>

      {state.packs.length === 0 ? (
        <p className="empty-note">Keine ungeöffneten Packs. Neue gibt es täglich und für jede erreichte Stufe.</p>
      ) : (
        <ul className="pack-shelf">
          {state.packs.map((p) => (
            <li key={p.id}>
              <button type="button" className={`packet kind-${p.kind}`} onClick={() => open(p)}>
                <span className="packet-label">{p.label}</span>
                <span className="packet-count">{p.size}</span>
                <span className="packet-sub">{p.size === 1 ? "Karte" : "Karten"}{p.min_tier ? `, mind. 1 ${TIER_LABEL[p.min_tier]}` : ""}</span>
                <span className="packet-cta">Öffnen</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {opening && <Opening pack={opening.pack} cards={opening.cards} onDone={async () => { setOpening(null); await reload(); }} />}
    </div>
  );
}

function Opening({ pack, cards, onDone }: { pack: PackInfo; cards: Player[]; onDone: () => void }) {
  const [shown, setShown] = useState<boolean[]>(cards.map(() => false));
  const all = shown.every(Boolean);
  const flip = (i: number) => setShown((s) => s.map((v, j) => (j === i ? true : v)));
  return (
    <div className="opening" role="dialog" aria-modal="true" aria-label={`${pack.label} geöffnet`}>
      <h2>{pack.label}</h2>
      <p className="quiet">{all ? "Alles aufgedeckt." : "Tippe auf eine Karte, um sie umzudrehen."}</p>
      <ul className="reveal">
        {cards.map((c, i) => (
          <li key={c.id} className={shown[i] ? "flipped" : ""}>
            {shown[i] ? (
              <StickerCard p={c} badge={c.new ? "Neu" : `Level ${c.level}`} />
            ) : (
              <button type="button" className={`card-back tier-${c.tier ?? "stammspieler"}`} onClick={() => flip(i)}
                aria-label={`Karte ${i + 1} aufdecken`}>
                <span>KA</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="row-actions center">
        {!all && <button type="button" className="btn ghost light" onClick={() => setShown(cards.map(() => true))}>Alle aufdecken</button>}
        <button type="button" className="btn primary" onClick={onDone}>{all ? "In die Sammlung" : "Später ansehen"}</button>
      </div>
    </div>
  );
}
