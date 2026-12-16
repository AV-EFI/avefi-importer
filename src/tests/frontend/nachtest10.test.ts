/*
 * Befunde aus der Oberflaechenpruefung zu #10 (01.12.2026).
 *
 * Die Saetze entstehen in der Oberflaeche aus Codes und Bausteinen; geprueft
 * wird gegen die echten Uebersetzungsdateien, damit ein fehlender Schluessel
 * hier auffaellt und nicht erst in der englischen Oberflaeche.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { ValidationIssue } from '#shared/types/domain'
import { meldungstexte } from '../../app/composables/useMeldungstext'
import { fileSize, formatNameKey, formatText } from '../../app/components/imports/format'
import { describeFormat } from '../../server/lib/converters/formatGuess'

function texte(sprache: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const datei of ['common', 'imports', 'mapping', 'records']) {
    Object.assign(out, JSON.parse(readFileSync(`i18n/locales/${sprache}/${datei}.json`, 'utf8')))
  }
  return out
}

function i18nFuer(sprache: 'de' | 'en') {
  return createI18n({ legacy: false, locale: sprache, messages: { de: texte('de'), en: texte('en') } }).global
}

function fuer(sprache: 'de' | 'en') {
  const g = i18nFuer(sprache)
  return meldungstexte((k, n, p) => (p === undefined ? g.t(k, n ?? {}) : g.t(k, n ?? {}, p)), (k) => g.te(k))
}

describe('Ursache, wenn der Pruefdienst nichts geprueft hat', () => {
  it('nennt einen Fehlerstatus als Antwort, nicht als Unerreichbarkeit', () => {
    const grund = { code: 'http', params: { status: 500 } }
    expect(fuer('en').pruefdienstUrsache(grund, null)).toBe('The validation service answered with an error (HTTP 500).')
    expect(fuer('de').pruefdienstUrsache(grund, null)).toBe('Der Prüfdienst antwortete mit einem Fehler (HTTP 500).')
  })

  it('setzt keinen doppelten Punkt hinter einen Wortlaut mit Punkt', () => {
    const satz = fuer('de').pruefdienstUrsache(null, 'efi-conv antwortete mit HTTP 500.')
    expect(satz).toBe('Bei der Prüfung trat ein Fehler auf (efi-conv antwortete mit HTTP 500).')
    expect(satz).not.toContain('.).')
  })

  it('hat fuer jede Ursache einen Satz in beiden Sprachen', () => {
    for (const sprache of ['de', 'en'] as const) {
      const g = i18nFuer(sprache)
      for (const code of ['http', 'timeout', 'network', 'contract', 'nofile', 'other']) {
        expect(g.te(`pruefdienst.${code}`), `${sprache}: pruefdienst.${code}`).toBe(true)
      }
    }
  })
})

describe('Punkt vor „Betrifft …“', () => {
  const issue: ValidationIssue = {
    severity: 'warning', code: 'transform.notInValuemap', message: 'Der Wert „x“ steht nicht in der Zuordnung.',
    params: { wert: 'x', count: 9 }
  }

  it('beendet einen Satz ohne Punkt, bevor der naechste beginnt', () => {
    expect(fuer('de').befund(issue)).toMatch(/Zuordnung\. Betrifft 9 Datensätze\.$/)
    expect(fuer('en').befund(issue)).toMatch(/mapping\. Affects 9 records\.$/)
  })
})

describe('Zahl der angezeigten Meldungen', () => {
  it('hat eine Einzahl', () => {
    expect(i18nFuer('en').t('imports.report.issues.shown', { shown: 1, total: 1 }, 1)).toBe('Showing 1 of 1 message.')
    expect(i18nFuer('de').t('imports.report.issues.shown', { shown: 1, total: 1 }, 1)).toBe('1 von 1 Meldung angezeigt.')
    expect(i18nFuer('de').t('imports.report.issues.shown', { shown: 2, total: 5 }, 5)).toBe('2 von 5 Meldungen angezeigt.')
  })
})

describe('Formatnamen', () => {
  const leer = { fingerprint: '', columns: [] as string[], sample: {} }

  it('uebersetzt jeden deutschen Namen, den der Server vergibt', () => {
    const namen = [
      describeFormat('json', leer, false),
      describeFormat('xml', leer, false),
      describeFormat('json', leer),
      describeFormat('xlsx', leer),
      describeFormat(null, leer)
    ]
    for (const name of namen) expect(formatNameKey(name), name).not.toBeNull()
  })

  it('zeigt „JSON (fehlerhaft)“ in der englischen Oberflaeche englisch, auch fuer alte Importe', () => {
    const g = i18nFuer('en')
    const t = (k: string, n?: Record<string, unknown>, p?: number) => (p === undefined ? g.t(k, n ?? {}) : g.t(k, n ?? {}, p))
    expect(formatText(t, { format: 'JSON (fehlerhaft)' }, null, 'json')).toBe('JSON (malformed)')
    expect(formatText(t, null, 'XML (fehlerhaft)', 'xml')).toBe('XML (malformed)')
    expect(formatText(t, { format: 'LIDO' }, null, 'xml')).toBe('LIDO')
    expect(formatText(t, { format: 'CSV', columns: 3 }, null, 'csv')).toBe('CSV · 3 columns')
  })
})

describe('Dateigroesse', () => {
  it('zeigt kleine Dateien in Byte statt als „0 KB“', () => {
    expect(fileSize(212, 'de')).toEqual({ key: 'imports.table.bytes', params: { size: '212' } })
    expect(fileSize(2048, 'de')?.key).toBe('imports.table.kilobytes')
  })
})

describe('einheitliche Feldbezeichnung', () => {
  it('nennt den Produktionsort ueberall gleich', () => {
    for (const [sprache, name] of [['de', 'Produktionsland oder -ort'], ['en', 'Production country or place']] as const) {
      const g = i18nFuer(sprache)
      expect(g.t('mapping.targets.work.production.place')).toBe(name)
      expect(g.t('records.table.coreField.produktionsland')).toBe(name)
      expect(g.t('records.editor.work.productionPlace')).toBe(name)
    }
    expect(i18nFuer('de').t('mapping.targets.work.production.date')).toBe('Produktionsdatum')
  })
})

describe('Meldungen der Verarbeitung', () => {
  it('speichert einen Code und liest aeltere Eintraege als Text', async () => {
    const { AuftragsFehler, fehlerSpalte, leseFehlerSpalte } = await import('../../server/lib/auftragsfehler')
    const spalte = fehlerSpalte(new AuftragsFehler('download_http', { status: 404 }, 'Die Datei war nicht abrufbar (HTTP 404).'))
    expect(leseFehlerSpalte(spalte)).toEqual({
      code: 'download_http', params: { status: 404 }, message: 'Die Datei war nicht abrufbar (HTTP 404).'
    })
    expect(leseFehlerSpalte('Die Originaldatei fehlt.')).toEqual({ code: null, params: {}, message: 'Die Originaldatei fehlt.' })
    expect(leseFehlerSpalte(fehlerSpalte(new Error('kaputt')))?.code).toBeNull()
    expect(leseFehlerSpalte(null)).toBeNull()
  })

  it('hat fuer jeden Code einen Satz in beiden Sprachen', () => {
    const codes = readFileSync('server/lib/auftragsfehler.ts', 'utf8').match(/\| '([a-z_]+)'/g)!.map((c) => c.slice(3, -1))
    expect(codes.length).toBeGreaterThan(15)
    for (const sprache of ['de', 'en'] as const) {
      const g = i18nFuer(sprache)
      for (const code of codes) expect(g.te(`imports.workerError.${code}`), `${sprache}: ${code}`).toBe(true)
    }
    expect(i18nFuer('en').t('imports.workerError.download_http', { status: 404 }))
      .toBe('The file could not be retrieved from the address (HTTP 404).')
  })

  it('nennt einen Lesefehler mit Code in der Sprache der Oberflaeche', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'read_failed', message: 'Die Datei konnte nicht vollstaendig gelesen werden: …',
      detail: 'Die Datei enthaelt keine AVefi-Datensaetze.', params: { kind: 'no_avefi_records' }
    }
    expect(fuer('en').befund(issue)).toBe('The file contains no AVefi records.')
  })
})
