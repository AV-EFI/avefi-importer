/*
 * „Kein Exemplar“ als Sammelmeldung auch im Berichtsvertrag 1.1.
 *
 * Seit der Umstellung auf avefi-validate (PR #59, 03.12.2026) heisst der Fall
 * `record.dangling` statt `no_items_associated`. Der IssueCollector kannte nur
 * den alten Code, und die Sammelmeldung aus #53 zerfiel wieder in eine Zeile
 * je Datensatz. Gefunden am 11.12.2026 bei einer Konvertierung ohne
 * Exemplarspalten: fuenf Werke, fuenf einzelne Fehler.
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
