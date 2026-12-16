/*
 * „Kein Exemplar“ als Sammelmeldung auch im Berichtsvertrag 1.1.
 *
 * Seit der Umstellung auf avefi-validate (PR #59, 03.12.2026) heisst der Fall
 * `record.dangling` statt `no_items_associated`. Der IssueCollector kannte nur
 * den alten Code, und die Sammelmeldung aus #53 zerfiel wieder in eine Zeile
 * je Datensatz. Gefunden am 11.12.2026 bei einer Konvertierung ohne
 * Exemplarspalten: fuenf Werke, fuenf einzelne Fehler.
 *
 * Seit dem Berichtsvertrag 2.0 kommt der Hinweis `reference.pruned` hinzu: Ein
 * toter Verweis in einem mehrwertigen Feld wird gestrichen, statt den ganzen
 * Satz zu entfernen. Er zaehlt als `info` und wird je Beziehung gebuendelt,
 * damit er die Obergrenze des Collectors nicht fuellt.
 *
 * `record.depends_on_invalid` ist die Folgemeldung eines entfernten Satzes.
 * Sie stand je Werk einzeln zwischen den Sammeleintraegen (Nachtest #58,
 * 16.12.2026) und wird jetzt ebenfalls je Art gebuendelt.
 */

import { describe, expect, it } from 'vitest'
import { IssueCollector } from '../../server/lib/converters/types.js'
import type { ValidationIssue } from '#shared/types/domain'

function dangling(n: number, category: string): ValidationIssue {
  return {
    severity: 'error', source: 'crossref', code: 'record.dangling', row: n, record: n,
    value: `r${n}_work`, detail: `no items associated with ${category} r${n}_work`,
    message: `no items associated with ${category} r${n}_work`,
    params: { category, identifier: `r${n}_work` }
  }
}

function pruned(n: number, attribute: string, reference: string): ValidationIssue {
  return {
    severity: 'info', source: 'crossref', code: 'reference.pruned', row: n, record: n,
    value: reference, detail: `reference to removed record ${reference} was pruned`,
    message: `reference to removed record ${reference} was pruned`,
    params: { attribute, identifier: `r${n}_man`, reference }
  }
}

function dependent(n: number, category: string, referrer: string): ValidationIssue {
  return {
    severity: 'error', source: 'crossref', code: 'record.depends_on_invalid', row: n, record: n,
    value: `r${n}_work`, detail: `${category} r${n}_work depends on removed records`,
    message: `${category} r${n}_work depends on removed records`,
    params: { category, identifier: `r${n}_work`, referrers: referrer }
  }
}

describe('record.dangling', () => {
  it('fasst je Art zusammen, mit Zeilen und ohne die Kennung des ersten', () => {
    const c = new IssueCollector()
    for (const n of [1, 2, 3, 5]) c.add(dangling(n, 'avefi:WorkVariant'))
    c.add(dangling(4, 'avefi:Manifestation'))
    const alle = c.all().filter((i) => i.code === 'record.dangling')
    expect(alle).toHaveLength(2)
    const werke = alle.find((i) => i.params?.['category'] === 'avefi:WorkVariant')!
    expect(werke.params).toMatchObject({ count: 4, n: 4, kind: 'sammel', zeilen: '1–3, 5' })
    expect(werke.params?.['identifier']).toBeUndefined()
    expect(werke.value).toBeUndefined()
    expect(werke.message).toContain('Zu 4 Datensaetzen der Art avefi:WorkVariant gehoert kein Exemplar.')
    // Einzeln bleibt einzeln, mit Kennung.
    expect(alle.find((i) => i.params?.['category'] === 'avefi:Manifestation')!.params?.['identifier']).toBe('r4_work')
  })

  it('zaehlt jeden Datensatz weiter als Fehler', () => {
    const c = new IssueCollector()
    for (const n of [1, 2, 3]) c.add(dangling(n, 'avefi:WorkVariant'))
    expect(c.countBySeverity('error')).toBe(3)
  })

  it('laesst Verweise ins Leere einzeln', () => {
    const c = new IssueCollector()
    for (const n of [1, 2]) {
      c.add({
        severity: 'error', source: 'crossref', code: 'reference.unresolved', row: n, record: n,
        message: `Verweis ${n}`, params: { category: 'avefi:Item', identifier: `r${n}_item`, target: `x${n}` }
      })
    }
    expect(c.all().filter((i) => i.code === 'reference.unresolved')).toHaveLength(2)
  })
})

describe('reference.pruned', () => {
  it('buendelt je Beziehung, weil der Code keine category traegt', () => {
    const c = new IssueCollector()
    for (const n of [1, 2, 3]) c.add(pruned(n, 'is_manifestation_of', `dead${n}`))
    c.add(pruned(4, 'is_part_of', 'dead4'))
    const alle = c.all().filter((i) => i.code === 'reference.pruned')
    expect(alle).toHaveLength(2)
    const manifestation = alle.find((i) => i.params?.['attribute'] === 'is_manifestation_of')!
    expect(manifestation.params).toMatchObject({ count: 3, zeilen: '1–3', beispiele: 'dead1, dead2, dead3' })
    expect(manifestation.value).toBe('dead1')
  })

  it('bleibt ein Hinweis und zaehlt nicht als Fehler', () => {
    const c = new IssueCollector()
    for (const n of [1, 2, 3]) c.add(pruned(n, 'is_manifestation_of', `dead${n}`))
    expect(c.countBySeverity('info')).toBe(3)
    expect(c.countBySeverity('error')).toBe(0)
    expect(c.countBySeverity('warning')).toBe(0)
  })
})

describe('record.depends_on_invalid', () => {
  it('fasst die Folgemeldungen je Art zusammen, ohne Kennung und Bezug des ersten', () => {
    const c = new IssueCollector()
    for (const n of [5, 6, 7]) c.add(dependent(n, 'avefi:WorkVariant', `r${n}_man`))
    c.add(dependent(9, 'avefi:Manifestation', 'r9_item'))
    const alle = c.all().filter((i) => i.code === 'record.depends_on_invalid')
    expect(alle).toHaveLength(2)
    const werke = alle.find((i) => i.params?.['category'] === 'avefi:WorkVariant')!
    expect(werke.params).toMatchObject({ count: 3, n: 3, kind: 'sammel', zeilen: '5–7' })
    expect(werke.params?.['identifier']).toBeUndefined()
    expect(werke.params?.['referrers']).toBeUndefined()
    expect(werke.value).toBeUndefined()
    expect(werke.message).toContain('3 Datensaetze der Art avefi:WorkVariant haengen von Datensaetzen ab')
    expect(werke.message).not.toContain('gehoert kein Exemplar')
    // Einzeln bleibt einzeln, mit Kennung und Bezug.
    const einzeln = alle.find((i) => i.params?.['category'] === 'avefi:Manifestation')!
    expect(einzeln.params).toMatchObject({ identifier: 'r9_work', referrers: 'r9_item' })
  })

  it('zaehlt jeden entfernten Satz weiter als Fehler', () => {
    const c = new IssueCollector()
    for (const n of [5, 6, 7]) c.add(dependent(n, 'avefi:WorkVariant', `r${n}_man`))
    expect(c.countBySeverity('error')).toBe(3)
  })
})
