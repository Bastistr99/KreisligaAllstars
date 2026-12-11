# Kreisliga Allstars

Sammelkarten-Managerspiel mit echten Kreisliga-Daten von FuPa, nach dem Vorbild von Sorare:
Packs öffnen, pro Spielwoche fünf Spieler aufstellen, Punkteziele knacken und in privaten Runden
gegen Freunde spielen. Regeln und Hintergründe stehen im Konzept-Dokument.

```
web/        React-App (Vite, TypeScript). Ohne Supabase-Zugang läuft ein Demo-Modus mit erfundener Liga.
supabase/   Datenbank: Tabellen, Zugriffsregeln, Spiellogik als SQL-Funktionen, Tests
importer/   Python-Import von FuPa (nur Standardbibliothek), läuft als GitHub Action
tools/      Die beiden Prüfskripte für die FuPa-Schnittstellen
.github/    Zeitplan für den Import und Veröffentlichung auf GitHub Pages
```

## Demo lokal starten

```bash
cd web
npm install
npm run dev
```

Ohne `.env` startet die App im Demo-Modus. Oben steht dann ein gelber Balken, mit dem du Spieltage
anpfeifen und Wochen abschließen kannst. Alles bleibt im Browser.

## Demo mit echten Kadern (lokal, ohne Datenbank)

```bash
python3 importer/run.py export-demo    # Kader und Rückrunden-Spielplan der Ligen aus leagues.txt, rund 40 Abrufe
cd web && npm run dev
```

Die Demo spielt dann mit den echten Vereinen, Spielern und Anstoßzeiten. Nur die Ergebnisse werden
ausgewürfelt, echte gibt es im Betrieb mit Supabase ab dem ersten Spieltag. `web/public/liga.json` steht
in `.gitignore`, damit keine echten Spielerdaten in einem öffentlichen Repo oder auf GitHub Pages landen.

## Echt betreiben (einmalig, etwa 30 Minuten)

1. **Supabase-Projekt anlegen** auf supabase.com, Region *Frankfurt (eu-central-1)*.
   Im *SQL Editor* nacheinander ausführen:
   `supabase/migrations/20261211000001_schema.sql`, dann `supabase/migrations/20261211000002_functions.sql`.
   Mit der Supabase-CLI geht auch `supabase link` und `supabase db push`.
2. **Anmeldung einrichten** unter *Authentication*:
   - *URL Configuration*: Site URL = deine GitHub-Pages-Adresse, also `https://bastistr99.github.io/KreisligaAllstars/`, dieselbe Adresse auch unter *Redirect URLs*. Für lokale Tests zusätzlich `http://localhost:5173/`.
   - *Providers → Email*: an (Anmeldung per Link).
   - *Providers → Google*: In der Google Cloud Console einen OAuth-Client vom Typ *Webanwendung* anlegen, als Weiterleitungs-URI `https://<projekt>.supabase.co/auth/v1/callback` eintragen, Client-ID und Secret in Supabase einfügen.
3. **GitHub-Repo** (dieses hier): unter *Settings → Secrets and variables → Actions*:
   - Secrets: `SUPABASE_URL` (Projekt-URL) und `SUPABASE_SERVICE_KEY` (der *service_role*-Schlüssel, nur hier, nie im Frontend)
   - Variables: `VITE_SUPABASE_URL` (Projekt-URL) und `VITE_SUPABASE_ANON_KEY` (der *anon*-Schlüssel, der darf öffentlich sein)
4. **GitHub Pages**: *Settings → Pages → Source: GitHub Actions*. Jeder Push auf `main`, der `web/` ändert, veröffentlicht die App.
5. **Erste Daten**: *Actions → FuPa-Import → Run workflow*, erst Job `matches`, dann `squads`. Danach laufen die Jobs nach Zeitplan.

## Zeitplan des Imports

| Wann (deutsche Zeit) | Job | Was passiert |
| --- | --- | --- |
| täglich 5/6 Uhr | `matches` | Spielplan, Ergebnisse, Absagen; legt Spielwochen an |
| Fr 17/18, Sa und So 7/8 und 11/12 Uhr | `pages-before` | Vorher-Stand der Spielerseiten aller neu Aufgestellten |
| Mo 7/8 Uhr | `weekly` | Kader, Spielerseiten nachher, vorläufige Wertung |
| Mi 5:30/6:30 Uhr | `weekly` | dasselbe, jetzt endgültig mit Stufe, Belohnungen, Kartenstufen |

Eine Spielwoche läuft von Mittwoch bis Dienstag. Endgültig gewertet wird nur, wenn der Kader-Import
aller Ligen vollständig geklappt hat. Bricht FuPa mit 403 oder 429 ab, wird nichts gespeichert.

Von Hand, z. B. zum Nachholen:

```bash
SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 importer/run.py weekly
python3 importer/run.py squads --dry-run      # nur ansehen, schreibt nach ./out
```

## Weitere Ligen

Neue Zeile in `importer/leagues.txt` mit dem Teil nach `/league/` aus der FuPa-Adresse,
z. B. `kreisklasse-a1-donau-iller`. Beim nächsten Lauf sind die Teams, Spieler und Spiele drin.

## Regeln anpassen

Punktewerte, Stufenziele, Belohnungen und Pack-Chancen stehen in der Tabelle `game_config`.
Beispiel im SQL Editor:

```sql
update game_config set thresholds = '{40,55,70,85,100}';
update game_config set scoring = jsonb_set(scoring, '{goal,ST}', '10');
```

Das Frontend zeigt die Ziele aus der Datenbank an. Im Demo-Modus stehen die Werte oben in
`web/src/lib/demo/engine.ts`.

## Tests

Die Spiellogik und der Import haben Tests gegen ein lokales Postgres (ohne Supabase):

```bash
pip install "psycopg[binary]"
DATABASE_URL=postgresql://postgres@localhost:5432/postgres python3 supabase/tests/test_game.py
DATABASE_URL=postgresql://postgres@localhost:5432/postgres python3 importer/tests/test_import_e2e.py
cd web && npm run build
```

`test_game.py` spielt Packs, Aufstellung mit Sperre, vorläufige und endgültige Wertung, Absage-Schutz,
Runden und Zugriffsrechte durch. `test_import_e2e.py` baut FuPa und die Supabase-Schnittstelle nach
und spielt eine komplette Woche Import durch.

## Gut zu wissen

- **Kostenloses Supabase pausiert** Projekte nach einer Woche ohne Datenbankzugriffe. In der Saison halten
  die Import-Jobs es wach, in der Winterpause kann es einschlafen. Dann im Supabase-Dashboard *Resume project* drücken.
- **GitHub schaltet geplante Workflows ab**, wenn ein öffentliches Repo 60 Tage keine Aktivität hat.
  Dann unter *Actions* wieder aktivieren.
- **FuPa-Schnittstelle**: inoffiziell, dieselben Adressen, die fupa.net selbst lädt. Vor einem öffentlichen
  Start die Nutzungsbedingungen lesen und FuPa fragen.
- **Solange die Supabase-Secrets fehlen**, überspringt der Import-Workflow seine Läufe, statt zu scheitern.

## Alte Version von 2022

Der ursprüngliche Code (Flask, MongoDB, Create React App) liegt unverändert im Branch
[`archiv-2022`](../../tree/archiv-2022). In der Git-History dieser alten Commits steht
noch ein MongoDB-Passwort: Passwort ändern oder den Atlas-Nutzer löschen, dann ist es wertlos.
