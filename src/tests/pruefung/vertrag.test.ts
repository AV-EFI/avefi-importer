/*
 * Der Weg vom Vertrag in die Sprache des Importers.
 *
 * Der Pruefdienst liefert einen Bericht nach dem Berichtsvertrag und identifiziert
 * Datensaetze nur ueber ihr Label (`WorkVariant.w1`, `Manifestation.m1`,
 * `item[3]`). Der Importer braucht Knotennummer und Quellzeile. Diese Datei
 * prueft die Uebersetzung: genau ein Aufruf fuer die ganze Lieferung, ein
 * Label darf mehrere Traeger haben, Streichungen zaehlen mit, und ein fremder
 * Vertrag wird nicht interpretiert.
 *
 * Die Formen stammen aus dem Vertrag; erfunden wird hier nichts. Der Dienst
 * selbst wird durch eine Attrappe ersetzt, damit die Zuordnung ohne Python
 * laeuft. Die echten Formen prueft `validate/test_service.py`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EXPECTED_REPORT_CONTRACT,
  pointerToField,
  recordLabel,
  reportDocument
} from '../../server/worker/validate'

const LOCAL = 'avefi:LocalResource'
const kennung = (id: string) => ({ category: LOCAL, id })
const work = (id: string): Record<string, unknown> => ({
  category: 'avefi:WorkVariant',
  type: 'Monographic',
  has_primary_title: { type: 'PreferredTitle', has_name: 'Die Bruecke' },
  has_identifier: [kennung(id)]
})
const manifestation = (id: string, workId: string): Record<string, unknown> => ({
  category: 'avefi:Manifestation',
  has_primary_title: { type: 'TitleProper', has_name: 'Die Bruecke' },
  is_manifestation_of: [kennung(workId)],
  has_identifier: [kennung(id)]
})
const item = (id: string, manifestationId: string): Record<string, unknown> => ({
  category: 'avefi:Item',
  has_primary_title: { type: 'TitleProper', has_name: 'Die Bruecke' },
  is_item_of: kennung(manifestationId),
  has_identifier: [kennung(id)]
})

interface Aufruf { pfad: string; body: string }

/** Eine Antwort des Dienstes, wie sie der Vertrag beschreibt. */
function bericht(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: { name: 'avefi-validate', package: '0.7.0' },
    report: { version: EXPECTED_REPORT_CONTRACT },
    schema: {
      id: 'https://example.invalid/avefi', metamodel_version: '1', package: '0.7.0',
      sha256: 'a'.repeat(64), source: 'schema', version: '0.7.0'
    },
    files: [{
      path: 'avefi.v1.json',
      passed: false,
      rewritten: false,
      sha256: 'b'.repeat(64),
      counts: { initial: 3, remaining: 3, invalid: 1, dependants: 1 },
      diagnostics: [],
      removed: []
    }],
    ...overrides
  }
}

function datei(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const envelope = bericht()
  const files = envelope.files as Array<Record<string, unknown>>
  return { ...files[0], ...overrides }
}

function antwortet(body: Record<string, unknown>): Aufruf[] {
  const aufrufe: Aufruf[] = []
  vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
    aufrufe.push({ pfad: new URL(url).pathname, body: String(init?.body ?? '') })
    return { ok: true, json: async () => body }
  })
  return aufrufe
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('recordLabel', () => {
  it('bildet Typ und erste Kennung ab', () => {
    expect(recordLabel(work('w1'))).toBe('WorkVariant.w1')
    expect(recordLabel({ category: 'avefi:Item' })).toBe('Item')
    expect(recordLabel({ category: 'https://example.invalid/avefi/WorkVariant' })).toBe('WorkVariant')
  })
})

describe('pointerToField', () => {
  it('entfernt Listenpositionen, behaelt aber die Feldnamen', () => {
    expect(pointerToField('/has_event/0/has_date')).toBe('has_event.has_date')
    expect(pointerToField('/has_identifier/0/id')).toBe('has_identifier.id')
    expect(pointerToField('/has_identifier')).toBe('has_identifier')
    expect(pointerToField(null)).toBeUndefined()
    expect(pointerToField('')).toBeUndefined()
  })
})

describe('reportDocument', () => {
  it('schickt die ganze Lieferung in genau einem Aufruf an /report', async () => {
    const aufrufe = antwortet(bericht())
    const dokument = JSON.stringify([work('w1'), manifestation('m1', 'w1'), item('i1', 'm1')])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [7, 8, 9] })

    expect(aufrufe.map((a) => a.pfad)).toEqual(['/report'])
    expect(JSON.parse(aufrufe[0]!.body)).toHaveLength(3)
    expect(ergebnis.reportContract).toBe(EXPECTED_REPORT_CONTRACT)
    expect(ergebnis.checked).toBe(3)
  })

  it('fragt bei einem leeren Dokument nicht nach', async () => {
    const aufrufe = antwortet(bericht())
    const ergebnis = await reportDocument('   ')

    expect(aufrufe).toHaveLength(0)
    expect(ergebnis.checked).toBe(0)
    expect(ergebnis.issues).toEqual([])
  })

  it('macht aus Label, Pointer und Quellzeile einen Befund', async () => {
    antwortet(bericht({
      files: [datei({
        diagnostics: [{
          code: 'schema.violation', severity: 'error', record: 'WorkVariant.w1',
          pointer: '/has_event/0/has_date', message: 'schema violation',
          params: { keyword: 'anyOf', expected: [] },
          display: { kind: 'anyOf', field: 'has_event.0' }
        }]
      })]
    }))
    const dokument = JSON.stringify([work('w1'), manifestation('m1', 'w1'), item('i1', 'm1')])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [4, 5, 6] })
    const befund = ergebnis.issues[0]!

    expect(befund.code).toBe('schema.violation')
    expect(befund.record).toBe(1)
    expect(befund.row).toBe(4)
    expect(befund.pointer).toBe('/has_event/0/has_date')
    expect(befund.targetField).toBe('has_event.has_date')
    expect(befund.display).toEqual({ kind: 'anyOf', field: 'has_event.0' })
    // `params` bleibt unveraendert; die Praesentation steht daneben.
    expect(befund.params).toEqual({ keyword: 'anyOf', expected: [] })
  })

  it('ordnet ein Label allen Traegern zu, wenn die Kennung doppelt ist', async () => {
    antwortet(bericht({
      files: [datei({
        counts: { initial: 2, remaining: 2, invalid: 1, dependants: 0 },
        diagnostics: [{
          code: 'identifier.duplicate', severity: 'error', record: 'WorkVariant.w1',
          pointer: '/has_identifier', message: 'duplicate', params: { identifier: 'avefi:LocalResource.w1' }
        }]
      })]
    }))
    const dokument = JSON.stringify([work('w1'), work('w1')])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [10, 20] })
    expect(ergebnis.issues.map((i) => [i.record, i.row])).toEqual([[1, 10], [2, 20]])
  })

  it('liest item[i] als Knotennummer', async () => {
    antwortet(bericht({
      files: [datei({
        diagnostics: [{
          code: 'record.unparseable', severity: 'error', record: 'item[2]',
          pointer: null, message: 'unparseable', params: { index: 2, errors: [] }
        }]
      })]
    }))
    const dokument = JSON.stringify([work('w1'), manifestation('m1', 'w1'), { kaputt: true }])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [1, 2, 3] })
    expect(ergebnis.issues[0]!.record).toBe(3)
    expect(ergebnis.issues[0]!.row).toBe(3)
  })

  it('ordnet ein blosses Klassenlabel allen Saetzen dieser Klasse zu', async () => {
    antwortet(bericht({
      files: [datei({
        diagnostics: [{
          code: 'record.missing_identifier', severity: 'error', record: 'WorkVariant',
          pointer: '/has_identifier', message: 'no identifier', params: {}
        }]
      })]
    }))
    const ohne = (): Record<string, unknown> => ({ category: 'avefi:WorkVariant', type: 'Monographic' })
    const dokument = JSON.stringify([ohne(), work('w1'), ohne()])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [1, 2, 3] })
    expect(ergebnis.issues.map((i) => i.record)).toEqual([1, 3])
  })

  it('zaehlt Streichungen mit und bildet sie auf Knoten ab', async () => {
    antwortet(bericht({
      files: [datei({
        removed: [
          { record: 'WorkVariant.w1', reason: 'record.invalid', because: null },
          { record: 'Manifestation.m1', reason: 'record.depends_on_invalid', because: 'WorkVariant.w1' }
        ]
      })]
    }))
    const dokument = JSON.stringify([work('w1'), manifestation('m1', 'w1'), item('i1', 'm1')])

    const ergebnis = await reportDocument(dokument, 5_000, { rows: [7, 8, 9] })
    expect(ergebnis.removed.map((r) => [r.record, r.reason])).toEqual([
      [1, 'record.invalid'],
      [2, 'record.depends_on_invalid']
    ])
    // Ein Streichungsgrund ohne Diagnose zaehlt als ungueltig.
    expect(ergebnis.valid).toBe(1)
  })

  it('interpretiert einen fremden Vertrag nicht', async () => {
    antwortet(bericht({ report: { version: '1.2' }, files: [] }))

    const ergebnis = await reportDocument(JSON.stringify([work('w1')]), 5_000)

    expect(ergebnis.unavailable).toContain('1.2')
    expect(ergebnis.unavailable).toContain(EXPECTED_REPORT_CONTRACT)
    expect(ergebnis.issues).toHaveLength(1)
    expect(ergebnis.issues[0]!.code).toBe('validation_unavailable')
    expect(ergebnis.checked).toBe(0)
  })

  it('meldet einen nicht erreichbaren Dienst als Warnung, nicht als Fehler', async () => {
    const grund = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }
    })
    vi.stubGlobal('fetch', async () => { throw grund })
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const ergebnis = await reportDocument(JSON.stringify([work('w1')]), 2_000)

    expect(ergebnis.unavailable).toContain('ECONNREFUSED')
    expect(ergebnis.issues[0]!.severity).toBe('warning')
    expect(ergebnis.issues[0]!.code).toBe('validation_unavailable')
    expect(ergebnis.issues[0]!.detail).not.toContain('127.0.0.1')
    expect(log.mock.calls.some((c) => String(c[0]).includes('/report'))).toBe(true)
  })
})
