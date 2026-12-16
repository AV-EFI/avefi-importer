/*
 * Auftrag "worker/convert" — Konverter laden, Datensaetze erzeugen,
 * avefi.v1.json schreiben und einen Pruefbericht ablegen.
 *
 * Geprueft wird die ausgelieferte Datei, nicht ein Zwischenstand: Der Bericht
 * soll etwas ueber das aussagen, was die Institution weitergibt.
 *
 * Alles laeuft im Datenstrom. Datensaetze werden gebuendelt geschrieben und die
 * Ausgabedatei waechst mit. Geprueft wird sie danach in einem Zug: Der
 * Pruefdienst braucht den ganzen Bestand, weil Eindeutigkeit, Verweise und die
 * Streichung ungueltiger Saetze Regeln ueber die ganze Lieferung sind. Eine
 * buendelweise Pruefung waere dort nicht strenger, sondern falsch.
 */
import type { Sql } from 'postgres'
import type { ResolvedAuthorities } from '../../lib/authority/index'
import {
  authorityEnabledFromEnv, authorityLimitFromEnv, authorityServices, resolveForMapping
} from '../../lib/authority/index'
import { loadSchemaModel } from '../../lib/schema'
import { AvefiWriter, avefiPath, copyAsAvefi, tableFile } from '../../lib/storage'
import {
  findImport, findMappingProfileById, setCounts, setReport, setRunConfig, setStatus,
  type ExtendedImportReport
} from '../../lib/imports'
import { deleteRecordsOfImport, insertRecords, type NewRecord } from '../../lib/records'
import { makeConverter } from '../../lib/converters/factory'
import { AVEFI_JSON_KEY } from '../../lib/converters/avefiJson'
import { profileIdFromKey } from '../../lib/converters/profileTable'
import { buildFromInternal } from '../../lib/converters/avefi'
import { analyzeParse, diagnosticsToIssues } from '../../lib/converters/parseDiagnostics'
import { IssueCollector, type AvefiNode } from '../../lib/converters/types'
import { reportFile, unterdruecktPflichtmeldung } from '../validate'
import { BERICHTSTEXT, completenessIssues, pflichtfeldZuHinweis } from '../../lib/mapping/index'
import { AuftragsFehler } from '../../lib/auftragsfehler'

/** So viele Datensaetze gehen in einem Rutsch in die Datenbank. */
const INSERT_BATCH = 200

/**
 * Nach dieser Zeit bricht das Nachschlagen ab. Ein haengender Normdatendienst
 * darf keinen Import blockieren; was fehlt, wird gemeldet und der Import laeuft
 * ohne die betroffenen IDs weiter.
 */
const AUTHORITY_TIMEOUT_MS = 15 * 60 * 1000

export async function run(sql: Sql, payload: Record<string, unknown>): Promise<void> {
  const startedAt = new Date().toISOString()
  const importId = String(payload.import_id ?? '')
  const record = importId !== '' ? await findImport(sql, importId) : null
  if (record === null) throw new Error('Import nicht gefunden.')

  const key = String(payload.converter_key ?? '')
  if (key === '') throw new Error('Es wurde kein Konverter angegeben.')

  const profileId = profileIdFromKey(key)
  const profile = profileId !== null ? await findMappingProfileById(sql, profileId) : null
  if (profileId !== null && profile === null) {
    throw new AuftragsFehler('profile_missing', { id: profileId },
      `Das Mappingprofil #${profileId} ist nicht mehr vorhanden.`)
  }

  // Dasselbe Schema, mit dem der Editor rechnet. Ohne es sind Wertelisten leer
  // und die Pruefung der Normdatenquellen greift nicht — der Export saehe dann
  // anders aus als die Vorschau.
  const schema = await loadSchemaModel()

  // Normdaten und Laenderabgleich haengen HIER ein. Vorher rechnete der
  // Konvertierungsweg ohne Nachschlagedienste: Der country-Konverter liess
  // "DE" stehen, und keine einzige gefundene ID kam im Export an.
  let authority: ResolvedAuthorities | null = null
  const converter = makeConverter(key, {
    baseFormat: record.base_format,
    delimiter: record.delimiter as never,
    profile,
    services: { schema, ...authorityServices() },
    prepareAuthorities: async (requests) => {
      authority = await resolveForMapping(requests, {
        sql,
        schema,
        signal: AbortSignal.timeout(AUTHORITY_TIMEOUT_MS),
        onWarn: (m) => console.warn(`[convert] Normdaten: ${m}`)
      })
      return { schema, ...authorityServices(authority) }
    }
  })
  if (converter === null) throw new AuftragsFehler('converter_missing', { key }, `Fuer „${key}“ gibt es keinen Konverter.`)

  const path = await tableFile(record.id)
  if (path === null) throw new AuftragsFehler('original_missing', {}, 'Die Originaldatei fehlt.')

  const isNative = key === AVEFI_JSON_KEY

  // Wiederholbar: vorhandene Datensaetze dieses Imports entfernen.
  await deleteRecordsOfImport(sql, record.id)

  const issues = new IssueCollector(500)
  const writer = isNative ? null : await AvefiWriter.open(record.id)

  let recordCount = 0
  let rowErrors = 0
  let nodeCount = 0
  let validationUnavailable: string | null = null

  let pendingRecords: NewRecord[] = []

  /**
   * Quellzeile je geschriebenem Knoten, 0-basiert. Der Pruefdienst nennt
   * Befunde zum Knoten n; darueber findet die Meldung zur Zeile der
   * Quelldatei zurueck. Ohne Quelldatei (nativ) bleibt der Eintrag leer.
   */
  const nodeRows: Array<number | undefined> = []

  /*
   * Werke, zu denen die eigene Pflichtfeldpruefung schon etwas gesagt hat.
   * Der Pruefdienst laedt die Saetze wie avefi-validate und meldet ein fehlendes
   * `type` oder `has_primary_title` ein zweites Mal, als `record.unparseable`.
   * Die eigene Meldung sagt dasselbe genauer, also bleibt nur sie stehen.
   */
  const pflichtGemeldet = new Set<number>()

  const flushRecords = async (): Promise<void> => {
    if (pendingRecords.length === 0) return
    await insertRecords(sql, record.id, pendingRecords)
    pendingRecords = []
  }

  try {
    for await (const converted of converter.convert(path)) {
      recordCount++
      let nodes: AvefiNode[]
      let source
      // Eine Zeile zaehlt hoechstens einmal als fehlerhaft, egal aus wie vielen
      // Quellen Beanstandungen zu ihr kommen.
      let zeileFehlerhaft = false

      if (converted.kind === 'canonical') {
        source = converted.source
        nodes = [
          ...(Object.keys(converted.canonical.work).length > 0 ? [converted.canonical.work] : []),
          ...converted.canonical.manifestations,
          ...converted.canonical.items
        ]
        issues.addAll(converted.issues)
        if (converted.issues?.some((i) => i.severity === 'error')) zeileFehlerhaft = true
        pendingRecords.push({
          work: converted.canonical.work,
          manifestations: converted.canonical.manifestations,
          items: converted.canonical.items,
          source
        })
      } else {
        source = converted.record.source
        const built = buildFromInternal(converted.record, baseId(record.id, recordCount), recordCount)
        issues.addAll(converted.issues)
        issues.addAll(built.issues)
        if (built.issues.some((i) => i.severity === 'error')) zeileFehlerhaft = true
        nodes = built.nodes
        const [work, ...rest] = built.nodes
        pendingRecords.push({
          work: work ?? {},
          manifestations: rest.filter((n) => n.category === 'avefi:Manifestation'),
          items: rest.filter((n) => n.category === 'avefi:Item'),
          source
        })
      }

      let werkKnoten: number | undefined
      if (writer !== null) {
        await writer.write(nodes)
        for (const node of nodes) {
          nodeCount++
          if (werkKnoten === undefined) werkKnoten = nodeCount
          nodeRows.push(source.row)
        }
      }

      /*
       * Pflichtangaben am fertigen Datensatz.
       *
       * Vorgeschichte: Ein Datensatz ohne Titel ging als "keine
       * Beanstandungen" durch, waehrend die Plakette daneben rot war und die
       * Belegungsstatistik "Haupttitel 0 von N" zeigte (Luca Wollny,
       * 10.09.2026). Nachgeprueft gegen den laufenden Dienst kam ein Werk ohne
       * jeden Titel mit ok=true zurueck, und daraus wurde geschlossen, das
       * Schema verlange den Haupttitel nicht — die Meldung galt seither als
       * unsere eigene Regel und trug `source: 'completeness'`.
       *
       * Der Schluss war falsch. Elias Oltmanns am 14.09. in #20:
       * `has_primary_title` und `type` sind am WorkVariant verpflichtend; die
       * Pflicht entsteht ueber ein geerbtes Attribut mit ueberschriebener
       * Eigenschaft, und die TypeScript-Abbildung des Schemas verliert sie
       * dabei. Das ok=true kam also von einer luckenhaften Pruefung und nicht
       * von einer Erlaubnis des Schemas.
       *
       * Deshalb tragen Beanstandungen zu einem Pflichtfeld jetzt
       * `source: 'schema'` — es sind Regeln des Verbunds. Was darueber
       * hinausgeht, bleibt `source: 'completeness'`.
       */
      const kanon = pendingRecords[pendingRecords.length - 1]
      if (kanon !== undefined) {
        for (const hinweis of completenessIssues(kanon)) {
          if (hinweis.level !== 'error') continue
          issues.add({
            severity: 'error',
            source: pflichtfeldZuHinweis(hinweis.code) !== undefined ? 'schema' : 'completeness',
            code: hinweis.code,
            message: BERICHTSTEXT[hinweis.code] ?? hinweis.text,
            ...(source.row !== undefined ? { row: source.row } : {}),
            ...(werkKnoten !== undefined ? { record: werkKnoten } : {})
          })
          if (werkKnoten !== undefined) pflichtGemeldet.add(werkKnoten)
          zeileFehlerhaft = true
        }
      }

      if (zeileFehlerhaft) rowErrors++

      if (pendingRecords.length >= INSERT_BATCH) await flushRecords()
    }
  } catch (e) {
    issues.add({
      severity: 'error',
      code: 'read_failed',
      // Mit Code waehlt die Oberflaeche den Satz in ihrer Sprache (#10). Als
      // Wortlaut bleibt dann nur, was das Werkzeug selbst sagt (etwa der
      // Fehler von JSON.parse), nicht noch einmal unser deutscher Satz.
      ...(e instanceof AuftragsFehler
        ? { params: { kind: e.code, ...e.params }, ...(e.params['detail'] !== undefined ? { detail: String(e.params['detail']) } : {}) }
        : { detail: e instanceof Error ? e.message : String(e) }),
      message: `Die Datei konnte nicht vollstaendig gelesen werden: ${e instanceof Error ? e.message : String(e)}`
    })
  }

  await flushRecords()

  let outputSize = 0
  if (writer !== null) {
    const closed = await writer.close()
    outputSize = closed.size
    nodeCount = closed.nodes
  } else {
    outputSize = await copyAsAvefi(record.id, path)
    // Die native Datei wurde nicht umgebaut; geprueft wird trotzdem, was
    // ausgeliefert wird.
    const { avefiNodesOf } = await import('../../lib/converters/avefiJson')
    const { readFile } = await import('node:fs/promises')
    const nodes = avefiNodesOf(JSON.parse(await readFile(path, 'utf8')))
    nodeCount = nodes.length
  }

  /*
   * Die ausgelieferte Datei in einem Zug pruefen. Der Dienst kennt den ganzen
   * Bestand, also auch Eindeutigkeit, Verweise, Zyklen und die Streichung
   * abhaengiger Saetze. Das Ergebnis ist der Bericht des Pruefdienstes.
   */
  const outcome = await reportFile(avefiPath(record.id), 120_000, { rows: nodeRows })
  if (outcome.unavailable !== null) validationUnavailable = outcome.unavailable

  /** Knoten mit Fehler oder Streichung. Grundlage der Zaehlung "gueltig". */
  const fehlerhaft = new Set<number>()
  /** Nur gestrichene Knoten, fuer die Gegenprobe gegen `counts`. */
  const gestrichen = new Set<number>()
  for (const issue of outcome.issues) {
    // Die eigene Pflichtfeldmeldung deckt diesen Ladefehler bereits ab.
    if (unterdruecktPflichtmeldung(issue, pflichtGemeldet)) continue
    issues.add(issue)
    if (issue.severity === 'error' && issue.record !== undefined) fehlerhaft.add(issue.record)
  }
  for (const removed of outcome.removed) {
    if (removed.record !== null) {
      fehlerhaft.add(removed.record)
      gestrichen.add(removed.record)
    }
  }
  // Eigene Regeln, die das Schema nicht ausdrueckt, zaehlen ebenfalls.
  for (const knoten of pflichtGemeldet) fehlerhaft.add(knoten)

  const checked = outcome.checked
  const valid = Math.max(0, checked - fehlerhaft.size)

  // Gegenprobe gegen die Zaehlwerte des Vertrags. Weicht die Zahl der
  // zugeordneten Streichungen ab, ist die Zuordnung der Labels falsch — dann
  // ist der Bericht irrefuehrend, auch wenn er formal stimmt. Nicht gegen
  // `fehlerhaft` pruefen: Ein nicht ladbarer Satz bleibt im Bestand und traegt
  // keine Streichung.
  if (outcome.counts !== null) {
    const erwartet = outcome.counts.invalid + outcome.counts.dependants
    if (gestrichen.size !== erwartet) {
      console.warn(
        `[convert] ${record.filename}: ${gestrichen.size} zugeordnete Streichungen, ` +
          `der Vertrag zaehlt ${erwartet} (invalid ${outcome.counts.invalid} + ` +
          `dependants ${outcome.counts.dependants}).`
      )
    }
  }

  if (recordCount === 0 && issues.count === 0) {
    issues.add({
      severity: 'error',
      code: 'no_records',
      message: 'Es wurden keine verwertbaren Datensaetze gefunden — die Datei ist womoeglich leer oder anders aufgebaut als angenommen.'
    })
  }

  // Bei null Datensaetzen zusaetzlich eine zeilengenaue Diagnose: Warum ging nichts?
  let parseDetail: unknown = null
  if (recordCount === 0) {
    const diagnostics = await analyzeParse(path, record.base_format)
    parseDetail = diagnostics
    for (const issue of diagnosticsToIssues(diagnostics)) issues.add(issue)
  }

  // Was beim Nachschlagen auffiel, gehoert in den Bericht: mehrdeutige Namen,
  // nicht erreichbare Dienste, erreichte Obergrenze.
  const resolvedAuthority: ResolvedAuthorities | null = authority
  if (resolvedAuthority !== null) issues.addAll(resolvedAuthority.issues)

  const schemaVersion = outcome.schema?.version ?? null
  const invalid = Math.max(0, checked - valid)
  const report: ExtendedImportReport = {
    stage: 'convert',
    converter: key,
    mapping: typeof converter.report === 'function' ? converter.report() : null,
    ...(schemaVersion !== null ? { schemaVersion } : {}),
    ...(outcome.schema?.package != null ? { validatorPackage: outcome.schema.package } : {}),
    ...(outcome.reportContract != null ? { reportContract: outcome.reportContract } : {}),
    ...(outcome.schema?.sha256 != null ? { schemaSha256: outcome.schema.sha256 } : {}),
    startedAt,
    finishedAt: new Date().toISOString(),
    issues: issues.all(),
    summary: {
      records: recordCount,
      avefiRecords: nodeCount,
      valid,
      invalid,
      rowErrors
    }
  }
  if (parseDetail !== null) report.parseDetail = parseDetail
  if (resolvedAuthority !== null) {
    report.authority = {
      enabled: authorityEnabledFromEnv(),
      limit: authorityLimitFromEnv(),
      ...resolvedAuthority.stats
    }
  }

  await setReport(sql, record.id, report)
  await setCounts(sql, record.id, recordCount, rowErrors)

  // Womit dieses Ergebnis entstanden ist. Erst damit laesst sich spaeter sagen,
  // ob es noch zum heutigen Stand passt — die Profilversion allein reicht
  // nicht, weil auch Schemaversion, Trennzeichen und Normdateneinstellungen ins
  // Ergebnis eingehen.
  await setRunConfig(sql, record.id, {
    profileId: profile?.id ?? null,
    profileVersion: profile?.version ?? null,
    profileFormatVersion: profile?.mapping_json?.profileFormatVersion != null
      ? String(profile.mapping_json.profileFormatVersion)
      : null,
    avefiSchemaVersion: schemaVersion,
    delimiter: record.delimiter,
    authorityEnabled: authorityEnabledFromEnv(),
    authorityLimit: authorityLimitFromEnv(),
    at: new Date().toISOString()
  })

  await setStatus(sql, record.id, recordCount > 0 ? 'converted' : 'error')

  const validationNote = validationUnavailable === null ? '' : ' · Pruefung nicht moeglich'
  const authorityNote = resolvedAuthority === null
    ? ''
    : ` · Normdaten ${resolvedAuthority.stats.resolved}/${resolvedAuthority.stats.requested}`
      + ` (${resolvedAuthority.stats.fromCache} aus dem Zwischenspeicher)`
  console.log(
    `[convert] ${record.filename}: ${recordCount} Datensatz/-saetze, ${nodeCount} AVefi-Knoten, ` +
      `${invalid} mit Befund${validationNote}${authorityNote} → avefi.v1.json (${outputSize} Byte)`
  )
}

function baseId(importId: string, index: number): string {
  return `${importId.slice(0, 8)}_r${index}`
}
