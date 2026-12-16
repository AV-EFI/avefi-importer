/*
 * GENERIERT von scripts/generate-report-types.mjs.
 *
 * Quelle: tests/pruefung/contract-surface.json aus
 * avefi_validate.report_surface() des gepinnten Commits. Nicht von Hand
 * bearbeiten; nach einem Wechsel des Pins beide Dateien neu erzeugen.
 */

export const REPORT_CODES = [
  "access_status.removed_without_pid",
  "analytic.referenced_by_manifestation",
  "analytic.without_parent",
  "date.invalid",
  "date.period_order",
  "field.too_long",
  "file.invalid_json",
  "file.unreadable",
  "identifier.duplicate",
  "internal.error",
  "issuer.placeholder",
  "name.empty",
  "record.dangling",
  "record.depends_on_invalid",
  "record.invalid",
  "record.missing_identifier",
  "record.unparseable",
  "reference.cycle",
  "reference.pruned",
  "reference.unresolved",
  "schema.violation",
  "title.primary_type",
  "value.normalised"
] as const

export const REPORT_SEVERITIES = [
  "error",
  "info",
  "warning"
] as const

export const REPORT_ENVELOPE_KEYS = [
  "files",
  "passed",
  "report",
  "schema",
  "tool"
] as const


export type ReportCode = (typeof REPORT_CODES)[number]
export type ReportSeverity = (typeof REPORT_SEVERITIES)[number]
export type ReportEnvelopeKey = (typeof REPORT_ENVELOPE_KEYS)[number]

export const REPORT_PARAMS: Readonly<Record<ReportCode, readonly string[]>> = {
  "access_status.removed_without_pid": ["status"],
  "analytic.referenced_by_manifestation": ["identifier","reference"],
  "analytic.without_parent": ["identifier","parent"],
  "date.invalid": ["date"],
  "date.period_order": ["date","end","start"],
  "field.too_long": ["field","length","limit"],
  "file.invalid_json": [],
  "file.unreadable": [],
  "identifier.duplicate": ["identifier"],
  "internal.error": [],
  "issuer.placeholder": ["issuer_id"],
  "name.empty": [],
  "record.dangling": ["category","identifier"],
  "record.depends_on_invalid": ["category","identifier","referrers"],
  "record.invalid": [],
  "record.missing_identifier": [],
  "record.unparseable": ["errors","index"],
  "reference.cycle": ["members","relations"],
  "reference.pruned": ["attribute","identifier","reference"],
  "reference.unresolved": ["reference"],
  "schema.violation": ["expected","keyword"],
  "title.primary_type": ["allowed","found"],
  "value.normalised": ["after","before","rule"]
}

export const REPORT_POINTERS: Readonly<Record<ReportCode, readonly string[]>> = {
  "access_status.removed_without_pid": ["/has_access_status"],
  "analytic.referenced_by_manifestation": ["/is_manifestation_of"],
  "analytic.without_parent": ["/is_part_of"],
  "date.invalid": ["/has_event/*/has_date"],
  "date.period_order": ["/has_event/*/has_date"],
  "field.too_long": ["/has_primary_title/has_name"],
  "file.invalid_json": [],
  "file.unreadable": [],
  "identifier.duplicate": ["/has_identifier"],
  "internal.error": [],
  "issuer.placeholder": ["/described_by"],
  "name.empty": [],
  "record.dangling": ["<none>"],
  "record.depends_on_invalid": ["<none>"],
  "record.invalid": [],
  "record.missing_identifier": ["/has_identifier"],
  "record.unparseable": ["<none>"],
  "reference.cycle": ["/is_derivative_of","/is_part_of","/is_variant_of"],
  "reference.pruned": ["/is_manifestation_of","/is_part_of","/is_variant_of"],
  "reference.unresolved": ["<none>"],
  "schema.violation": ["/described_by/*/has_source_key/*","/has_alternative_title/*/has_name","/has_duration","/has_event/*","/has_identifier/*","/has_primary_title/has_name","/is_manifestation_of/*"],
  "title.primary_type": ["/has_primary_title/type"],
  "value.normalised": ["/has_duration/has_value","/has_event/*/has_date","/same_as/*/id"]
}


export interface ReportCounts {
  dependants: number
  initial: number
  invalid: number
  remaining: number
}

export interface ReportDiagnostic {
  code: ReportCode
  message: string
  params: Record<string, unknown>
  pointer: string | null
  record: string | null
  severity: ReportSeverity
}

export interface ReportFile {
  counts: ReportCounts
  diagnostics: ReportDiagnostic[]
  passed: boolean
  path: string
  removed: ReportRemoval[]
  rewritten: boolean
  sha256: string | null
}

export interface ReportRemoval {
  because: string | null
  reason: ReportCode
  record: string
}

export interface ReportHeader {
  version: string
}

export interface ReportSchema {
  id: string | null
  metamodel_version: string | null
  package: string | null
  sha256: string
  source: string
  version: string | null
}

export interface ReportTool {
  name: string
  package: string | null
}

export interface ReportEnvelope {
  files: ReportFile[]
  passed: boolean
  report: ReportHeader
  schema: ReportSchema
  tool: ReportTool
}

/** Der gelesene Bericht: Umschlag plus erster Dateibericht. */
export interface ReportResult {
  tool: ReportTool
  report: ReportHeader
  schema: ReportSchema
  file: ReportFile
  passed: boolean
}
