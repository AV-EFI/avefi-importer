/*
 * Doppelte Meldung bei fehlender Pflichtangabe.
 *
 * Die eigene Vollstaendigkeitspruefung meldet fehlende Werkart und fehlenden
 * Haupttitel genauer als ein generischer Ladefehler. Seit der Pruefdienst die
 * Saetze wie avefi-validate laedt, meldet er denselben Fall zusaetzlich als
 * `record.unparseable`. `unterdruecktPflichtmeldung` entscheidet, wann die
 * zweite Meldung wegbleibt: nur bei `missing` und nur bei den beiden Feldern,
 * die die eigene Regel bereits nennt.
 */
import { describe, expect, it } from 'vitest'
import type { ValidationIssue } from '#shared/types/domain'
import { unterdruecktPflichtmeldung } from '../../server/worker/validate'

function ladefehler(
  feld: string,
  type = 'missing',
  index = 0
): ValidationIssue {
  return {
    severity: 'error',
    code: 'record.unparseable',
    record: index + 1,
    message: 'Der Datensatz entspricht nicht dem AVefi-Modell.',
    params: { index, errors: [{ loc: [feld], type, msg: 'kaputt' }] }
  }
}

describe('unterdruecktPflichtmeldung', () => {
  const gemeldet = new Set([1])

  it('unterdrueckt ein fehlendes type', () => {
    expect(unterdruecktPflichtmeldung(ladefehler('type'), gemeldet)).toBe(true)
  })

  it('unterdrueckt einen fehlenden Haupttitel', () => {
    expect(unterdruecktPflichtmeldung(ladefehler('has_primary_title'), gemeldet)).toBe(true)
  })

  it('behaelt ein falsches enum', () => {
    expect(unterdruecktPflichtmeldung(ladefehler('type', 'enum'), gemeldet)).toBe(false)
  })

  it('behaelt ein unerwartetes Feld', () => {
    expect(unterdruecktPflichtmeldung(ladefehler('has_note', 'extra_forbidden'), gemeldet)).toBe(false)
  })

  it('unterdrueckt nur, wenn die eigene Regel den Satz schon gemeldet hat', () => {
    expect(unterdruecktPflichtmeldung(ladefehler('type', 'missing', 4), gemeldet)).toBe(false)
  })

  it('ruehrt andere Codes nicht an', () => {
    expect(unterdruecktPflichtmeldung({ ...ladefehler('type'), code: 'schema.violation' }, gemeldet)).toBe(false)
  })

  it('behaelt einen Ladefehler ohne Fehlerliste', () => {
    expect(unterdruecktPflichtmeldung({
      severity: 'error', code: 'record.unparseable', record: 1, message: 'x', params: {}
    }, gemeldet)).toBe(false)
  })
})
