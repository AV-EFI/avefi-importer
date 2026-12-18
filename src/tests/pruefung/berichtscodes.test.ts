/*
 * Der Berichtsvertrag als Waechter.
 *
 * Die eingecheckte Oberflaeche (`contract-surface.json`) stammt aus
 * `avefi_validate.report_surface()` des gepinnten Commits. Aus ihr entstehen
 * `shared/types/report.generated.ts` und alle hier geprueften Aussagen:
 *
 *  - die erzeugten Typen stimmen noch mit der Oberflaeche ueberein,
 *  - jeder Diagnosecode ist genau einer Herkunft zugeordnet,
 *  - jeder Diagnosecode hat in beiden Sprachen einen Satz,
 *  - kein Satz verwendet einen Platzhalter, den der Vertrag nicht liefert,
 *  - Saetze fuer bereits gespeicherte Berichte bleiben erhalten.
 *
 * Der Vertrag nennt Formen, nicht Bedeutung. Deshalb bleiben `source`,
 * `display`, `targetField` und die Einordnung als Streichungsgrund lokal — aber
 * jede neue Vertragsform muss hier bewusst auftauchen.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BRAUCHT_BAUSTEINE } from '../../shared/meldungscodes'
import { REMOVAL_ONLY_CODES, REPORT_SOURCES } from '../../server/worker/validate'
import {
  REPORT_CODES,
  REPORT_ENVELOPE_KEYS,
  REPORT_PARAMS,
  REPORT_POINTERS,
  REPORT_SEVERITIES
} from '../../shared/types/report.generated'

interface Surface {
  blocks: Record<string, string[]>
  codes: string[]
  keys: string[]
  params: Record<string, string[]>
  pointers: Record<string, string[]>
  severities: string[]
}

const surface = JSON.parse(readFileSync('tests/pruefung/contract-surface.json', 'utf8')) as Surface

function bereich(sprache: string, name: string): Record<string, string> {
  const doc = JSON.parse(readFileSync(`i18n/locales/${sprache}/imports.json`, 'utf8')) as {
    imports: Record<string, Record<string, string>>
  }
  return doc.imports[name] ?? {}
}

/** `schema__enum` und `schema.violation` gehoeren beide zu einem Code. */
const norm = (code: string): string => code.replace(/[.-]/g, '_')
const basis = (key: string): string => key.split('__')[0]!

/**
 * Praesentationsangaben, die der Dienst neben `params` zu `schema.violation`
 * liefert. Sie sind bewusst nicht Teil des Vertrags; nur ihre Namen sind hier
 * festgelegt, damit der Satzbau sie verwenden darf.
 */
const DISPLAY_KEYS = ['allowed', 'expected', 'extra', 'field', 'kind', 'limit', 'missing', 'value']

/**
 * Codes, die nur noch in bereits gespeicherten Berichten stehen. Ihre Saetze
 * werden nicht geloescht, damit alte Berichte lesbar bleiben.
 */
const LEGACY = new Set([
  'analytic_parent_without_items',
  'authority_in_name',
  'dangling_reference',
  'hint_noPrimaryTitle',
  'hint_noWorkType',
  'identifier_not_unique',
  'issues_truncated',
  'item_without_manifestation',
  'mapping_failed',
  'missing_identifier',
  'missing_title',
  'model_invalid',
  'no_header',
  'no_items_associated',
  'no_records',
  'no_usable_sheet',
  'read_failed',
  'rule_date',
  'rule_empty_name',
  'rule_field_limit',
  'rule_invalid_value',
  'rule_period',
  'rule_removed_without_pid',
  'rule_title_type',
  'rules_unavailable',
  'schema',
  'unmapped_field',
  'validation_unavailable',
  'workbook_format_unsupported',
  'workbook_unreadable'
])

/** Varianten fuer Meldungen, die der Importer selbst unter einem Vertragscode erzeugt. */
const IMPORTER_VARIANTEN: Readonly<Record<string, readonly string[]>> = {
  identifier_duplicate__item: ['id', 'zeile'],
  identifier_duplicate__manifestation: ['id', 'zeile']
}

/** Bausteine, die `useMeldungstext` beim Sammelsatz selbst anhaengt. */
const SAMMEL = new Set(['beispiele', 'betrifft', 'zeilen'])

const DIAGNOSE = REPORT_CODES.filter((code) => !REMOVAL_ONLY_CODES.has(code))

describe('Oberflaeche', () => {
  it('stimmt mit der eingecheckten Oberflaeche ueberein', () => {
    expect([...REPORT_CODES]).toEqual(surface.codes)
    expect([...REPORT_SEVERITIES]).toEqual(surface.severities)
    expect([...REPORT_ENVELOPE_KEYS]).toEqual(surface.keys)
    expect(REPORT_PARAMS).toEqual(surface.params)
    expect(REPORT_POINTERS).toEqual(surface.pointers)
  })

  it('ordnet jeden Diagnosecode genau einer Herkunft zu', () => {
    expect(Object.keys(REPORT_SOURCES).sort()).toEqual([...DIAGNOSE].sort())
  })

  it('fuehrt nur Streichungsgruende ohne Meldung', () => {
    expect([...REMOVAL_ONLY_CODES]).toEqual(['record.invalid'])
  })
})

describe('Saetze', () => {
  for (const sprache of ['de', 'en']) {
    it(`hat zu jedem Diagnosecode einen Satz (${sprache})`, () => {
      const vorhanden = Object.keys(bereich(sprache, 'issueText'))
      const fehlend = DIAGNOSE.filter((code) => !vorhanden.some((key) => basis(key) === norm(code)))
      expect(fehlend, `ohne Satz in ${sprache}/imports.json › issueText`).toEqual([])
    })

    it(`verwendet nur Platzhalter, die der Vertrag liefert (${sprache})`, () => {
      const texte = bereich(sprache, 'issueText')
      const vertrag = new Set(REPORT_CODES.map(norm))
      const fehler: string[] = []
      for (const [key, satz] of Object.entries(texte)) {
        const grund = basis(key)
        if (!vertrag.has(grund)) continue
        const code = REPORT_CODES.find((c) => norm(c) === grund)
        if (code === undefined) continue
        const erlaubt = new Set(REPORT_PARAMS[code])
        // `schema.violation` traegt im Vertrag nur keyword/expected; Feld,
        // Wert und Grenze liest der Dienst aus dem Dokument.
        if (code === 'schema.violation') for (const name of DISPLAY_KEYS) erlaubt.add(name)
        // Den Sammelsatz baut der IssueCollector, nicht der Dienst: Er ersetzt
        // die Kennung durch die Zahl `n` (types.ts, SAMMELSATZ).
        if (key.endsWith('__sammel')) erlaubt.add('n')
        // Der Importer prueft Kennungen schon beim Lesen der Tabelle selbst
        // (profileTable.ts) und meldet das unter demselben Code, mit `kind`
        // item oder manifestation und eigenen Bausteinen. Ohne eigene Variante
        // griff seit dem Vertrag 1.1 der Satz des Dienstes, und die Kennung
        // blieb leer: „Die Kennung  ist nicht eindeutig“ (Vorabpruefung #10).
        if (IMPORTER_VARIANTEN[key] !== undefined) for (const name of IMPORTER_VARIANTEN[key]!) erlaubt.add(name)
        for (const match of satz.matchAll(/\{(\w+)\}/g)) {
          if (!erlaubt.has(match[1]!)) fehler.push(`${key}: {${match[1]}}`)
        }
      }
      expect(fehler).toEqual([])
    })

    it(`hat keinen Satz ohne Code (${sprache})`, () => {
      const vertrag = new Set(REPORT_CODES.map(norm))
      const verwaist = Object.keys(bereich(sprache, 'issueText'))
        .map(basis)
        .filter((code) => !vertrag.has(code) && !LEGACY.has(code) && !SAMMEL.has(code))
      expect(verwaist, `verwaist in ${sprache}`).toEqual([])
    })
  }

  it('behaelt Saetze fuer bereits gespeicherte Berichte', () => {
    const erwartet = [
      'dangling_reference', 'identifier_not_unique', 'missing_title', 'model_invalid',
      'no_items_associated', 'rule_date', 'rule_period', 'schema'
    ]
    for (const sprache of ['de', 'en']) {
      const texte = bereich(sprache, 'issueText')
      expect(
        erwartet.filter((code) => !Object.keys(texte).some((key) => basis(key) === code)),
        `in ${sprache}`
      ).toEqual([])
    }
  })

  it('kennt nur Codes als „braucht Bausteine", die es gibt', () => {
    const bekannt = new Set([...REPORT_CODES.map(norm), ...LEGACY, norm('merge.conflict')])
    expect([...BRAUCHT_BAUSTEINE].filter((code) => !bekannt.has(norm(code)))).toEqual([])
  })
})
