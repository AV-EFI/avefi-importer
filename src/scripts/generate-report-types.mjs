// Erzeugt shared/types/report.generated.ts aus der eingecheckten Oberflaeche.
//
// Die Oberflaeche (tests/pruefung/contract-surface.json) stammt aus
// avefi_validate.report_surface() des gepinnten Commits. Sie nennt die
// Schluessel, Codes, Params, Pointerformen und Schweregrade des Berichts.
// Dieses Skript macht daraus die TS-Vertragsnamen; die Werttypen der
// Skalare stehen hier, weil die Oberflaeche nur Namen kennt.
//
// Aufruf aus src/:
//   node scripts/generate-report-types.mjs
//
// Nicht von Hand bearbeiten. tests/pruefung/berichtscodes.test.ts prueft,
// dass die erzeugte Datei zum eingecheckten JSON passt.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const surfacePath = fileURLToPath(new URL('../tests/pruefung/contract-surface.json', import.meta.url))
const outputPath = fileURLToPath(new URL('../shared/types/report.generated.ts', import.meta.url))

const surface = JSON.parse(readFileSync(surfacePath, 'utf8'))

/** Werttypen der Bloecke. Ein neuer Schluessel ohne Eintrag bricht den Bau. */
const BLOCK_TYPES = {
  counts: {
    dependants: 'number',
    initial: 'number',
    invalid: 'number',
    remaining: 'number'
  },
  diagnostic: {
    code: 'ReportCode',
    message: 'string',
    params: 'Record<string, unknown>',
    pointer: 'string | null',
    record: 'string | null',
    severity: 'ReportSeverity'
  },
  file: {
    counts: 'ReportCounts',
    diagnostics: 'ReportDiagnostic[]',
    passed: 'boolean',
    path: 'string',
    removed: 'ReportRemoval[]',
    rewritten: 'boolean',
    sha256: 'string | null'
  },
  removal: {
    because: 'string | null',
    reason: 'ReportCode',
    record: 'string'
  },
  report: {
    version: 'string'
  },
  schema: {
    id: 'string | null',
    metamodel_version: 'string | null',
    package: 'string | null',
    sha256: 'string',
    source: 'string',
    version: 'string | null'
  },
  tool: {
    name: 'string',
    package: 'string | null'
  }
}

const BLOCK_NAMES = {
  counts: 'ReportCounts',
  diagnostic: 'ReportDiagnostic',
  file: 'ReportFile',
  removal: 'ReportRemoval',
  report: 'ReportHeader',
  schema: 'ReportSchema',
  tool: 'ReportTool'
}

function quote(value) {
  return JSON.stringify(value)
}

function stringUnion(name, values) {
  return `export const ${name} = [\n${values.map((v) => `  ${quote(v)}`).join(',\n')}\n] as const\n`
}

function record(name, entries) {
  const body = Object.entries(entries)
    .map(([key, value]) => `  ${quote(key)}: ${JSON.stringify(value)}`)
    .join(',\n')
  return `export const ${name}: Readonly<Record<ReportCode, readonly string[]>> = {\n${body}\n}\n`
}

function blockInterface(block) {
  const keys = surface.blocks[block]
  const types = BLOCK_TYPES[block]
  if (!arraysEqual(keys, Object.keys(types).sort())) {
    throw new Error(
      `Block ${block}: Oberflaeche ${keys.join(', ')} und Typen ${Object.keys(types).sort().join(', ')} weichen ab.`
    )
  }
  const lines = Object.keys(types)
    .sort()
    .map((key) => `  ${key}: ${types[key]}`)
  return `export interface ${BLOCK_NAMES[block]} {\n${lines.join('\n')}\n}\n`
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

const blocks = ['counts', 'diagnostic', 'file', 'removal', 'report', 'schema', 'tool']
for (const block of blocks) {
  if (surface.blocks[block] === undefined) throw new Error(`Block ${block} fehlt in der Oberflaeche.`)
}

const envelopes = surface.keys
const envelopeInterface = `export interface ReportEnvelope {\n${envelopes
  .map((key) => {
    const type = {
      files: 'ReportFile[]',
      passed: 'boolean',
      report: 'ReportHeader',
      schema: 'ReportSchema',
      tool: 'ReportTool'
    }[key]
    if (type === undefined) throw new Error(`Umschlagsschluessel ${key} hat keinen Typ.`)
    return `  ${key}: ${type}`
  })
  .join('\n')}\n}\n`

const resultInterface = `/** Der gelesene Bericht: Umschlag plus erster Dateibericht. */
export interface ReportResult {
  tool: ReportTool
  report: ReportHeader
  schema: ReportSchema
  file: ReportFile
  passed: boolean
}
`

const output = `/*
 * GENERIERT von scripts/generate-report-types.mjs.
 *
 * Quelle: tests/pruefung/contract-surface.json aus
 * avefi_validate.report_surface() des gepinnten Commits. Nicht von Hand
 * bearbeiten; nach einem Wechsel des Pins beide Dateien neu erzeugen.
 */

${stringUnion('REPORT_CODES', surface.codes)}
${stringUnion('REPORT_SEVERITIES', surface.severities)}
${stringUnion('REPORT_ENVELOPE_KEYS', envelopes)}

export type ReportCode = (typeof REPORT_CODES)[number]
export type ReportSeverity = (typeof REPORT_SEVERITIES)[number]
export type ReportEnvelopeKey = (typeof REPORT_ENVELOPE_KEYS)[number]

${record('REPORT_PARAMS', surface.params)}
${record('REPORT_POINTERS', surface.pointers)}

${blocks.map(blockInterface).join('\n')}
${envelopeInterface}
${resultInterface}`

writeFileSync(outputPath, output)
console.log(`geschrieben: ${outputPath}`)
