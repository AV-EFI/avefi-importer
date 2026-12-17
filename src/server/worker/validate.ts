/*
 * Pruefung der erzeugten AVefi-Datensaetze.
 *
 * Geprueft wird nicht hier, sondern im Dienst auf Basis von avefi_validate:
 * derselbe Validator und dieselben Regeln wie `avefi-validate`. Eine eigene
 * Schemapruefung waere eine zweite Wahrheit, die sich vom Original entfernen
 * wuerde, sobald das Schema sich aendert.
 *
 * Der Dienst gibt den Bericht seines Pakets unveraendert zurueck. Diese Datei
 * uebersetzt ihn in die Sprache des Importers: Vertragsdiagnose ->
 * ValidationIssue, Vertragslabel -> Knotennummer und Quellzeile. Der Vertrag
 * selbst bleibt unveraendert; `params` wird nicht umgeschrieben.
 */
import { readFile } from 'node:fs/promises'
import type { IssueSource, ValidationIssue } from '#shared/types/domain'
import type {
  ReportCode,
  ReportDiagnostic,
  ReportEnvelope,
  ReportFile,
  ReportHeader,
  ReportRemoval,
  ReportSchema,
  ReportTool
} from '#shared/types/report.generated'

/**
 * Vertragsfassung, die dieser Importer versteht.
 *
 * Stimmt sie nicht mit `/health` bzw. `report.version` ueberein, wird nichts
 * ausgewertet. Ein stillschweigend fortgeschriebener Vertrag war die Ursache
 * des 500ers, den diese Umstellung behebt.
 */
export const EXPECTED_REPORT_CONTRACT = '2.0'

/** Nur der Importer erzeugt diesen Code; er steht nicht in der Oberflaeche. */
export const IMPORTER_ONLY_CODES = ['validation_unavailable'] as const

/**
 * Gruende, die nur in `removed[]` vorkommen und keine eigene Meldung sind.
 *
 * Die Oberflaeche fuehrt sie nicht als Diagnostic, deshalb braucht sie keinen
 * Satz. Sie zaehlen aber als entfernt und damit als nicht gueltig.
 */
export const REMOVAL_ONLY_CODES: ReadonlySet<ReportCode> = new Set(['record.invalid'])

/**
 * Herkunft je Vertragscode.
 *
 * Die Einteilung ist eine Entscheidung dieser Anwendung, keine Angabe des
 * Vertrags. `schema` sind Pruefungen des Verbunds, `crossref` gilt ueber den
 * ganzen Bestand. Neue Codes muessen hier bewusst eingeordnet werden;
 * tests/pruefung/berichtscodes.test.ts haelt die Schluessel gegen die
 * eingecheckte Oberflaeche.
 */
export const REPORT_SOURCES: Readonly<Record<Exclude<ReportCode, 'record.invalid'>, IssueSource>> = {
  'access_status.removed_without_pid': 'schema',
  'analytic.referenced_by_manifestation': 'crossref',
  'analytic.without_parent': 'crossref',
  'date.invalid': 'schema',
  'date.period_order': 'schema',
  'field.too_long': 'schema',
  'file.invalid_json': 'schema',
  'file.unreadable': 'schema',
  'identifier.duplicate': 'crossref',
  'internal.error': 'schema',
  'issuer.placeholder': 'schema',
  'name.empty': 'schema',
  'record.dangling': 'crossref',
  'record.depends_on_invalid': 'crossref',
  'record.missing_identifier': 'schema',
  'record.unparseable': 'schema',
  'reference.cycle': 'crossref',
  'reference.pruned': 'crossref',
  'reference.unresolved': 'crossref',
  'schema.violation': 'schema',
  'title.primary_type': 'schema',
  'value.normalised': 'schema'
}

/** Vertragsdiagnose plus die Praesentationsangaben des Dienstes. */
type ContractDiagnostic = ReportDiagnostic & { display?: Record<string, unknown> }

/** Ein Vertragsbericht mit den optionalen Praesentationsfeldern. */
type ContractFile = Omit<ReportFile, 'diagnostics'> & { diagnostics: ContractDiagnostic[] }

export interface ReportOptions {
  /**
   * Quellzeile je Knoten, 1-basiert. Index 0 gehoert zu Knotennummer 1.
   * Fehlt der Eintrag, bleibt `row` leer; das ist bei Editor und Vorschau
   * richtig, weil es dort keine Quelldatei gibt.
   */
  rows?: ReadonlyArray<number | null | undefined>
}

/** Ein entferntes Vertragsobjekt, auf Knotennummer abgebildet. */
export interface MappedRemoval {
  record: number | null
  label: string
  reason: string
  because: string | null
}

/** Das Ergebnis, das Konvertierung, Editor und Vorschau gemeinsam lesen. */
export interface ReportOutcome {
  ok: boolean
  checked: number
  valid: number
  issues: ValidationIssue[]
  removed: MappedRemoval[]
  counts: ReportFile['counts'] | null
  reportContract: string | null
  schema: ReportSchema | null
  tool: ReportTool | null
  unavailable: string | null
  /**
   * Dieselbe Ursache als Code mit Bausteinen, damit die Oberflaeche den Satz in
   * ihrer Sprache bildet (#10, Oberflaechenpruefung 01.12.2026). `unavailable`
   * bleibt der technische Wortlaut fuer Log und „Wortlaut des Pruefwerkzeugs“.
   */
  unavailableReason: Unerreichbar | null
}

/**
 * Warum die Pruefung nicht stattfand.
 *
 * `http`: Der Dienst antwortete, aber mit einem Fehlerstatus. Das ist etwas
 * anderes als „nicht erreichbar“ und wird deshalb auch anders gesagt.
 */
export type UnerreichbarCode = 'http' | 'timeout' | 'network' | 'contract' | 'nofile' | 'other'

export interface Unerreichbar {
  code: UnerreichbarCode
  params: Record<string, string | number>
}

/** Fehlerantwort des Dienstes, damit sie nicht als Netzfehler durchgeht. */
export class PruefdienstHttpFehler extends Error {
  constructor(readonly status: number) {
    super(`The validation service answered with HTTP ${status}`)
    this.name = 'PruefdienstHttpFehler'
  }
}

/** Adresse des Pruefdienstes. Gehoert ins Log des Betreibers, nicht in den Pruefbericht. */
export function baseUrl(): string {
  return (process.env.VALIDATE_URL || 'http://validate:8000').replace(/\/+$/, '')
}

/**
 * Lesbare Namen fuer die Fehlercodes, die Node bei Netzfehlern liefert.
 *
 * Anlass ist #39 (03.11.2026): Im Pruefbericht stand nur „fetch failed". So
 * meldet Node jeden Netzfehler; der eigentliche Grund steckt in `error.cause`
 * und ging bis dahin verloren. Ob der Name nicht aufloest oder der Port zu ist,
 * entscheidet aber, wo der Betreiber suchen muss.
 */
const NETZFEHLER: Readonly<Record<string, string>> = {
  ENOTFOUND: 'host name of the service could not be resolved',
  EAI_AGAIN: 'name resolution failed temporarily',
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  ETIMEDOUT: 'connecting took too long',
  UND_ERR_CONNECT_TIMEOUT: 'connecting took too long',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable'
}

interface MitUrsache { name?: string; message?: string; cause?: { code?: unknown; message?: unknown } }

/**
 * Ursache eines gescheiterten Aufrufs, fuer den Pruefbericht.
 *
 * Bewusst ohne Adresse: Interne Hostnamen gehoeren dem Betreiber, er findet sie
 * in der Logzeile von {@link meldeUnerreichbar}. Die Fehlerart genuegt der
 * Nutzerin, um den Fehler zu melden.
 */
export function netzUrsache(e: unknown, timeoutMs: number): Unerreichbar {
  if (e instanceof PruefdienstHttpFehler) return { code: 'http', params: { status: e.status } }
  const fehler = (typeof e === 'object' && e !== null ? e : {}) as MitUrsache
  if (fehler.name === 'AbortError' || fehler.name === 'TimeoutError') {
    return { code: 'timeout', params: { seconds: Math.round(timeoutMs / 1000) } }
  }
  const code = typeof fehler.cause?.code === 'string' ? fehler.cause.code : null
  if (code !== null) return { code: 'network', params: { code } }
  return { code: 'other', params: { detail: e instanceof Error ? e.message : String(e) } }
}

/**
 * Technischer Wortlaut einer Ursache, englisch wie die uebrigen Pruefwerkzeuge.
 * Er steht im Log und unter „Wortlaut des Pruefwerkzeugs“; den Satz fuer die
 * Nutzerin bildet die Oberflaeche aus Code und Bausteinen.
 */
export function ursacheText(u: Unerreichbar): string {
  switch (u.code) {
    case 'http':
      return `The validation service answered with HTTP ${u.params['status']}`
    case 'timeout':
      return `Timeout: no answer after ${u.params['seconds']} s`
    case 'network': {
      const code = String(u.params['code'])
      const text = NETZFEHLER[code]
      return text === undefined
        ? `Connecting to the validation service failed (${code})`
        : `Connecting to the validation service failed: ${text} (${code})`
    }
    case 'contract':
      return `The validation service speaks report contract ${u.params['got']}, expected ${u.params['expected']}`
    case 'nofile':
      return 'The validation service returned no file report'
    default:
      return String(u.params['detail'] ?? '')
  }
}

export function netzGrund(e: unknown, timeoutMs: number): string {
  return ursacheText(netzUrsache(e, timeoutMs))
}

/** Logzeile fuer den Betreiber, mit Adresse und der rohen Meldung von Node. */
export function meldeUnerreichbar(pfad: string, grund: string, e: unknown): void {
  const roh = (typeof e === 'object' && e !== null ? (e as MitUrsache).cause?.message : undefined)
  const zusatz = typeof roh === 'string' && roh !== '' ? ` [${roh}]` : ''
  console.warn(`[pruefung] ${baseUrl()}${pfad}: ${grund}${zusatz}`)
}

/** Erreichbarkeit des Pruefdienstes, fuer die Startmeldung des Workers. */
export async function pruefdienstStatus(
  timeoutMs = 5_000
): Promise<{ erreichbar: true; version: string | null } | { erreichbar: false; grund: string; roh: string | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${baseUrl()}/health`, { signal: controller.signal })
    if (!res.ok) return { erreichbar: false, grund: ursacheText({ code: 'http', params: { status: res.status } }), roh: null }
    const body = (await res.json().catch(() => ({}))) as { schema?: { version?: string | null } }
    return { erreichbar: true, version: body.schema?.version ?? null }
  } catch (e) {
    const roh = (typeof e === 'object' && e !== null ? (e as MitUrsache).cause?.message : undefined)
    return { erreichbar: false, grund: netzGrund(e, timeoutMs), roh: typeof roh === 'string' ? roh : null }
  } finally {
    clearTimeout(timer)
  }
}

/** Schemainformation des Dienstes, fuer den Bericht und die Profilkennung. */
export async function schemaInfo(
  timeoutMs = 10_000
): Promise<{ version: string | null; source: string | null; sha256: string | null; package: string | null } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${baseUrl()}/health`, { signal: controller.signal })
    if (!res.ok) return null
    const body = (await res.json()) as { schema?: Partial<ReportSchema> }
    return {
      version: body.schema?.version ?? null,
      source: body.schema?.source ?? null,
      sha256: body.schema?.sha256 ?? null,
      package: body.schema?.package ?? null
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------------------------------------ Abbildung */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Klassenname aus einer Kategorie, wie ihn ``record_label`` verwendet.
 *
 * ``avefi:WorkVariant`` und die URI-Form des Schemas ergeben beide
 * ``WorkVariant``.
 */
function className(category: unknown): string | null {
  if (typeof category !== 'string' || category === '') return null
  const tail = category.replace(/\/+$/, '').split('/').pop() ?? category
  const name = tail.split(':').pop() ?? tail
  return name === '' ? null : name
}

/**
 * Nachbildung von ``avefi_validate.record_label``.
 *
 * ``Type.identifier`` mit der ersten nicht-leeren Kennung, sonst ``Type``.
 * Der Vertrag dokumentiert diese Form; ein Test haelt sie gegen die Werte
 * des gepinnten Pakets.
 */
export function recordLabel(record: Record<string, unknown>): string | null {
  const name = className(record['category'])
  if (name === null) return null
  const identifiers = record['has_identifier']
  if (Array.isArray(identifiers)) {
    for (const identifier of identifiers) {
      if (!isRecord(identifier)) continue
      const id = identifier['id']
      if (typeof id === 'string' && id !== '') return `${name}.${id}`
    }
  }
  return name
}

interface LabelIndex {
  byLabel: Map<string, number[]>
  byClass: Map<string, number[]>
}

/** Knotennummern je Vertragslabel, aus demselben Dokument, das geprueft wurde. */
function labelIndex(document: string): LabelIndex {
  const byLabel = new Map<string, number[]>()
  const byClass = new Map<string, number[]>()
  const add = (map: Map<string, number[]>, key: string, index: number): void => {
    const list = map.get(key)
    if (list === undefined) map.set(key, [index])
    else list.push(index)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(document)
  } catch {
    return { byLabel, byClass }
  }
  const nodes = Array.isArray(parsed) ? parsed : [parsed]
  nodes.forEach((node, position) => {
    if (!isRecord(node)) return
    const index = position + 1
    add(byLabel, `item[${position}]`, index)
    const name = className(node['category'])
    if (name !== null) add(byClass, name, index)
    const label = recordLabel(node)
    if (label !== null) add(byLabel, label, index)
  })
  return { byLabel, byClass }
}

/** Knotennummern zu einem Vertragslabel. */
function indicesFor(index: LabelIndex, label: string | null): number[] {
  if (label === null) return []
  const positional = /^item\[(\d+)\]$/.exec(label)
  if (positional !== null) return [Number(positional[1]) + 1]
  return index.byLabel.get(label) ?? index.byClass.get(label) ?? []
}

/**
 * Schemafeld aus einem RFC-6901-Pointer.
 *
 * Zahlen sind Positionen in Listen, keine Feldnamen. Aus
 * ``/has_event/0/has_date`` wird ``has_event.has_date``.
 */
export function pointerToField(pointer: string | null): string | undefined {
  if (pointer === null || pointer === '') return undefined
  const parts = pointer
    .replace(/^\//, '')
    .split('/')
    .filter((part) => part !== '')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
  const fields = parts.filter((part) => !/^\d+$/.test(part))
  return fields.length === 0 ? undefined : fields.join('.')
}

function sourceForCode(code: string): IssueSource {
  return REPORT_SOURCES[code as keyof typeof REPORT_SOURCES] ?? 'schema'
}

function textValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value
  if (typeof value === 'number') return String(value)
  return undefined
}

/** Die Werte, die die Oberflaeche neben dem Satz als „Wert" zeigt. */
function issueValue(diagnostic: ContractDiagnostic): string | undefined {
  const display = diagnostic.display ?? {}
  // `reference` vor `identifier`: Bei `reference.pruned` ist `identifier` der
  // Datensatz selbst und `reference` das gestrichene Ziel; bei
  // `analytic.referenced_by_manifestation` zeigt `reference` auf das Werk.
  // Angezeigt werden soll jeweils das Ziel, nicht der Traeger.
  return textValue(display['value'])
    ?? textValue(diagnostic.params?.['value'])
    ?? textValue(diagnostic.params?.['date'])
    ?? textValue(diagnostic.params?.['reference'])
    ?? textValue(diagnostic.params?.['identifier'])
    ?? textValue(diagnostic.params?.['found'])
}

function toIssue(
  diagnostic: ContractDiagnostic,
  record: number | undefined,
  row: number | undefined
): ValidationIssue {
  const pointer = typeof diagnostic.pointer === 'string' ? diagnostic.pointer : undefined
  const targetField = pointerToField(pointer ?? null)
  const value = issueValue(diagnostic)
  const display = diagnostic.display
  return {
    severity: diagnostic.severity,
    source: sourceForCode(diagnostic.code),
    code: diagnostic.code,
    message: diagnostic.message,
    detail: diagnostic.message,
    params: diagnostic.params ?? {},
    ...(pointer !== undefined ? { pointer } : {}),
    ...(targetField !== undefined ? { targetField } : {}),
    ...(record !== undefined ? { record } : {}),
    ...(row !== undefined ? { row } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(display !== undefined ? { display } : {})
  }
}

function mapDiagnostics(
  file: ContractFile,
  index: LabelIndex,
  options: ReportOptions
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const diagnostic of file.diagnostics) {
    const records = indicesFor(index, diagnostic.record)
    if (records.length === 0) {
      issues.push(toIssue(diagnostic, undefined, undefined))
      continue
    }
    // Eine Kennung kann mehrfach vorkommen; dann sind alle Traeger betroffen.
    for (const record of records) {
      issues.push(toIssue(diagnostic, record, options.rows?.[record - 1] ?? undefined))
    }
  }
  return issues
}

function mapRemovals(file: ContractFile, index: LabelIndex): MappedRemoval[] {
  const removals: MappedRemoval[] = []
  for (const removal of file.removed) {
    const records = indicesFor(index, removal.record)
    if (records.length === 0) {
      removals.push({
        record: null, label: removal.record, reason: removal.reason, because: removal.because
      })
      continue
    }
    for (const record of records) {
      removals.push({
        record, label: removal.record, reason: removal.reason, because: removal.because
      })
    }
  }
  return removals
}

function emptyOutcome(): ReportOutcome {
  return {
    ok: true,
    checked: 0,
    valid: 0,
    issues: [],
    removed: [],
    counts: null,
    reportContract: null,
    schema: null,
    tool: null,
    unavailable: null,
    unavailableReason: null
  }
}

function unavailableOutcome(ursache: Unerreichbar): ReportOutcome {
  const grund = ursacheText(ursache)
  return {
    ...emptyOutcome(),
    ok: false,
    unavailable: grund,
    unavailableReason: ursache,
    issues: [{
      severity: 'warning',
      source: 'schema',
      code: 'validation_unavailable',
      params: { kind: 'report', reason: ursache.code, ...ursache.params },
      detail: grund,
      message: `Die Pruefung gegen das AVefi-Schema war nicht moeglich. Es wurde nichts ausgewertet. Ursache: ${grund}.`
    }]
  }
}

/** Vertragsdiagnosen in ValidationIssues und Zaehlwerte uebersetzen. */
function interpret(envelope: ReportEnvelope, document: string, options: ReportOptions): ReportOutcome {
  const version = envelope?.report?.version
  if (version !== EXPECTED_REPORT_CONTRACT) {
    return unavailableOutcome({
      code: 'contract',
      params: { got: String(version ?? 'unknown'), expected: EXPECTED_REPORT_CONTRACT }
    })
  }
  const file = envelope.files?.[0] as ContractFile | undefined
  if (file === undefined) {
    return unavailableOutcome({ code: 'nofile', params: {} })
  }

  const index = labelIndex(document)
  const issues = mapDiagnostics(file, index, options)
  const removed = mapRemovals(file, index)
  const beanstandet = new Set<number>()
  for (const issue of issues) {
    if (issue.severity === 'error' && issue.record !== undefined) beanstandet.add(issue.record)
  }
  for (const removal of removed) {
    if (removal.record !== null) beanstandet.add(removal.record)
  }

  const checked = file.counts?.initial ?? 0
  const counts = file.counts ?? null
  return {
    ok: file.passed,
    checked,
    valid: Math.max(0, checked - beanstandet.size),
    issues,
    removed,
    counts,
    reportContract: version,
    schema: envelope.schema ?? null,
    tool: envelope.tool ?? null,
    unavailable: null,
    unavailableReason: null
  }
}

async function postReport(document: string, timeoutMs: number): Promise<ReportEnvelope> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${baseUrl()}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: document,
      signal: controller.signal
    })
    if (!res.ok) throw new PruefdienstHttpFehler(res.status)
    return (await res.json()) as ReportEnvelope
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ein geschlossenes Dokument pruefen: Editor und Vorschau.
 *
 * Uebergeben wird das JSON, das auch gespeichert wuerde. Der Dienst sieht den
 * ganzen Bestand und damit auch die Regeln ueber mehrere Saetze.
 */
export async function reportDocument(
  document: string,
  timeoutMs = 120_000,
  options: ReportOptions = {}
): Promise<ReportOutcome> {
  if (document.trim() === '') return emptyOutcome()
  try {
    return interpret(await postReport(document, timeoutMs), document, options)
  } catch (e) {
    const ursache = netzUrsache(e, timeoutMs)
    meldeUnerreichbar('/report', ursacheText(ursache), e)
    return unavailableOutcome(ursache)
  }
}

/** Die ausgelieferte Datei pruefen: genau das, was die Institution weitergibt. */
export async function reportFile(
  path: string,
  timeoutMs = 120_000,
  options: ReportOptions = {}
): Promise<ReportOutcome> {
  let document: string
  try {
    document = await readFile(path, 'utf8')
  } catch (e) {
    return unavailableOutcome({ code: 'other', params: { detail: e instanceof Error ? e.message : String(e) } })
  }
  return reportDocument(document, timeoutMs, options)
}

/** Der Code, den der Dienst fuer einen nicht ladbaren Satz vergibt. */
const LOAD_FAILURE_CODE = 'record.unparseable'

/**
 * Die eigene Pflichtfeldmeldung deckt diesen Ladefehler bereits ab.
 *
 * Ein Werk ohne Werkart oder Haupttitel meldet die Vollstaendigkeitspruefung
 * genauer. Der Vertrag meldet denselben Fall als ``record.unparseable`` mit
 * ``params.errors``; doppelt soll er nicht in der Liste stehen.
 */
export function unterdruecktPflichtmeldung(
  issue: ValidationIssue,
  pflichtGemeldet: ReadonlySet<number>
): boolean {
  if (issue.code !== LOAD_FAILURE_CODE || issue.record === undefined) return false
  if (!pflichtGemeldet.has(issue.record)) return false
  const errors = issue.params?.['errors']
  if (!Array.isArray(errors)) return false
  return errors.some((error) => {
    if (!isRecord(error) || error['type'] !== 'missing') return false
    const loc = error['loc']
    if (!Array.isArray(loc)) return false
    const last = loc[loc.length - 1]
    return last === 'type' || last === 'has_primary_title'
  })
}

export type { ReportHeader }
