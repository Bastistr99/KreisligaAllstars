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
      <div className="page-head">
        <h1>Packs</h1>
        <span className="quiet">{state.card_count} Karten in deiner Sammlung</span>
      </div>

      <div className="panel">
        <div className="pack-row">
          <PackIcon kind="daily" />
          <div>
            <div className="pack-title">Tagespack</div>
            <div className="pack-sub">{state.profile!.daily_available ? "3 Karten, einmal pro Tag" : "Heute abgeholt, morgen gibt es das nächste"}</div>
          </div>
          <button type="button" className="btn primary small" disabled={!state.profile!.daily_available} onClick={claim}>Abholen</button>
        </div>
      </div>

      <section className="section">
        <h2>Ungeöffnet</h2>
        {state.packs.length === 0 ? (
          <p className="empty-note">Keine ungeöffneten Packs. Neue gibt es täglich und für jede erreichte Stufe.</p>
        ) : (
          <ul className="panel list">
            {state.packs.map((p) => (
              <li key={p.id} className="pack-row">
                <PackIcon kind={p.kind} />
                <div>
                  <div className="pack-title">{p.label}</div>
                  <div className="pack-sub">{p.size} {p.size === 1 ? "Karte" : "Karten"}{p.min_tier ? `, davon mindestens 1 ${TIER_LABEL[p.min_tier]}` : ""}</div>
                </div>
                <button type="button" className="btn small" onClick={() => open(p)}>Öffnen</button>
              </li>
            ))}
          </ul>
        )}
      </section>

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
              <StickerCard p={c} badge={c.new ? { text: "Neu", kind: "new" } : { text: `Level ${c.level}`, kind: "up" }} />
            ) : (
              <button type="button" className={`card-back tier-${c.tier ?? "stammspieler"}`} onClick={() => flip(i)}
                aria-label={`Karte ${i + 1} aufdecken`}>
                <span className="logo">KA</span>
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

function PackIcon({ kind }: { kind: string }) {
  return (
    <span className={`pack-icon kind-${kind}`} aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <rect x="7" y="3" width="12" height="16" rx="2" />
        <path d="M5 6.5v12A2.5 2.5 0 0 0 7.5 21H16" />
      </svg>
    </span>
  );
}
