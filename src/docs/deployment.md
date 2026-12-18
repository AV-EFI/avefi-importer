# Betrieb und Auslieferung

Diese Datei beschreibt Installation, Initialisierung, Start, Bau, Tests und die
Umgebungsvariablen. Alle Angaben sind auf dem Testserver ausgefuehrt worden;
wo etwas nicht funktioniert, steht das dabei.

Alle Befehle laufen im Verzeichnis `src/`.

## Vor dem ersten Produktivstart

Drei Werte stehen im Auslieferungszustand auf einer Vorgabe aus der
Beispielkonfiguration. Wer sie stehen laesst, betreibt eine Installation, bei
der Fremde sich anmelden koennen.

| Was | Wo | Vorgabe | Warum es zwingend ist |
|-----|----|---------|------------------------|
| `SESSION_SECRET` / `NUXT_SESSION_SECRET` | Umgebung, siehe unten | `entwicklung-nur-lokal-aendern` (`nuxt.config.ts`) | Die Sitzungscookies sind damit verschluesselt. Wer den Wert kennt, erzeugt sich ein gueltiges Cookie fuer jedes Konto. Die Anmeldung ist dann Kulisse. |
| `DB_PASS` / `NUXT_DB_PASS` | Umgebung | `avefi` | Zugriff auf alle Importe, Profile und Konten, sobald die Datenbank erreichbar ist. |
| Passwort des ersten Kontos | Nutzerverwaltung oder `SEED_PASSWORD` | keine — `npm run seed` erzeugt eines und zeigt es genau einmal | Ein Konto mit einem Passwort aus der Dokumentation ist eine offene Tuer. |

Eigene Werte erzeugen:

```bash
openssl rand -base64 48   # SESSION_SECRET
openssl rand -base64 24   # DB_PASS
```

**Die Anwendung prueft das beim Start selbst.** `server/plugins/vorgabewerte.ts`
haelt Umgebung und aktive Administratorkonten gegen die bekannten Vorgabewerte:

* `SESSION_SECRET` auf einer Vorgabe **und** `NODE_ENV=production` — der Start
  bricht ab. Ein Server, der so hochkommt, sieht gesund aus und faellt erst
  auf, wenn ihn jemand benutzt hat.
* Alles andere — eine Warnung im Protokoll, und fuer angemeldete
  Administratoren ein Streifen ueber der Kopfzeile.

Im Entwicklungsbetrieb bleibt es in allen Faellen bei der Warnung.

Nachsehen, was die laufende Installation meldet:

```bash
docker compose -f docker-compose.dev.yml logs web | grep vorgabewerte
```

Diese Anleitung sagte das Richtige schon, bevor es die Pruefung gab. Am
09.09.2026 lief die oeffentlich erreichbare Testinstanz trotzdem mit allen drei
Vorgabewerten. Deshalb steht es jetzt zusaetzlich im Programm.

## Voraussetzungen

* Docker mit Compose-Plugin. Ohne Docker: Node ab 22.22.3 oder 24.15+
  (`package.json`, Feld `engines`; die Images benutzen Node 24) und
  PostgreSQL 16.
* Ausgehende HTTPS-Verbindungen beim **Bauen** des Pruefdienst-Sidecars: uv
  holt die Pakete aus `uv.lock`, darunter `avefi_schema[fast]` aus dem
  Git-Repository. Im laufenden Betrieb braucht der Dienst kein Netz mehr.
* Ausgehende HTTPS-Verbindungen zur Laufzeit nur, wenn `AUTHORITY_ENABLED`
  eingeschaltet wird. Standard ist aus.

## Container

`docker-compose.dev.yml` beschreibt fuenf Dienste.

| Dienst | Image | Aufgabe |
|---|---|---|
| `web` | aus `Dockerfile`, Stufe `base` | Nuxt/Nitro, Oberflaeche und `/api`. Hoert auf Port 3000. |
| `worker` | aus `Dockerfile`, Stufe `base` | Hintergrundprozess, arbeitet die Tabelle `worker_jobs` ab. |
| `validate` | aus `validate/Dockerfile` | Validierungsdienst auf Basis von `avefi-validate` mit dem Berichtsvertrag. Hoert auf Port 8000, nur im internen Netz. |
| `db` | `postgres:16` | Datenbank. Laedt beim ersten Start `db/schema.sql`. |
| `adminer` | `adminer` | Datenbankoberflaeche, nur auf `127.0.0.1:8081` gebunden. |

Die Datei liegt im Repository und enthaelt keine Zugangsdaten; was geheim ist
oder nur auf einem bestimmten Server gilt, kommt aus `.env`. Wer mehr aendern
muss als diese Variablen, kopiert sie nach `docker-compose.local.yml` (steht in
`.gitignore`).

`web` und `worker` haengen den Code ein (`./:/app`), damit Aenderungen ohne
neuen Aufbau wirken. Zwei anonyme Volumes, `/app/node_modules` und `/app/.nuxt`,
halten dabei die Abhaengigkeiten und erzeugten Typen aus dem Abbild sichtbar.
Ohne sie verdeckt der eingehaengte Code das `node_modules` des Abbilds, und in
einem frischen Klon startet nichts (`sh: nuxt: not found`). Bis zum 28.10.2026
fehlten sie; auf dem Testserver fiel das nicht auf, weil dort ein aelteres
`node_modules` im Arbeitsverzeichnis lag.

Folge: Abhaengigkeiten kommen nur ueber einen Neubau ins laufende System. Nach
einer Aenderung an `package-lock.json`:

```bash
docker compose -f docker-compose.dev.yml up -d --build -V
```

`-V` erneuert die anonymen Volumes; ohne die Angabe behielten die Container ihr
altes `node_modules`.

Fuer den Produktivbetrieb ist diese Datei nicht gedacht, siehe
„Auslieferungsbau".

### Warum der Worker ein eigener Container ist

Der Worker teilt mit der Oberflaeche nur die Datenbank und das Dateiverzeichnis,
sonst nichts. Das hat drei Gruende.

Erstens die Laufzeit: Eine Lieferung mit einigen hunderttausend Zeilen laeuft
Minuten. Liefe die Konvertierung im Webprozess, blockierte sie Anfragen oder
liefe in einen Zeitablauf des vorgelagerten Servers.

Zweitens der Speicher: Der Worker liest im Datenstrom und schreibt
`avefi.v1.json` mitwachsend. Sein Speicherbedarf haengt nicht an der
Dateigroesse, aber er ist ein anderer als der eines Webprozesses. Getrennte
Container lassen sich getrennt begrenzen und getrennt neu starten.

Drittens der Code-Stand: Der Worker beendet sich nach `WORKER_MAX_UPTIME`
(Vorgabe 600 Sekunden) von selbst, `restart: always` zieht ihn neu hoch. Ein
Dauerprozess haelt geladenen Code im Speicher; ohne Selbstbeendigung arbeitet er
mit altem Code weiter, waehrend die Oberflaeche schon neuen zeigt. Der Worker
benutzt deshalb `npm run worker` und nicht `tsx watch` — der
Ueberwachungsprozess von `watch` ueberlebt das Prozessende, der Container bliebe
stehen und `restart: always` griffe nicht.

Im Produktivbetrieb ist der Selbstneustart unerwuenscht, unter Kubernetes etwa
fuehrt er in `CrashLoopBackOff`. `WORKER_MAX_UPTIME=0` heisst deshalb „keine
Hoechstlaufzeit", und das Abbild `worker` setzt diesen Wert. Bis zum 28.10.2026
beendete `0` den Worker sofort.

Eine Warteschlange in der Datenbank statt Redis oder eines Nachrichtendienstes:
`SELECT … FOR UPDATE SKIP LOCKED` reicht fuer diese Last und spart einen
weiteren Dienst, der betrieben und gesichert werden muss.

### Der Pruefdienst als Sidecar

Der Vertrag verlangt Pruefung mit `avefi-validate` oder unter direkter Nutzung
derselben Validierungslogik. Genau das passiert hier: `validate/Dockerfile`
installiert die Abhaengigkeiten mit uv aus `validate/pyproject.toml` und
`validate/uv.lock`; `validate/service.py` ruft `check_bytes` aus
`avefi_validate` auf. Der Bericht ist der Vertrag selbst; der Dienst baut keine
zweite Wahrheit nach. Verzeichnis, Compose-Dienst und Container heißen
`validate`; die Prüfung selbst kommt aus `avefi_validate`.

Der beim Locken aufgeloeste Stand steckt im Abbild und aendert sich im Betrieb
nicht. `GET /health` nennt Vertragsversion, Schema-Fingerabdruck und Engine;
dieselben Angaben wandern in den Pruefbericht jedes Imports.

Endpunkte:

* `POST /report` prueft die **ganze Lieferung** in einem Aufruf und gibt den
  Bericht des Pruefdienstes zurueck. Die Pruefung laeuft ueber alle Saetze, weil
  Eindeutigkeit, Verweise, Zyklen und die Streichung abhaengiger Saetze Regeln
  ueber den ganzen Bestand sind. Ein frueherer buendelweiser Aufruf war dort nicht
  strenger, sondern falsch.
* `POST /check-cli` fuehrt das echte `avefi-validate --format json` auf einer
  temporaeren Datei aus und gibt Rueckgabewert, Standardausgabe und
  Fehlerausgabe zurueck. Der Endpunkt ist fuer den Abnahmenachweis da.
* `GET /health` meldet `{ ok, reportContract, schema, engine }`.

Jeder Befund traegt Code, Schweregrad, Label des Datensatzes, optional Pointer
und `params`. Der Dienst ergaenzt bei `schema.violation` ein Feld `display` mit
den Angaben, die fuer den deutschen oder englischen Satz fehlen und sich aus
dem Dokument ablesen lassen (`kind`, `field`, `missing`, `value` …). `params`
bleibt dabei unveraendert.

Die Anfrage wird bis zur Grenze `MAX_REPORT_BYTES` gelesen und mit 413
abgewiesen, sobald sie groesser ist (Vorgabe 256 MiB). Feldgrenzen kommen aus
`VALIDATE_LINE_LIMIT`/`VALIDATE_TEXT_LIMIT`. Der Platzhalter-Datenlieferant wird
wie in `avefi-validate` standardmaessig abgelehnt; `placeholder_issuer=accept`
laesst ihn zu.

Tests des Dienstes laufen ohne Docker aus `src/validate` mit uv:

```bash
cd src/validate
uv run --locked python -m unittest -v test_service
```

Im Container geht es ohne Nachinstallation:

```bash
docker compose -f docker-compose.dev.yml exec validate python -m unittest -v test_service
```

### Abhaengigkeiten des Pruefdienstes

`avefi_schema[fast]`, `fastapi` und `uvicorn` stehen in
`src/validate/pyproject.toml`, festgeschrieben in `src/validate/uv.lock`.
Aus `src/validate` aktualisieren:

```bash
uv lock --upgrade
uv run --locked python -m unittest -v test_service
```

Danach `uv.lock` committen und das Abbild neu bauen
(`docker compose -f docker-compose.dev.yml build validate`). Gezielt ein Paket:
`uv lock --upgrade-package <paket>`; eine neue Abhaengigkeit kommt mit
`uv add <paket>` hinzu.

## Installation und Start

```bash
git clone <repository>
cd avefi-importer/src

cp .env.example .env          # Werte anpassen, mindestens DB_PASS und SESSION_SECRET
cp docker-compose.dev.yml docker-compose.local.yml   # falls eigene Marken noetig

docker compose -f docker-compose.dev.yml up -d --build
```

Der erste Aufbau dauert einige Minuten, im Wesentlichen wegen des
Pruefdienst-Images. Danach:

```bash
docker compose -f docker-compose.dev.yml ps
```

Alle fuenf Dienste stehen auf `Up`, `db` und `validate` zusaetzlich auf
`healthy`. Die Oberflaeche liegt hinter dem vorgelagerten Server auf Port 3000
des `web`-Containers; Adminer auf `http://127.0.0.1:8081`.

### Initialisierung

`db/schema.sql` wird von PostgreSQL beim **ersten** Start automatisch
ausgefuehrt (`docker-entrypoint-initdb.d`) und legt zehn Tabellen sowie eine
Start-Institution an. Nachgereichte Spalten stehen als
`ALTER TABLE … ADD COLUMN IF NOT EXISTS` in derselben Datei, sie ist also auch
auf einer bestehenden Datenbank wiederholbar:

```bash
docker compose -f docker-compose.dev.yml exec -T db psql -U avefi -d avefi < db/schema.sql
```

**Ein Anmeldekonto legt das Schema nicht an.** Das erste Konto samt
Institution legt `npm run seed` an:

```bash
docker compose -f docker-compose.dev.yml exec web npm run seed
```

Anmeldename und Institution kommen aus `SEED_EMAIL` und `SEED_INSTITUTION`, das
Passwort aus `SEED_PASSWORD`. Fehlt es, wird eines erzeugt und **genau einmal**
ausgegeben. Ein vorhandenes Konto wird nur mit `SEED_FORCE=1` ueberschrieben.
Eine vorhandene Institution findet der Seed ueber Namen oder Kurznamen und
**benennt sie nicht um**: Wer sie in der Oberflaeche umbenannt hat, behaelt den
neuen Namen (bis zum 04.11.2026 setzte ein erneuter Seed den alten zurueck).
Weitere Institutionen legen Administratorinnen unter **Nutzer verwalten** an
(#43).
Mit den Abbildern aus dem Auslieferungsbau laeuft derselbe Schritt im
`worker`-Abbild. Auf einer leeren Datenbank vorher das Schema anlegen, sonst
bricht der Seed mit `relation "institutions" does not exist` ab. Das erledigt
`npm run migrate` oder der erste Start von `web` bzw. `worker`:

```bash
docker run --rm --network <netz> -e DB_HOST=db -e DB_PASS=... \
  avefi-importer:worker npm run migrate
docker run --rm --network <netz> -e DB_HOST=db -e DB_PASS=... \
  -e SEED_EMAIL=admin@example.org avefi-importer:worker npm run seed
```

Im Compose-Aufbau ist das nicht noetig, dort legt PostgreSQL das Schema beim
ersten Start aus `db/schema.sql` an.

Weitere Konten legt die Nutzerverwaltung in der Oberflaeche an; sie erzeugt
Einmalpasswoerter, die genau einmal in der Antwort erscheinen.

Durchgespielt am 28.10.2026 in einem frischen Klon: Seed auf leerer Datenbank,
danach antwortet `POST /api/auth/login` mit 200 und dem Konto.

### Tests

Die Tests brauchen keine Datenbank und keinen laufenden Dienst:

```bash
docker build --target base -t avefi-importer:dev .
docker run --rm avefi-importer:dev npm test
```

Ohne Docker dieselbe Reihenfolge wie in der CI (`.github/workflows/test.yml`):

```bash
npm ci --ignore-scripts && npm rebuild esbuild && npx nuxt prepare && npm test
```

`nuxt prepare` ist dabei kein Beiwerk. Es erzeugt `.nuxt/tsconfig.json`, von der
`tsconfig.json` erbt; ohne die Datei scheitert jede Testdatei mit
`Failed to load tsconfig '.nuxt/tsconfig.json'`. Bis zum 28.10.2026 stand hier
ein Befehl, der den Klon ohne Installation einhaengte. Er funktionierte nur dort,
wo zufaellig schon ein `node_modules` lag.

`npm test` und die Diensttests (`uv run python -m unittest test_service` in
`src/validate`) brauchen keine Datenbank; `npm run typecheck` prueft anschliessend
die Typen. Wie viele Tests es sind, sagt der Lauf selbst — eine Zahl an dieser
Stelle waere mit dem naechsten neuen Test falsch.

Abgedeckt sind Konverterkette und Typpruefung, Mappingprofile samt Aus- und
Wiedereinlesen, Kopfzeilen-Aufloesung, Vorschau, Zielkatalog, Schemamodell,
Vollstaendigkeitsberechnung, Excel-Datumsbehandlung, Trennzeichenerkennung,
Parse-Diagnose, Warteschlange und die Normdatenanbindung mit ihrem
Zwischenspeicher. Nicht abgedeckt sind die Vue-Komponenten; die Oberflaeche wird
von Hand geprueft, siehe `frontend-pruefen.md`.

## Auslieferungsbau

Das `Dockerfile` hat vier Stufen:

| Stufe | Inhalt | Startbefehl |
|---|---|---|
| `base` | Entwicklungsstand, alle Abhaengigkeiten, `nuxt prepare`. Grundlage fuer `docker-compose.dev.yml` und die Tests. | `npm run dev` |
| `build` | fuehrt `npm run build` aus | — |
| `production` | Weboberflaeche: nur das erzeugte `.output` und die Oberflaechenbeschreibungen | `node .output/server/index.mjs` |
| `worker` | Hintergrundprozess: Laufzeitabhaengigkeiten (`npm ci --omit=dev`), `server/`, `shared/`, `db/`, `WORKER_MAX_UPTIME=0` | `npm run worker` |

```bash
docker build --target production -t avefi-importer:web .
docker build --target worker     -t avefi-importer:worker .
```

Jedes Abbild startet von selbst das Richtige; eine Pipeline muss keinen
Startbefehl setzen. Bis zum 28.10.2026 gab es keine Stufe `worker`. Der Worker
liess sich im Produktivbetrieb nur aus `base` starten, und das ging ohne
eingehaengten Code nicht (`#shared/*` war ohne `.nuxt` nicht aufloesbar).

Der Worker laeuft nicht aus `.output`, sondern als eigenes Programm, das `tsx`
zur Laufzeit uebersetzt. Deshalb steht `tsx` unter `dependencies`. Er liest
beim Start `db/schema.sql` von der Platte; die Weboberflaeche hat das Schema im
Bundle. Dasselbe Abbild fuehrt auch `npm run seed` und `npm run migrate` aus.

Start beider Abbilder, hier mit Docker; mit Podman genauso. Alle Container
brauchen ein **gemeinsames Netz**: Im Standardnetz von Docker loesen
Containernamen nicht auf, `validate:8000` und `db` waeren dort unbekannt.

```bash
docker network create avefi
# PostgreSQL als `db` und validate als `validate` ebenfalls mit --network avefi starten.

docker run -d --name avefi-web --network avefi \
  -e DB_HOST=db -e DB_PASS=... -e SESSION_SECRET=... \
  -e FILES_PATH=/mnt/files -e VALIDATE_URL=http://validate:8000 \
  -v avefi_files:/mnt/files \
  avefi-importer:web

docker run -d --name avefi-worker --network avefi \
  -e DB_HOST=db -e DB_PASS=... \
  -e FILES_PATH=/mnt/files -e VALIDATE_URL=http://validate:8000 \
  -v avefi_files:/mnt/files \
  avefi-importer:worker
```

Beide brauchen **dasselbe Dateiverzeichnis** (`FILES_PATH`): Die Oberflaeche legt
Uploads ab, der Worker liest sie und schreibt `avefi.v1.json` daneben.

Der Worker hat keine Adresse; die Oberflaeche ruft ihn nie auf, sie legt
Auftraege in die Tabelle `worker_jobs`. Was er braucht, muss deshalb **am Worker
selbst** stehen, nicht nur an `web`: `DB_*`, `FILES_PATH`, `VALIDATE_URL` (er
prueft beim Konvertieren) und `AUTHORITY_ENABLED`/`AUTHORITY_LIMIT` (siehe
„Normdaten in beiden Containern"). Fehlt `VALIDATE_URL`, nimmt er
`http://validate:8000`; das muss dann im Netz des Workers aufloesen.

Beim Start schreibt der Worker beides ins Log:

```text
[worker] Pruefdienst unter http://validate:8000 erreichbar, Schema …
[worker] Normdaten nachschlagen: aus (AUTHORITY_ENABLED).
```

Ist der Pruefdienst nicht erreichbar, steht dort der Grund, etwa
`Name des Dienstes nicht auflösbar (ENOTFOUND)` oder
`Verbindung abgelehnt (ECONNREFUSED)`. Der Worker laeuft trotzdem weiter und
erzeugt Dateien, nur ungeprueft; jeder Fehlschlag steht zusaetzlich als Zeile
`[pruefung] …` im Log. Der Pruefbericht nennt die Fehlerart, aber nicht die
Adresse des Dienstes. Das `GET /health` im Log von validate ist dessen eigener
Healthcheck gegen `127.0.0.1` und sagt nichts darueber, ob der Worker ihn
erreicht. Pruefen laesst sich das im Worker-Container:

```bash
docker exec avefi-worker node -e 'fetch((process.env.VALIDATE_URL||"http://validate:8000")+"/health").then(r=>r.text()).then(console.log,e=>console.log(e.message,e.cause?.code))'
``` Der
Validierungsdienst (`validate/Dockerfile`) und PostgreSQL 16 laufen wie im
Entwicklungsaufbau.

**Geprueft am 28.10.2026** in einem frischen Klon gegen eine leere Datenbank:
Beide Abbilder bauen. `web` meldet `Listening on http://[::]:3000`, legt das
Schema an und beantwortet die Anmeldung mit 200. `worker` legt das Schema an
und arbeitet hochgeladene Dateien ab: CSV-Erkennung, XLSX-Blattwahl,
Konvertierung nativer AVefi-Dateien.

Der Testserver laeuft absichtlich im Entwicklungsmodus (`docker-compose.dev.yml`,
Code eingehaengt), damit Aenderungen ohne neuen Aufbau wirken.

## Umgebungsvariablen

### Schreibweise

Alle Variablen gelten mit dem Namen aus der Tabelle unten, im
Entwicklungsaufbau wie in den Abbildern `production` und `worker`. Fuer
Datenbank und Sitzungsgeheimnis wird zusaetzlich die Form mit Praefix `NUXT_`
angenommen (`NUXT_DB_HOST`, `NUXT_SESSION_SECRET`, …). Noetig ist sie nicht.
Sind beide gesetzt, gilt der Name ohne Praefix.

Bis zum 28.10.2026 stand hier das Gegenteil: Im Auslieferungsbetrieb muesse die
`NUXT_`-Form gesetzt werden. Das stimmte schon nicht mehr, weil die Oberflaeche
`process.env` vor der eingebackenen `runtimeConfig` liest. Und es fuehrte in eine
Falle: Der Worker las damals nur die Namen ohne Praefix und fiel bei reiner
`NUXT_`-Form still auf `avefi`/`avefi` zurueck. Heute liest auch er beide.

### Verzeichnis

| Variable | Pflicht | Vorgabe | Zweck |
|---|---|---|---|
| `DB_HOST` / `NUXT_DB_HOST` | ja | `db` | Rechnername der Datenbank. |
| `DB_PORT` / `NUXT_DB_PORT` | nein | `5432` | Port der Datenbank. |
| `DB_NAME` / `NUXT_DB_NAME` | ja | `avefi` | Name der Datenbank. |
| `DB_USER` / `NUXT_DB_USER` | ja | `avefi` | Benutzer der Datenbank. |
| `DB_PASS` / `NUXT_DB_PASS` | ja | `avefi` | Passwort. Die Vorgabe ist ein Entwicklungswert und gehoert ersetzt. |
| `SESSION_SECRET` / `NUXT_SESSION_SECRET` | ja | `entwicklung-nur-lokal-aendern` | Schluessel der verschluesselten Sitzungscookies. Mindestens 32 Zeichen; kuerzere Werte werden aufgefuellt, ohne dadurch sicherer zu werden. Wechselt der Wert, sind alle Sitzungen ungueltig. |
| `FILES_PATH` | nein | `/mnt/files` | Ablage der Uploads und Ergebnisdateien. Muss beschreibbar sein. |
| `VALIDATE_URL` | nein | `http://validate:8000` | Adresse des Pruefdienstes, in `web` **und** im Worker. Ist er nicht erreichbar, wird die Datei erzeugt, der Bericht vermerkt aber ausdruecklich, dass nicht geprueft wurde, und nennt die Fehlerart. |
| `MAX_REPORT_BYTES` | nein | `268435456` (256 MiB) | Obergrenze des Anfragekoerpers an `POST /report`. Der Dienst haelt die ganze Lieferung im Speicher; groessere Anfragen werden mit 413 abgewiesen. Nur im Sidecar. |
| `VALIDATE_LINE_LIMIT` / `VALIDATE_TEXT_LIMIT` | nein | Vorgabe des Pakets | Feldgrenzen der Pruefung. Nur im Sidecar. |
| `WORKER_MAX_UPTIME` | nein | `600`, im Abbild `worker` `0` | Sekunden bis zur Selbstbeendigung des Workers; `0` heisst keine Hoechstlaufzeit. Unbrauchbare Angaben fallen mit Warnung auf 600 zurueck. Nur im `worker`-Container sinnvoll. |
| `AUTHORITY_ENABLED` | nein | aus | Normdatenanreicherung. Wahr bei `1`, `true`, `ja`, `on`. Vertraglich nicht geschuldet. **In `web` UND `worker` gleich setzen** — siehe unten. |
| `AUTHORITY_LIMIT` | nein | `500` | Obergrenze der frischen Nachschlagevorgaenge je Konvertierung. Unbrauchbare Angaben fallen auf 500 zurueck. Ebenfalls in beiden Containern gleich setzen. |
| `AUTHORITY_USER_AGENT` | nein | `AVefiImporter/2.0 (+https://github.com/AV-EFI/avefi-importer)` | Kennung gegenueber lobid, VIAF und Wikidata. Die Dienste bitten um eine Kontaktangabe des Betreibers, etwa Adresse der Instanz und eine E-Mail. Bis zum 10.11.2026 stand hier fest die Adresse der Demo. In beiden Containern gleich setzen. |
| `HEALTH_TOKEN` | nein | leer | Token fuer die Detailstufe von `GET /api/health`, nur in `web`. Leer heisst: nur Zustaende. Siehe [Gesundheitsendpunkt](#gesundheitsendpunkt-get-apihealth). |
| `APP_COMMIT` | nein | leer | Commit, den `GET /api/health` in der Detailstufe nennt. Im Bau etwa mit `--build-arg APP_COMMIT=$(git rev-parse --short HEAD)`. |
| `APP_DOMAIN` | nein | `localhost` | Nur fuer die Traefik-Regel in `docker-compose.dev.yml`. Die Anwendung selbst kennt keine feste Domain. |
| `DB_SCHEMA_AUTO` | nein | an | Beim Start wird `db/schema.sql` angewandt. Mit `0` unterbleibt das; dann ist `npm run migrate` der Weg. Fuer eine fremdverwaltete Datenbank gedacht, in der die Anwendung nichts anlegen darf. |
| `SEED_EMAIL` | nein (nur `npm run seed`) | `admin@av-efi.net` | Anmeldename des ersten Kontos. |
| `SEED_PASSWORD` | nein (nur `npm run seed`) | zufaellig | Passwort des ersten Kontos. Fehlt die Angabe, wird eines erzeugt und auf der Konsole ausgegeben — genau einmal. |
| `SEED_INSTITUTION` | nein (nur `npm run seed`) | `AVefi Testinstitution` | Name der ersten Institution. |
| `SEED_FORCE` | nein (nur `npm run seed`) | aus | Mit `1` wird ein vorhandenes Konto ueberschrieben. Ohne die Angabe bricht der Lauf ab, statt ein bestehendes Passwort stillschweigend zu ersetzen. |

| Variable | Stand |
|---|---|
| `DEMO_PASSWORD` | Wirksam. Ist die Variable gesetzt, liegt eine Basis-Authentifizierung vor der ganzen Anwendung (`server/middleware/00.demo-gate.ts`) — der einfache Zugriffsschutz ohne Nutzerverwaltung, den die Leistungsbeschreibung fuer Entwicklung und Vorfuehrung verlangt. Ist sie leer, entfaellt die Huerde und der Zugang laeuft allein ueber die Nutzerverwaltung. |
| `NUXT_PUBLIC_API_BASE` | Wirksam. Alle Aufrufe der Oberflaeche gehen ueber `useApi()` und stellen diese Basis voran; ohne Angabe gilt `/api`. Damit laesst sich der Importer hinter einem fremden Frontend oder unter eigener Subdomain betreiben, ohne den Code anzufassen. |

Ohne Wirkung im Code sind `APP_HOST` aus `docker-compose.dev.yml` und
`NODE_ENV` ausserhalb dessen, was Nuxt und Nitro selbst daraus machen.

### Normdaten in beiden Containern

`AUTHORITY_ENABLED` und `AUTHORITY_LIMIT` werden an zwei Stellen gelesen:

* im `worker`, wenn ein Import konvertiert wird,
* im `web`, wenn der Editor seine Vorschau rechnet.

Beide gehen denselben Weg (`resolveForMapping()` in
`server/lib/authority/pipeline.ts`), benutzen denselben Zwischenspeicher
(Tabelle `authority_cache`) und rechnen mit denselben Nachschlagediensten. Steht
der Schalter nur in einem der beiden Container, zeigt der Editor etwas anderes
als der Export — im ausgelieferten Stand war das der Fall, und der Anwender hat
es gemeldet: Der Editor loeste Laendernamen auf, die erzeugte Datei nicht.

Ein Unterschied bleibt und ist gewollt: Die Vorschau holt hoechstens
`PREVIEW_AUTHORITY_LIMIT` (25) Werte frisch aus dem Netz, weil sie nach jeder
Aenderung im Editor neu rechnet. Was sie deshalb liegen laesst, steht als
Hinweis in der Pruefleiste; beim naechsten Durchlauf ist es aus dem
Zwischenspeicher da, denn auch Nicht-Treffer werden dort abgelegt.

Ist die Anreicherung aus, laeuft alles unveraendert durch — nur ohne
Normdaten-IDs. Pruefbericht und Pruefleiste des Editors sagen das je Spalte mit
einem Normdatenschritt (Meldung `authority.disabled`); bis zum 03.11.2026
geschah es stumm, und die Konverter sahen aus wie defekt (#38). Laender- und
Sprachtabellen liegen im Programm und brauchen kein Netz; sie wirken immer.
Die Laendertabelle fuehrt nur GND-Nummern: Hinter „Land normalisieren" steht
deshalb immer eine GND-ID, gleich welche Quelle ein Normdatenschritt danach
befragt.

## Gesundheitsendpunkt `GET /api/health`

Fuer Uptime-Checks und Proben (#42). Ohne Anmeldung erreichbar, auch wenn
`DEMO_PASSWORD` gesetzt ist.

```mermaid
flowchart LR
  M[Monitor] -->|GET /api/health| W[web]
  W -->|SELECT 1| D[(PostgreSQL)]
  W -->|/health| V[Pruefdienst]
  W -->|liest worker_status| D
  K[worker] -->|alle 30 s Lebenszeichen| D
  K -->|alle 5 min /health| V
  K -->|alle 5 min, wenn AUTHORITY_ENABLED| N[lobid · VIAF · Wikidata]
```

Der Worker hat keinen Port. Er schreibt deshalb alle 30 Sekunden eine Zeile in
die Tabelle `worker_status`, auch waehrend eines langen Auftrags. Alle
5 Minuten prueft er aus seiner eigenen Sicht, ob er den Pruefdienst erreicht
und, bei eingeschalteter Normdatenanreicherung, GND (lobid), VIAF und
Wikidata. Je Quelle ist das eine Suche nach einem Treffer, ohne Wiederholung.
Genau diese Sicht fehlte bei #39 (Pruefdienst) und #38 (kein Netz aus dem
Worker, waehrend der Editor in `web` dieselben Namen fand). Wechselt eine
Erreichbarkeit, steht das auch im Log des Workers.

**Oeffentliche Antwort**, nur Zustaende:

```json
{
  "status": "ok",
  "db": "ok",
  "pruefdienst": "ok",
  "worker": { "status": "ok", "letzteMeldung": "2026-12-18T15:00:06.108Z" },
  "normdaten": "ok"
}
```

| Feld | Werte | Bedeutung |
|---|---|---|
| `status` | `ok`, `eingeschraenkt`, `fehler` | Gesamtzustand |
| `db` | `ok`, `fehler` | `SELECT 1` aus Sicht von `web` |
| `pruefdienst` | `ok`, `fehler` | `/health` des Pruefdienstes aus Sicht von `web` |
| `worker.status` | `ok`, `fehler` | `fehler`, wenn die letzte Meldung aelter als 120 s ist oder keine vorliegt |
| `normdaten` | `ok`, `fehler`, `aus`, `unbekannt` | Erreichbarkeit der Quellen aus Sicht des Workers; `unbekannt` ohne lebenden Worker oder vor seiner ersten Pruefung |

**HTTP-Status:** 503 bei `fehler`, also wenn Datenbank, Pruefdienst oder Worker
ausfallen. Sind nur Normdatenquellen nicht erreichbar, bleibt es bei 200 mit
`status: "eingeschraenkt"`: Externe Dienste sind kein Ausfall des Importers,
ein Monitor soll deswegen nicht anschlagen.

**Detailstufe:** Ist `HEALTH_TOKEN` gesetzt, liefert der Endpunkt mit diesem
Token zusaetzlich:

* `version`: App-Version, Commit (`APP_COMMIT`), Node, Berichtsvertrag,
  Schemafassung des Pruefdienstes,
* `worker`: Start, Laufzeit, Zahl der aktiven Worker, Version und je Pruefung
  Zustand, Zeitpunkt, Dauer und Fehlerart (`timeout`, `http 503`,
  `network ENETUNREACH` …),
* `warteschlange`: wartende und laufende Auftraege, Alter des aeltesten
  wartenden, fehlgeschlagene der letzten 24 Stunden,
* `konfiguration`: Normdatenschalter in `web` und im Worker, Obergrenzen,
  `WORKER_MAX_UPTIME`, `VALIDATE_URL` ohne Zugangsdaten, ob der
  Demo-Zugriffsschutz aktiv ist.

```bash
curl -H "Authorization: Bearer $HEALTH_TOKEN" https://import.example.org/api/health
curl "https://import.example.org/api/health?token=$HEALTH_TOKEN"
```

Der Kopf ist vorzuziehen: Anfrageparameter landen in Zugriffslogs von
Reverse-Proxy und Browser. Ein falsches Token ergibt 401, ohne `HEALTH_TOKEN`
gibt es nur die oeffentliche Stufe. Inhalte aus Importen oder Konten stehen in
keiner der beiden Stufen.

`/metrics` im Prometheus-Format ist bewusst nicht gebaut; die Fragen dazu in
#42 blieben offen.

## Zwischenspeicherung

Nitro setzt fuer `/**` die Kopfzeilen `cache-control: no-store, private,
max-age=0, must-revalidate`, dazu `cdn-cache-control`,
`cloudflare-cdn-cache-control` und `vary: cookie`.

Der Grund ist ein aufgetretener Fall, kein Vorsichtsprinzip: Ein vorgelagerter
Zwischenspeicher (Cloudflare) hat eine angemeldete Importliste abgelegt und an
Aufrufer ohne Sitzung weitergegeben, nachweisbar an `cf-cache-status: HIT` auf
der Importliste ohne Sitzungscookie. Jede Seite dieser Anwendung zeigt Daten
einer angemeldeten Institution; keine davon darf zwischengespeichert werden.

Ausgenommen sind Dateien ohne Personenbezug: `/_nuxt/**` (ein Jahr, `immutable`,
die Namen tragen einen Hash), `favicon.ico`, `favicon.svg`, `av-efi-logo.svg`
und `robots.txt` (je ein Tag).

Wer einen anderen vorgelagerten Server einsetzt, prueft das nach:

```bash
curl -sI https://<host>/ | grep -i cache
```

## Sicherung

Zu sichern sind zwei Dinge:

* die Datenbank (`pg_dump`) — Importe, Datensaetze, Mappingprofile samt
  Versionsverlauf, Konten;
* das Verzeichnis aus `FILES_PATH` — Originaldateien und erzeugte
  `avefi.v1.json`.

Eines ohne das andere nuetzt wenig: Die Datenbank verweist mit
`imports.storage_path` auf Dateien, und ein Import ohne seine Originaldatei
laesst sich nicht erneut konvertieren.

## Offene Punkte

* **Die laufende Testdatenbank enthaelt eine Tabelle `jobs`**, die in
  `db/schema.sql` nicht vorkommt. Sie stammt aus der PHP-Version, wird von
  dieser Anwendung nicht benutzt und fehlt einer frisch aufgesetzten Datenbank
  zu Recht.
