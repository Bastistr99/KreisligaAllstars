import { FormEvent, useEffect, useState } from "react";
import { useGame } from "../lib/api";
import type { RoundInfo, RoundLineup, RoundTable } from "../lib/types";
import { SLOT_LABEL } from "../lib/types";
import { pts, weekRange } from "../lib/format";
import { ConfirmButton } from "../components/ConfirmButton";

export function Rounds() {
  const { api, run, act, go } = useGame();
  const [rounds, setRounds] = useState<RoundInfo[] | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");

  const load = () => run(() => api.myRounds()).then((r) => r && setRounds(r));
  useEffect(() => { load(); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  async function create(e: FormEvent) {
    e.preventDefault();
    let created: { id: number } | undefined;
    if (await act(async () => { created = await api.createRound(name); }, "Runde gegründet")) {
      setName("");
      if (created) go(`runde-${created.id}`);
    }
  }
  async function join(e: FormEvent) {
    e.preventDefault();
    let joined: { id: number; name: string } | undefined;
    if (await act(async () => { joined = await api.joinRound(code); })) {
      setCode("");
      if (joined) go(`runde-${joined.id}`);
    }
  }

  return (
    <div className="screen rounds">
      <div className="page-head"><h1>Runden</h1></div>
      <p className="lead">In einer Runde vergleichst du dich mit deinen Leuten. Deine Aufstellung zählt in allen Runden gleichzeitig.</p>
      {rounds === null ? <p className="quiet">Runden werden geladen …</p>
        : rounds.length === 0 ? <p className="empty-note">Du bist noch in keiner Runde. Gründe eine oder tritt mit einem Code bei.</p>
        : (
          <ul className="panel list">
            {rounds.map((r) => (
              <li key={r.id}>
                <button type="button" className="round-row" onClick={() => go(`runde-${r.id}`)}>
                  <span className="round-name">{r.name}</span>
                  <span className="round-meta">{r.members} {r.members === 1 ? "Mitglied" : "Mitglieder"}{r.is_owner ? ", von dir gegründet" : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      <div className="forms">
        <form onSubmit={create} className="inline-form">
          <label htmlFor="rname">Neue Runde</label>
          <div className="field-row">
            <input id="rname" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Stammtisch Vöhringen" minLength={3} maxLength={40} required />
            <button className="btn primary" type="submit">Gründen</button>
          </div>
        </form>
        <form onSubmit={join} className="inline-form">
          <label htmlFor="rcode">Einladungscode</label>
          <div className="field-row">
            <input id="rcode" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="6 Zeichen" maxLength={6} minLength={6} required
              autoCapitalize="characters" className="code-input" />
            <button className="btn" type="submit">Beitreten</button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function RoundDetail({ id }: { id: number }) {
  const { api, run, act, go, notify } = useGame();
  const [table, setTable] = useState<RoundTable | null>(null);
  const [lineups, setLineups] = useState<RoundLineup[] | null>(null);
  const [showLineups, setShowLineups] = useState(false);

  const load = () => run(() => api.roundTable(id)).then((t) => t && setTable(t));
  useEffect(() => { load(); }, [api, id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggleLineups() {
    if (!table?.last_gameweek) return;
    if (!showLineups && !lineups) {
      const l = await run(() => api.roundLineups(id, table.last_gameweek!.id));
      if (l) setLineups(l);
    }
    setShowLineups((v) => !v);
  }
  const [inviteText, setInviteText] = useState<string | null>(null);
  async function share() {
    const link = `${window.location.href.split("#")[0]}#join-${table!.round.invite_code}`;
    const text = `Komm in meine Runde „${table!.round.name}“ bei Kreisliga Allstars: ${link}`;
    const embedded = window.self !== window.top;
    try {
      if (navigator.share && !embedded) { await navigator.share({ text }); return; }
      await navigator.clipboard.writeText(text);
      notify("Einladung kopiert");
    } catch {
      setInviteText(text); // Kopieren nicht erlaubt: Text zum Markieren zeigen
    }
  }
  async function leave() {
    if (await act(() => api.leaveRound(id), "Runde verlassen")) go("runden");
  }
  async function remove(userId: string, username: string) {
    if (await act(() => api.removeMember(id, userId), `${username} entfernt`)) load();
  }

  if (!table) return <div className="screen"><p className="quiet">Runde wird geladen …</p></div>;
  const lg = table.last_gameweek;
  const best = lg ? Math.max(...table.rows.map((r) => r.last_points ?? -1)) : -1;

  return (
    <div className="screen round">
      <button type="button" className="back" onClick={() => go("runden")}>Alle Runden</button>
      <div className="page-head">
        <h1>{table.round.name}</h1>
      </div>
      <div className="panel invite">
        <span>Einladungscode <strong className="code">{table.round.invite_code}</strong></span>
        <button type="button" className="btn" onClick={share}>Einladung kopieren</button>
      </div>
      {inviteText && <textarea className="invite-text" readOnly value={inviteText} rows={3} onFocus={(e) => e.currentTarget.select()} aria-label="Einladungstext" />}

      <div className="panel table-wrap">
      <table className="standings">
        <caption className="sr">Punkte seit Beitritt, endgültig gewertete Wochen</caption>
        <thead>
          <tr><th scope="col">Platz</th><th scope="col">Name</th><th scope="col" className="num">Stufe</th><th scope="col" className="num">Punkte</th>
            <th scope="col" className="num">{lg ? `Woche ${weekRange(lg.starts_at, lg.ends_at).split(" bis ")[0]}` : "Letzte Woche"}</th>
            {table.round.is_owner && <th scope="col"><span className="sr">Aktion</span></th>}</tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={r.user_id} className={r.is_me ? "me" : ""}>
              <td>{i + 1}</td>
              <td>{r.username}{r.streaks_completed > 0 && <span className="quiet"> ({r.streaks_completed}× Streak)</span>}</td>
              <td className="num">{r.streak_level}</td>
              <td className="num">{pts(r.points)}</td>
              <td className="num">{r.last_points === null ? "–" : <>{pts(r.last_points)}{r.last_points === best && best > 0 && <span className="crown" title="Wochensieger">★</span>}</>}</td>
              {table.round.is_owner && <td>{!r.is_me && <ConfirmButton className="link-btn" confirmLabel="Sicher?" onConfirm={() => remove(r.user_id, r.username)}>Entfernen</ConfirmButton>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      {lg && (
        <section className="others">
          <button type="button" className="btn ghost" onClick={toggleLineups} aria-expanded={showLineups}>
            {showLineups ? "Aufstellungen ausblenden" : "Aufstellungen der letzten Woche zeigen"}
          </button>
          {showLineups && lineups && (
            <ul className="lineup-list">
              {lineups.map((l) => (
                <li key={l.username} className="panel">
                  <h3>{l.username} <span className="quiet">{l.points === null ? "" : `${pts(l.points)} Punkte`}</span></h3>
                  {l.slots.length === 0 ? <p className="quiet">Keine Aufstellung.</p> : (
                    <ul>
                      {l.slots.map((s) => (
                        <li key={s.slot}>
                          <span className="quiet">{SLOT_LABEL[s.slot]}</span>
                          <span>{s.player.first_name} {s.player.last_name}{l.captain_slot === s.slot && <span className="cap inline" title="Kapitän">C</span>}</span>
                          <span className="num">{pts(s.player.points ?? 0)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <ConfirmButton className="link-btn danger" confirmLabel="Wirklich verlassen?" onConfirm={leave}>Runde verlassen</ConfirmButton>
    </div>
  );
}
