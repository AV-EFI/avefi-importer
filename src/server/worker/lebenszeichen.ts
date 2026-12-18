/*
 * Lebenszeichen des Workers fuer GET /api/health (#42).
 *
 * Der Worker hat keinen Port. Er schreibt deshalb alle 30 s eine Zeile in
 * `worker_status`, auch waehrend eines langen Auftrags, und prueft hoechstens
 * alle 5 Minuten aus seiner eigenen Sicht:
 *   - den Pruefdienst (`/health`),
 *   - bei eingeschaltetem AUTHORITY_ENABLED je eine kleine Suche bei GND
 *     (lobid), VIAF und Wikidata.
 *
 * Genau diese Sicht fehlte zweimal: bei #39 erreichte der Worker den
 * Pruefdienst nicht, bei #38 kam er nicht ins Netz, waehrend die Suche im
 * Editor (Container `web`) dieselben Namen fand.
 *
 * Ein Fehler beim Schreiben haelt die Arbeit nicht auf. Er steht einmal im Log,
 * die Wiederholung erst wieder, wenn es zwischendurch geklappt hat.
 */
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { Sql } from 'postgres'
import { createFetchJson, type FetchJson } from '../lib/authority/http'
import { gndSearchUrl } from '../lib/authority/gnd'
import { viafSearchUrl } from '../lib/authority/viaf'
import { wikidataSearchUrl } from '../lib/authority/wikidata'
import {
  messe,
  pruefdienstHealth,
  type Erreichbarkeit,
  type NormdatenQuelle,
  type WorkerInfo,
  type WorkerPruefungen
} from '../lib/gesundheit'

export const LEBENSZEICHEN_MS = 30_000
export const PRUEFABSTAND_MS = 5 * 60_000
export const PRUEF_TIMEOUT_MS = 6_000
/** Zeilen beendeter Prozesse bleiben so lange stehen, dann raeumt der Worker sie weg. */
export const AUFBEWAHRUNG_STUNDEN = 24

/** Ein bekannter, eindeutiger Name. Gefragt wird nur, ob die Quelle antwortet. */
export const PROBE_NAME = 'Rainer Werner Fassbinder'

export function probeUrls(name = PROBE_NAME): Record<NormdatenQuelle, string> {
  return {
    gnd: gndSearchUrl(name, 1),
    viaf: viafSearchUrl(name),
    wikidata: wikidataSearchUrl(name, 1)
  }
}

/** Version aus package.json im Arbeitsverzeichnis; im Abbild `worker` liegt sie dort. */
export function workerVersion(cwd = process.cwd()): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

export function workerId(): string {
  return `${hostname()}:${process.pid}`
}

export interface PruefOptionen {
  normdatenEin: boolean
  timeoutMs?: number
  /** Nur fuer Tests. */
  doFetch?: typeof fetch
  /** Nur fuer Tests. */
  fetchJson?: FetchJson
}

/** Prueft Pruefdienst und, wenn eingeschaltet, die Normdatenquellen. Wirft nie. */
export async function pruefeAusWorkerSicht(o: PruefOptionen): Promise<WorkerPruefungen> {
  const timeoutMs = o.timeoutMs ?? PRUEF_TIMEOUT_MS
  const pruefdienst = messe((signal) => pruefdienstHealth(signal, o.doFetch), timeoutMs)
  if (!o.normdatenEin) return { pruefdienst: await pruefdienst, normdatenEin: false, normdaten: null }

  const urls = probeUrls()
  const quellen = Object.keys(urls) as NormdatenQuelle[]
  const ergebnisse = await Promise.all(
    quellen.map((q) =>
      messe((signal) => {
        // Ein Versuch, kein Wiederholen: Gefragt ist, ob die Quelle jetzt antwortet.
        const holen = o.fetchJson ?? createFetchJson({ timeoutMs, retries: 0, signal, fetchImpl: o.doFetch })
        return holen(urls[q])
      }, timeoutMs)
    )
  )
  const normdaten: Partial<Record<NormdatenQuelle, Erreichbarkeit>> = {}
  quellen.forEach((q, i) => { normdaten[q] = ergebnisse[i] })
  return { pruefdienst: await pruefdienst, normdatenEin: true, normdaten }
}

export async function schreibeLebenszeichen(
  sql: Sql,
  id: string,
  gestartet: Date,
  pruefungen: WorkerPruefungen,
  info: WorkerInfo
): Promise<void> {
  await sql`
    INSERT INTO worker_status (worker_id, started_at, seen_at, pruefungen, info)
    VALUES (${id}, ${gestartet}, now(), ${sql.json(pruefungen as never)}, ${sql.json(info as never)})
    ON CONFLICT (worker_id) DO UPDATE
       SET seen_at = now(), pruefungen = EXCLUDED.pruefungen, info = EXCLUDED.info`
}

export async function raeumeAuf(sql: Sql): Promise<void> {
  await sql`
    DELETE FROM worker_status
     WHERE seen_at < now() - make_interval(hours => ${AUFBEWAHRUNG_STUNDEN})`
}

export interface Lebenszeichen {
  /** Einmal schreiben und, falls faellig, pruefen. Fuer Tests und den Start. */
  takt(): Promise<void>
  stop(): Promise<void>
}

export interface LebenszeichenOptionen extends PruefOptionen {
  info: WorkerInfo
  gestartet?: Date
  id?: string
  jetzt?: () => number
  log?: Pick<Console, 'warn' | 'log'>
}

/**
 * Startet das Lebenszeichen. Der erste Takt laeuft sofort, damit /api/health
 * den Worker nicht erst nach 30 s sieht. Die Pruefungen laufen im Hintergrund
 * und ueberlappen sich nicht; geschrieben wird jeweils der letzte Stand.
 */
export function starteLebenszeichen(sql: Sql, o: LebenszeichenOptionen, mitTimer = true): Lebenszeichen {
  const id = o.id ?? workerId()
  const gestartet = o.gestartet ?? new Date()
  const jetzt = o.jetzt ?? Date.now
  const log = o.log ?? console
  let stand: WorkerPruefungen = { pruefdienst: null, normdatenEin: o.normdatenEin, normdaten: null }
  let letztePruefung = -Infinity
  let laufendePruefung: Promise<void> | null = null
  let schreibfehlerGemeldet = false
  let laufenderTakt: Promise<void> | null = null

  function pruefeWennFaellig(): void {
    if (laufendePruefung !== null || jetzt() - letztePruefung < PRUEFABSTAND_MS) return
    letztePruefung = jetzt()
    laufendePruefung = pruefeAusWorkerSicht(o)
      .then(async (neu) => {
        const vorher = stand
        stand = neu
        meldeWechsel(vorher, neu, log)
        await schreiben()
      })
      .finally(() => { laufendePruefung = null })
  }

  async function schreiben(): Promise<void> {
    try {
      await schreibeLebenszeichen(sql, id, gestartet, stand, o.info)
      if (schreibfehlerGemeldet) log.log('[worker] Lebenszeichen wird wieder geschrieben.')
      schreibfehlerGemeldet = false
    } catch (e) {
      if (!schreibfehlerGemeldet) {
        log.warn(`[worker] Lebenszeichen nicht geschrieben: ${e instanceof Error ? e.message : String(e)}`)
        schreibfehlerGemeldet = true
      }
    }
  }

  async function takt(): Promise<void> {
    pruefeWennFaellig()
    await schreiben()
    await raeumeAuf(sql).catch(() => undefined)
  }

  let timer: ReturnType<typeof setInterval> | null = null
  if (mitTimer) {
    laufenderTakt = takt()
    timer = setInterval(() => { laufenderTakt = takt() }, LEBENSZEICHEN_MS)
    // Der Takt allein soll den Prozess nicht am Leben halten.
    timer.unref()
  }

  return {
    async takt() {
      await takt()
      if (laufendePruefung !== null) await laufendePruefung
    },
    async stop() {
      if (timer !== null) clearInterval(timer)
      await laufenderTakt?.catch(() => undefined)
      await laufendePruefung?.catch(() => undefined)
    }
  }
}

/** Schreibt ins Log, wenn sich die Erreichbarkeit aendert. Nicht bei jedem Takt. */
export function meldeWechsel(vorher: WorkerPruefungen, neu: WorkerPruefungen, log: Pick<Console, 'warn' | 'log'>): void {
  const paare: Array<[string, Erreichbarkeit | null | undefined, Erreichbarkeit | null | undefined]> = [
    ['Pruefdienst', vorher.pruefdienst, neu.pruefdienst],
    ['GND', vorher.normdaten?.gnd, neu.normdaten?.gnd],
    ['VIAF', vorher.normdaten?.viaf, neu.normdaten?.viaf],
    ['Wikidata', vorher.normdaten?.wikidata, neu.normdaten?.wikidata]
  ]
  for (const [name, alt, jetzt] of paare) {
    if (jetzt === null || jetzt === undefined) continue
    const altStatus = alt?.status ?? null
    if (altStatus === jetzt.status) continue
    if (jetzt.status === 'fehler') log.warn(`[worker] ${name} aus Sicht des Workers nicht erreichbar (${jetzt.fehler}).`)
    else if (altStatus === 'fehler') log.log(`[worker] ${name} aus Sicht des Workers wieder erreichbar.`)
  }
}
