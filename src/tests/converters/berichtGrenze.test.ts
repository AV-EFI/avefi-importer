/*
 * Die Obergrenze des Pruefberichts (#70, Jasper Stratil am 18.12.2026).
 *
 * In der MDW-Datei stand nur die Folgemeldung „haengt von Datensaetzen ab, die
 * wegen eines Fehlers entfernt wurden“, der Fehler selbst fehlte. Warnungen der
 * Zuordnung und Fehler des Pruefdienstes teilten sich 500 Plaetze, und die
 * Warnungen kommen zuerst.
 */

import { describe, expect, it } from 'vitest'
import { IssueCollector } from '../../server/lib/converters/types.js'
import type { ValidationIssue } from '#shared/types/domain'

function warnung(n: number): ValidationIssue {
  return { severity: 'warning', code: 'target.badDate', row: n, sourceField: 'Jahr', value: `x${n}`, message: `Warnung ${n}` }
}

function fehler(n: number): ValidationIssue {
  return { severity: 'error', source: 'schema', code: 'schema.violation', row: n, record: n, message: `Ursache ${n}` }
}

function unzulaessig(n: number, wert: string, spalte = 'Material'): ValidationIssue {
  return {
    severity: 'warning', code: 'target.valueNotAllowed', row: n, sourceField: spalte, targetField: 'item.format.any',
    value: wert, message: `"${wert}" ist kein zulaessiger Wert fuer "Format"`,
    params: { wert, ziel: 'Format', zielKey: 'item.format.any' }
  }
}

describe('Obergrenze', () => {
  it('laesst Warnungen keine Fehler verdraengen', () => {
    const c = new IssueCollector(5)
    for (let n = 1; n <= 20; n++) c.add(warnung(n))
    c.add(fehler(248))
    c.add({
      severity: 'error', source: 'crossref', code: 'record.depends_on_invalid', row: 248, message: 'Folge',
      params: { category: 'avefi:WorkVariant', identifier: 'Fi001068', referrers: 'Manifestation.r248_manifestation' }
    })
    const alle = c.all()
    expect(alle.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual(['Ursache 248', 'Folge'])
    expect(alle.filter((i) => i.severity === 'warning')).toHaveLength(5)
    expect(alle.find((i) => i.code === 'issues_truncated')?.params?.['n']).toBe(15)
  })

  it('begrenzt auch die Fehler', () => {
    const c = new IssueCollector(5)
    for (let n = 1; n <= 8; n++) c.add(fehler(n))
    expect(c.all().filter((i) => i.severity === 'error')).toHaveLength(5)
    expect(c.all().find((i) => i.code === 'issues_truncated')?.params?.['n']).toBe(3)
  })

  it('zaehlt Weggelassenes mit seinem Gewicht', () => {
    const c = new IssueCollector(5)
    for (let n = 1; n <= 8; n++) c.add(fehler(n))
    for (let n = 1; n <= 7; n++) c.add(warnung(n))
    expect(c.countBySeverity('error')).toBe(8)
    expect(c.countBySeverity('warning')).toBe(7)
    expect(c.countBySeverity('info')).toBe(0)
    expect(c.count).toBe(15)
  })
})

describe('unzulaessige Werte', () => {
  it('fasst denselben Wert je Spalte zusammen, mit Zeilen und ohne ihn als Beispiel zu wiederholen', () => {
    const c = new IssueCollector()
    for (const n of [1, 2, 3, 7]) c.add(unzulaessig(n, 'DVD 2x'))
    c.add(unzulaessig(4, 'U-matic'))
    c.add(unzulaessig(5, 'DVD 2x', 'Technik'))
    const alle = c.all()
    expect(alle).toHaveLength(3)
    expect(alle[0]!.params).toMatchObject({ wert: 'DVD 2x', count: 4, zeilen: '1–3, 7', beispiele: '' })
    expect(alle[0]!.message).toBe('"DVD 2x" ist kein zulaessiger Wert fuer "Format" Betrifft 4 Zeilen. Zeilen: 1–3, 7.')
    expect(c.countBySeverity('warning')).toBe(6)
  })

  it('bleibt bei einer Freitextspalte unter der Obergrenze', () => {
    const c = new IssueCollector(5)
    for (let n = 1; n <= 20; n++) c.add(unzulaessig(n, `Wert ${n}`))
    // Ein schon bekannter Wert braucht keinen neuen Platz.
    c.add(unzulaessig(21, 'Wert 1'))
    const alle = c.all()
    expect(alle.filter((i) => i.code === 'target.valueNotAllowed')).toHaveLength(5)
    expect(alle.find((i) => i.code === 'issues_truncated')?.params?.['n']).toBe(15)
    expect(c.countBySeverity('warning')).toBe(21)
  })
})
