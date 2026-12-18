/*
 * Zustand des Importers fuer GET /api/health (#42).
 *
 * Anlass waren #38 und #39: Einmal war der Pruefdienst vom Worker aus nicht
 * erreichbar, einmal kam der Worker nicht ins Netz zu lobid, VIAF und Wikidata.
 * Beides liess sich von aussen nur mit Muehe erkennen, weil Weboberflaeche und
 * Worker keinen Gesundheitsendpunkt hatten und der Worker keinen Port hat.
 *
 * Die Antwort hat zwei Stufen:
 *   oeffentlich   nur Zustaende (ok, fehler, aus) und die letzte Worker-Meldung.
 *                 Keine Versionen, Adressen oder Fehlertexte.
 *   mit Token     dazu Versionen, Worker im Detail, Warteschlange, Konfiguration.
 *                 Das Token steht in HEALTH_TOKEN; ohne die Variable gibt es nur
 *                 die oeffentliche Stufe.
 *
 * HTTP 503, wenn Datenbank, Pruefdienst (aus Sicht von web) oder Worker
 * ausfallen. Sind nur Normdatenquellen nicht erreichbar, bleibt es bei 200 mit
 * `status: "eingeschraenkt"`: Externe Dienste sind kein Ausfall des Importers.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Sql } from 'postgres'
import { baseUrl, netzUrsache, PruefdienstHttpFehler } from '../worker/validate'
import { AuthorityHttpError } from './authority/http'

/** Ab diesem Alter der letzten Worker-Meldung gilt der Worker als ausgefallen. */
export const WORKER_STILL_SEKUNDEN = 120

/** Zeitlimit je Pruefung im Endpunkt. Ein Monitor wartet nicht ewig. */
export const ENDPUNKT_TIMEOUT_MS = 3_000

export type Zustand = 'ok' | 'fehler'
export type NormdatenZustand = 'ok' | 'fehler' | 'aus' | 'unbekannt'
export type Gesamtzustand = 'ok' | 'eingeschraenkt' | 'fehler'
export type NormdatenQuelle = 'gnd' | 'viaf' | 'wikidata'
export const NORMDATEN_QUELLEN: readonly NormdatenQuelle[] = ['gnd', 'viaf', 'wikidata']

/** Ergebnis einer Erreichbarkeitspruefung. `fehler` ist ein Code, kein Satz. */
export interface Erreichbarkeit {
  status: Zustand
  geprueft: string
  dauerMs: number
  fehler: string | null
}

/** Was der Worker aus seiner Sicht erreicht. Steht in worker_status.pruefungen. */
export interface WorkerPruefungen {
  pruefdienst: Erreichbarkeit | null
  normdatenEin: boolean
  normdaten: Partial<Record<NormdatenQuelle, Erreichbarkeit>> | null
}

/** Feste Angaben des Worker-Prozesses. Steht in worker_status.info. */
export interface WorkerInfo {
  version: string | null
  commit: string | null
  node: string
  maxUptimeSekunden: number | null
  authorityLimit: number
}

/** Die juengste Zeile aus worker_status, wie der Endpunkt sie braucht. */
export interface WorkerZeile {
  started_at: string
  seen_at: string
  alter_s: number
  aktiv: number
  pruefungen: Partial<WorkerPruefungen> | null
  info: Partial<WorkerInfo> | null
}

export interface Warteschlange {
  wartend: number
  laufend: number
  aeltesterWartenderSeit: string | null
  fehlgeschlagen24h: number
}

/* ------------------------------------------------------------ Fehlercodes */

/**
 * Kurzer Code fuer einen gescheiterten Aufruf: `timeout`, `http 503`,
 * `network ECONNREFUSED` oder `other`. Kein Text, keine Adresse.
 */
export function fehlerCode(e: unknown, timeoutMs: number): string {
  if (e instanceof AuthorityHttpError) return e.status > 0 ? `http ${e.status}` : 'other'
  if (e instanceof PruefdienstHttpFehler) return `http ${e.status}`
  const u = netzUrsache(e, timeoutMs)
  switch (u.code) {
    case 'http': return `http ${u.params['status']}`
    case 'timeout': return 'timeout'
    case 'network': return `network ${u.params['code']}`
    default: return 'other'
  }
}

/** Fuehrt eine Pruefung aus und misst sie. Wirft nie. */
export async function messe(
  pruefung: (signal: AbortSignal) => Promise<unknown>,
  timeoutMs: number,
  jetzt: () => number = Date.now
): Promise<Erreichbarkeit> {
  const start = jetzt()
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    await pruefung(signal)
    return { status: 'ok', geprueft: new Date(start).toISOString(), dauerMs: jetzt() - start, fehler: null }
  } catch (e) {
    return { status: 'fehler', geprueft: new Date(start).toISOString(), dauerMs: jetzt() - start, fehler: fehlerCode(e, timeoutMs) }
  }
}

/* ------------------------------------------------------------ Pruefdienst */

/**
 * Fragt `/health` des Pruefdienstes. Gibt bei Erfolg die Schemafassung zurueck.
 * Ein Fehlerstatus wirft PruefdienstHttpFehler, damit er nicht als Netzfehler
 * durchgeht.
 */
export async function pruefdienstHealth(
  signal: AbortSignal,
  doFetch: typeof fetch = fetch
): Promise<string | null> {
  const res = await doFetch(`${baseUrl()}/health`, { signal })
  if (!res.ok) throw new PruefdienstHttpFehler(res.status)
  const body = (await res.json().catch(() => ({}))) as { schema?: { version?: string | null } }
  return body.schema?.version ?? null
}

/* ------------------------------------------------------------ Bewertung */

/** Zustand des Workers aus seiner juengsten Zeile. */
export function workerZustand(zeile: WorkerZeile | null): Zustand {
  if (zeile === null) return 'fehler'
  return Number.isFinite(zeile.alter_s) && zeile.alter_s <= WORKER_STILL_SEKUNDEN ? 'ok' : 'fehler'
}

/**
 * Normdaten aus Sicht des Workers. Ohne lebenden Worker weiss niemand, ob er
 * ins Netz kommt: `unbekannt`. Hat er noch nicht geprueft, ebenso.
 */
export function normdatenZustand(zeile: WorkerZeile | null): NormdatenZustand {
  if (zeile === null || workerZustand(zeile) === 'fehler') return 'unbekannt'
  const p = zeile.pruefungen ?? {}
  if (p.normdatenEin !== true) return 'aus'
  const quellen = p.normdaten
  if (quellen === null || quellen === undefined) return 'unbekannt'
  const werte = NORMDATEN_QUELLEN.map((q) => quellen[q]).filter((e): e is Erreichbarkeit => e !== undefined)
  if (werte.length === 0) return 'unbekannt'
  return werte.some((e) => e.status !== 'ok') ? 'fehler' : 'ok'
}

export interface Teilzustaende {
  db: Zustand
  pruefdienst: Zustand
  worker: Zustand
  normdaten: NormdatenZustand
}

/** Gesamtzustand und HTTP-Status. */
export function bewerte(t: Teilzustaende): { status: Gesamtzustand; http: 200 | 503 } {
  if (t.db === 'fehler' || t.pruefdienst === 'fehler' || t.worker === 'fehler') return { status: 'fehler', http: 503 }
  if (t.normdaten === 'fehler') return { status: 'eingeschraenkt', http: 200 }
  return { status: 'ok', http: 200 }
}

/* ------------------------------------------------------------ Token */

export type TokenErgebnis = 'aus' | 'fehlt' | 'falsch' | 'ok'

/** Token aus `Authorization: Bearer …` oder `?token=…`. Der Kopf hat Vorrang. */
export function tokenAusAnfrage(authorization: string | undefined, query: unknown): string | null {
  const kopf = (authorization ?? '').trim()
  if (/^bearer\s+/i.test(kopf)) {
    const wert = kopf.replace(/^bearer\s+/i, '').trim()
    if (wert !== '') return wert
  }
  if (typeof query === 'string' && query !== '') return query
  if (Array.isArray(query) && typeof query[0] === 'string' && query[0] !== '') return query[0]
  return null
}

/**
 * Vergleicht mit fester Laufzeit. Gehasht wird vorher, damit auch die Laenge
 * nichts verraet. Ist HEALTH_TOKEN leer, gibt es keine Detailstufe.
 */
export function pruefeToken(gegeben: string | null, erwartet: string | undefined): TokenErgebnis {
  const soll = (erwartet ?? '').trim()
  if (soll === '') return 'aus'
  if (gegeben === null) return 'fehlt'
  const a = createHash('sha256').update(gegeben, 'utf8').digest()
  const b = createHash('sha256').update(soll, 'utf8').digest()
  return timingSafeEqual(a, b) ? 'ok' : 'falsch'
}

/* ------------------------------------------------------------ Hilfen */

/** Adresse ohne Benutzer, Passwort, Anfrage und Anker. */
export function adresseOhneZugang(adresse: string): string {
  try {
    const u = new URL(adresse)
    u.username = ''
    u.password = ''
    u.search = ''
    u.hash = ''
    return u.toString().replace(/\/+$/, '')
  } catch {
    return '(keine gueltige Adresse)'
  }
}

/** Versprechen mit Zeitlimit, fuer Datenbankabfragen. */
export function mitZeitlimit<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const ablauf = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Zeitlimit'), { name: 'TimeoutError' })), ms)
  })
  return Promise.race([p, ablauf]).finally(() => clearTimeout(timer))
}

function zahl(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function zeit(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v.toISOString()
  const t = Date.parse(String(v))
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/* ------------------------------------------------------------ Abfragen */

/** Juengste Worker-Zeile, dazu die Zahl der Worker mit frischer Meldung. */
export async function leseWorker(sql: Sql): Promise<WorkerZeile | null> {
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT started_at, seen_at, pruefungen, info,
           EXTRACT(EPOCH FROM (now() - seen_at))::float8 AS alter_s,
           (SELECT count(*)::int FROM worker_status
             WHERE seen_at > now() - make_interval(secs => ${WORKER_STILL_SEKUNDEN})) AS aktiv
      FROM worker_status
     ORDER BY seen_at DESC
     LIMIT 1`
  const r = rows[0]
  if (r === undefined) return null
  return {
    started_at: zeit(r['started_at']) ?? '',
    seen_at: zeit(r['seen_at']) ?? '',
    alter_s: zahl(r['alter_s']),
    aktiv: zahl(r['aktiv']),
    pruefungen: (r['pruefungen'] ?? null) as WorkerZeile['pruefungen'],
    info: (r['info'] ?? null) as WorkerZeile['info']
  }
}

export async function leseWarteschlange(sql: Sql): Promise<Warteschlange> {
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT count(*) FILTER (WHERE status = 'queued')::int  AS wartend,
           count(*) FILTER (WHERE status = 'running')::int AS laufend,
           min(run_at) FILTER (WHERE status = 'queued' AND run_at <= now()) AS aeltester,
           count(*) FILTER (WHERE status = 'failed'
                              AND finished_at > now() - interval '24 hours')::int AS fehlgeschlagen
      FROM worker_jobs`
  const r = rows[0] ?? {}
  return {
    wartend: zahl(r['wartend']),
    laufend: zahl(r['laufend']),
    aeltesterWartenderSeit: zeit(r['aeltester']),
    fehlgeschlagen24h: zahl(r['fehlgeschlagen'])
  }
}

/* ------------------------------------------------------------ Antwort */

export interface Umgebung {
  appVersion: string | null
  appCommit: string | null
  node: string
  berichtsvertrag: string
  normdatenWeb: boolean
  authorityLimit: number
  validateUrl: string
  demoSchutz: boolean
}

export interface Erhebung {
  db: Erreichbarkeit
  pruefdienst: Erreichbarkeit
  pruefdienstSchema: string | null
  worker: WorkerZeile | null
  warteschlange: Warteschlange | null
}

/** Die oeffentliche Stufe: nur Zustaende. */
export function oeffentlicheAntwort(e: Erhebung) {
  const teile: Teilzustaende = {
    db: e.db.status,
    pruefdienst: e.pruefdienst.status,
    worker: workerZustand(e.worker),
    normdaten: normdatenZustand(e.worker)
  }
  const { status, http } = bewerte(teile)
  return {
    http,
    body: {
      status,
      db: teile.db,
      pruefdienst: teile.pruefdienst,
      worker: { status: teile.worker, letzteMeldung: e.worker?.seen_at || null },
      normdaten: teile.normdaten
    }
  }
}

/** Die Detailstufe: oeffentliche Antwort plus Versionen, Worker, Warteschlange, Konfiguration. */
export function detailAntwort(e: Erhebung, u: Umgebung) {
  const { http, body } = oeffentlicheAntwort(e)
  const w = e.worker
  const p = w?.pruefungen ?? {}
  const i = w?.info ?? {}
  const gestartet = w?.started_at || null
  const laufzeit = gestartet !== null && w !== null
    ? Math.max(0, Math.round((Date.parse(w.seen_at) - Date.parse(gestartet)) / 1000 + w.alter_s))
    : null
  return {
    http,
    body: {
      ...body,
      db: { status: e.db.status, dauerMs: e.db.dauerMs, fehler: e.db.fehler },
      pruefdienst: { status: e.pruefdienst.status, dauerMs: e.pruefdienst.dauerMs, fehler: e.pruefdienst.fehler },
      worker: {
        ...body.worker,
        aktiv: w?.aktiv ?? 0,
        gestartet,
        laufzeitSekunden: laufzeit,
        version: i.version ?? null,
        commit: i.commit ?? null,
        pruefdienst: p.pruefdienst ?? null,
        normdaten: p.normdatenEin === true ? (p.normdaten ?? null) : null
      },
      version: {
        app: u.appVersion,
        commit: u.appCommit,
        node: u.node,
        berichtsvertrag: u.berichtsvertrag,
        pruefdienstSchema: e.pruefdienstSchema
      },
      warteschlange: e.warteschlange,
      konfiguration: {
        normdatenWeb: u.normdatenWeb,
        normdatenWorker: w === null ? null : p.normdatenEin === true,
        authorityLimit: u.authorityLimit,
        authorityLimitWorker: i.authorityLimit ?? null,
        workerMaxUptimeSekunden: i.maxUptimeSekunden ?? null,
        validateUrl: adresseOhneZugang(u.validateUrl),
        demoSchutz: u.demoSchutz
      }
    }
  }
}

/**
 * Erhebt alles, was die Antwort braucht. Wirft nie: Jede Teilpruefung scheitert
 * fuer sich und wird als `fehler` gemeldet.
 */
export async function erhebe(
  sql: Sql,
  optionen: { detail: boolean; timeoutMs?: number; doFetch?: typeof fetch }
): Promise<Erhebung> {
  const timeoutMs = optionen.timeoutMs ?? ENDPUNKT_TIMEOUT_MS
  let pruefdienstSchema: string | null = null
  const [db, pruefdienst] = await Promise.all([
    messe(() => mitZeitlimit(sql`SELECT 1`.then(() => undefined), timeoutMs), timeoutMs),
    messe(async (signal) => {
      pruefdienstSchema = await pruefdienstHealth(signal, optionen.doFetch)
    }, timeoutMs)
  ])
  let worker: WorkerZeile | null = null
  let warteschlange: Warteschlange | null = null
  if (db.status === 'ok') {
    // Fehlt die Tabelle noch (Schema nicht angewandt), gilt der Worker als
    // ausgefallen. Das ist richtig: Ein Worker hat sie beim Start angelegt.
    worker = await mitZeitlimit(leseWorker(sql), timeoutMs).catch(() => null)
    if (optionen.detail) warteschlange = await mitZeitlimit(leseWarteschlange(sql), timeoutMs).catch(() => null)
  }
  return { db, pruefdienst, pruefdienstSchema, worker, warteschlange }
}
