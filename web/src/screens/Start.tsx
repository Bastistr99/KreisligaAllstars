import { FormEvent, useState } from "react";
import type { Api } from "../lib/types";

/** Anmeldung (nur mit Supabase) */
export function Login({ api }: { api: Api }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try { await api.signInWithEmail(email); setSent(true); } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="start">
      <Brand />
      {sent ? (
        <p className="start-text">Wir haben dir einen Anmeldelink an <strong>{email}</strong> geschickt. Öffne ihn auf diesem Gerät.</p>
      ) : (
        <>
          <p className="start-text">Sammle Karten echter Kreisliga-Spieler, stell jede Woche fünf davon auf und knack die nächste Stufe.</p>
          <form onSubmit={send} className="start-form">
            <label htmlFor="email">E-Mail</label>
            <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <button className="btn primary wide" type="submit">Anmeldelink schicken</button>
          </form>
          <button className="btn wide" type="button" onClick={() => api.signInWithGoogle().catch((e) => setError(e.message))}>Mit Google anmelden</button>
          {error && <p className="error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

/** Erster Start: Namen festlegen, dabei gibt es die Starter-Packs */
export function Onboarding({ api, onDone }: { api: Api; onDone: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try { await api.ensureProfile(name); onDone(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="start">
      <Brand />
      {api.mode === "demo" ? (
        <p className="start-text">
          {api.demo?.label().includes("echten")
            ? "Das ist die Demo mit den echten Kadern und dem echten Spielplan, nur die Ergebnisse werden ausgewürfelt. "
            : "Das ist die Demo mit einer erfundenen Liga. "}
          Du bekommst drei Starter-Packs, stellst fünf Spieler auf und spielst die Spieltage per Knopfdruck durch.
          Alles bleibt in diesem Browser.
        </p>
      ) : (
        <p className="start-text">Wie sollen dich die anderen in euren Runden sehen? Zum Start gibt es drei Starter-Packs.</p>
      )}
      <form onSubmit={submit} className="start-form">
        <label htmlFor="uname">Dein Name im Spiel</label>
        <input id="uname" value={name} onChange={(e) => setName(e.target.value)} minLength={3} maxLength={20} required autoComplete="nickname" />
        <button className="btn primary wide" type="submit" disabled={busy}>{api.mode === "demo" ? "Demo starten" : "Los geht's"}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

export function Brand() {
  return (
    <div className="brand" aria-label="Kreisliga Allstars">
      <span className="brand-a">Kreisliga</span>
      <span className="brand-b">Allstars</span>
    </div>
  );
}
