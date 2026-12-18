/*
 * Die Satzbildung aus Code und Bausteinen, gegen die echten Uebersetzungen.
 *
 * #10: Der Pruefbericht zeigte bis zum 30.09.2026 `issue.message`, den
 * deutschen Serversatz — auch in der englischen Oberflaeche. Hier wird
 * nachgewiesen, dass derselbe Befund englisch englisch und deutsch deutsch
 * erscheint, dass Einzahl und Mehrzahl stimmen, und dass ein Bericht aus der
 * Zeit vor den Bausteinen beim deutschen Satz bleibt statt Luecken zu zeigen.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { ValidationIssue } from '#shared/types/domain'
import { meldungstexte } from '../../app/composables/useMeldungstext'

function texte(sprache: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const datei of ['imports', 'mapping', 'records']) {
    Object.assign(out, JSON.parse(readFileSync(`i18n/locales/${sprache}/${datei}.json`, 'utf8')))
  }
  return out
}

function fuer(sprache: 'de' | 'en') {
  const i18n = createI18n({ legacy: false, locale: sprache, messages: { de: texte('de'), en: texte('en') } })
  const g = i18n.global
  return meldungstexte((k, n, p) => (p === undefined ? g.t(k, n ?? {}) : g.t(k, n ?? {}, p)), (k) => g.te(k))
}

const doppelt = (n: number, stellen: string): ValidationIssue => ({
  severity: 'error', code: 'identifier_not_unique', message: 'Kennung x ist nicht eindeutig …',
  params: { kind: 'rows', n, stellen, key: 'avefi:LocalResource.A1' }
})

describe('befund', () => {
  it('spricht die Sprache der Oberflaeche', () => {
    expect(fuer('en').befund(doppelt(1, '5'))).toBe(
      'The identifier avefi:LocalResource.A1 is not unique; it also appears in row 5.')
    expect(fuer('de').befund(doppelt(2, '5, 9'))).toBe(
      'Die Kennung avefi:LocalResource.A1 ist nicht eindeutig, sie kommt auch in den Zeilen 5, 9 vor.')
  })

  it('waehlt die Variante nach der Art der Verletzung', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'model_invalid', message: 'efi-conv kann …',
      params: { kind: 'missing', field: 'type', value: '', expected: '' }
    }
    expect(fuer('en').befund(issue)).toBe('efi-conv cannot load the record: the required property type is missing.')
  })

  it('nimmt fuer eine unbekannte Art den allgemeinen Satz', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'model_invalid', message: 'efi-conv kann …',
      params: { kind: 'bool_parsing', field: 'has_note' }
    }
    expect(fuer('en').befund(issue)).toBe('efi-conv cannot load the record: has_note does not match the AVefi model.')
  })

  it('bleibt bei Berichten ohne Bausteine beim deutschen Satz', () => {
    const alt: ValidationIssue = { severity: 'error', code: 'identifier_not_unique', message: 'Kennung A ist nicht eindeutig.' }
    expect(fuer('en').befund(alt)).toBe('Kennung A ist nicht eindeutig.')
  })

  it('haengt Zahl und Beispiele an gebuendelte Hinweise an', () => {
    const issue: ValidationIssue = {
      severity: 'info', code: 'unmapped_field', message: 'Die Sprachangabe … Betrifft 3 Datensatz/-saetze.',
      params: { kind: 'language', count: 3, beispiele: 'de, fr' }
    }
    expect(fuer('en').befund(issue)).toMatch(/^The language was not taken over: .* Affects 3 records\. Examples: de, fr\.$/)
  })

  it('baut den Sammelsatz „kein Exemplar“ mit Zahl und Zeilen (#53)', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'no_items_associated', source: 'crossref', row: 1,
      message: 'Zu 52 Datensaetzen der Art avefi:WorkVariant gehoert kein Exemplar.',
      params: { category: 'avefi:WorkVariant', count: 52, n: 52, kind: 'sammel', zeilen: '1–52', beispiele: 'a, b, c' }
    }
    expect(fuer('de').befund(issue)).toBe(
      'Zu 52 Datensätzen der Art avefi:WorkVariant gehört kein Exemplar. Zeilen: 1–52. Beispiele: a, b, c.'
    )
    expect(fuer('en').befund(issue)).toBe(
      'No item belongs to 52 records of type avefi:WorkVariant. Rows: 1–52. Examples: a, b, c.'
    )
  })

  it('sagt beim Sammelsatz „record.dangling“, was AVefi verlangt', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'record.dangling', source: 'crossref', row: 1,
      message: 'Zu 2 Datensaetzen der Art avefi:WorkVariant gehoert kein Exemplar.',
      params: { category: 'avefi:WorkVariant', count: 2, n: 2, kind: 'sammel', zeilen: '1–2', beispiele: 'a, b' }
    }
    expect(fuer('de').befund(issue)).toBe(
      'Zu 2 Datensätzen der Art avefi:WorkVariant gehört kein Exemplar. AVefi verlangt unter einem Werk '
      + 'eine Manifestation mit Exemplar, unter einer Manifestation ein Exemplar. Zeilen: 1–2. Beispiele: a, b.'
    )
    expect(fuer('en').befund(issue)).toBe(
      'No item belongs to 2 records of type avefi:WorkVariant. AVefi requires a manifestation with an item '
      + 'beneath a work, and an item beneath a manifestation. Rows: 1–2. Examples: a, b.'
    )
  })

  it('nennt beim gestrichenen Verweis das Ziel statt den eigenen Datensatz', () => {
    const issue: ValidationIssue = {
      severity: 'info', code: 'reference.pruned', source: 'crossref', row: 1,
      value: 'avefi:LocalResource.dead',
      message: 'reference to removed record avefi:LocalResource.dead was pruned',
      params: {
        attribute: 'is_manifestation_of', identifier: 'm1', reference: 'avefi:LocalResource.dead',
        count: 3, zeilen: '1–3'
      }
    }
    expect(fuer('de').befund(issue)).toBe(
      'Der Verweis avefi:LocalResource.dead zeigte auf einen Satz, der wegen eines Fehlers entfernt wurde. '
      + 'Er wurde gestrichen, weil in einem mehrwertigen Feld ein gültiger Verweis bleibt. '
      + 'Betrifft 3 Datensätze. Zeilen: 1–3.'
    )
    expect(fuer('en').befund(issue)).toBe(
      'The reference avefi:LocalResource.dead pointed to a record that was removed because of an error. '
      + 'It was pruned because a valid reference remains in a multi-valued field. Affects 3 records. Rows: 1–3.'
    )
  })

  it('nennt bei gebuendelten Meldungen der Konvertierung die Zeilen', () => {
    const issue: ValidationIssue = {
      severity: 'info', code: 'record.workTypeDefaulted', message: 'Die Werkart …', row: 1,
      params: { wert: 'Monographic', count: 3, beispiele: '', zeilen: '1–2, 5' }
    }
    expect(fuer('de').befund(issue)).toMatch(/Monographic.* Betrifft 3 Datensätze\. Zeilen: 1–2, 5\.$/)
  })

  it('uebersetzt Codes des Mappingkerns im Bericht, samt Feldname', () => {
    const issue: ValidationIssue = {
      severity: 'warning', code: 'merge.conflict', message: 'Die Zeilen …',
      params: { feld: 'Haupttitel', feldKey: 'has_primary_title', behalten: 'A', verworfen: 'B', zeile: 2, andere: 7 }
    }
    expect(fuer('en').befund(issue)).toContain('“Main title”')
  })

  it('nimmt den Rueckfall, wo es keinen Satz gibt', () => {
    const issue: ValidationIssue = { severity: 'info', code: 'gibt_es_nicht', message: 'alter Satz' }
    expect(fuer('en').befund(issue)).toBe('alter Satz')
  })

  // #45: „den Datensatz enthält Angaben …“ — ein Satz fuer den ganzen Datensatz.
  // Seit Berichtsvertrag 1.1 heisst der Code `schema.violation`; die Art der
  // Verletzung und das Feld stehen in `display`, `params` bleibt Vertrag.
  const ganz = (kind: string, extra: Record<string, unknown> = {}): ValidationIssue => ({
    severity: 'error', code: 'schema.violation', message: 'Das AVefi-Schema beanstandet den Datensatz.',
    params: { keyword: kind }, display: { kind, field: '', ...extra }
  })

  it('bildet fuer den ganzen Datensatz einen eigenen Satz', () => {
    expect(fuer('de').befund(ganz('additionalProperties', { extra: 'type' }))).toBe(
      'Der Datensatz enthält Angaben, die das Schema nicht vorsieht: type.')
    expect(fuer('de').befund(ganz('required', { missing: 'category' }))).toBe(
      'Dem Datensatz fehlt die Pflichtangabe category.')
    expect(fuer('en').befund(ganz('additionalProperties', { extra: 'type' }))).toBe(
      'The record contains properties the schema does not provide: type.')
  })

  it('nimmt bei unbekannter Art den allgemeinen Satz fuer den ganzen Datensatz', () => {
    expect(fuer('de').befund(ganz('unbekannt'))).toBe('Der Datensatz verletzt das AVefi-Schema.')
  })

  it('nimmt mit Feld weiter den Satz mit Feld', () => {
    expect(fuer('de').befund(ganz('additionalProperties', { field: 'has_event.0', extra: 'x' }))).toBe(
      'has_event.0 enthält Angaben, die das Schema dort nicht vorsieht: x.')
  })

  it('zieht die Praesentationsangaben aus display heran, ohne params zu aendern', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'schema.violation', message: 'The AVefi schema objects …',
      params: { keyword: 'enum', expected: ['PreferredTitle', 'SuppliedDevisedTitle'] },
      display: { kind: 'enum', field: 'has_primary_title.type', value: 'TitleProper', allowed: 'PreferredTitle, SuppliedDevisedTitle' }
    }
    expect(fuer('de').befund(issue)).toBe(
      '„TitleProper“ ist an has_primary_title.type kein zulässiger Wert. Zulässig: PreferredTitle, SuppliedDevisedTitle.')
    expect(issue.params).toEqual({ keyword: 'enum', expected: ['PreferredTitle', 'SuppliedDevisedTitle'] })
  })

  it('fasst Listen aus dem Vertrag zu einer Aufzaehlung zusammen', () => {
    const issue: ValidationIssue = {
      severity: 'error', code: 'reference.cycle', record: 1, pointer: '/is_part_of',
      message: 'reference cycle',
      params: { members: ['WorkVariant.w1', 'WorkVariant.w2'], relations: ['is_part_of'] }
    }
    expect(fuer('de').befund(issue)).toBe(
      'Ein Verweiszyklus verbindet WorkVariant.w1, WorkVariant.w2 über is_part_of. Zyklische Verweise lassen sich nicht auflösen.')
  })
})

describe('diagnose', () => {
  it('uebersetzt Satz und Hinweis, das Trennzeichen eingeschlossen', () => {
    const d = fuer('en').diagnose({
      severity: 'warning', code: 'parse_ragged', params: { found: 4, expected: 5, delimiter: '\t' },
      message: 'Zeile hat 4 Felder …', hint: 'Vermutlich …', line: 3, column: null, offset: null, snippet: null
    })
    expect(d.text).toBe('The row has 4 fields; the header row expects 5.')
    expect(d.hint).toContain('tab')
  })

  it('laesst alte Diagnosen ohne Code, wie sie sind', () => {
    const d = fuer('en').diagnose({
      severity: 'error', message: 'Alt', hint: 'Alter Hinweis', line: null, column: null, offset: null, snippet: null
    })
    expect(d).toEqual({ text: 'Alt', hint: 'Alter Hinweis' })
  })
})

describe('Kennung doppelt: Importer und Pruefdienst unter demselben Code', () => {
  // Der Importer meldet doppelte Kennungen schon beim Lesen der Tabelle
  // (profileTable.ts), der Pruefdienst seit dem Vertrag 1.1 unter demselben
  // Code `identifier.duplicate`. Bis zum 18.12.2026 griff fuer beide der Satz
  // des Dienstes; beim Importer fehlte ihm der Baustein `identifier`, und es
  // stand „Die Kennung  ist nicht eindeutig“ im Pruefbericht, in beiden Sprachen.
  const importer = (kind: 'item' | 'manifestation'): ValidationIssue => ({
    severity: 'error', code: 'identifier.duplicate', row: 5, value: 'X1',
    params: { kennung: 'Exemplarkennung', id: 'X1', zeile: 3, mehrzahl: 'Exemplare', kind },
    message: 'Die Exemplarkennung „X1" steht schon in Zeile 3. …'
  })
  const dienst: ValidationIssue = {
    severity: 'error', code: 'identifier.duplicate', message: 'identifier not unique',
    params: { identifier: 'avefi:LocalResource.X1' }
  }

  it('nennt beim Importer Kennung und Zeile', () => {
    expect(fuer('en').befund(importer('item'))).toContain('item identifier “X1” already appears in row 3')
    expect(fuer('en').befund(importer('manifestation'))).toContain('manifestation identifier “X1” already appears in row 3')
    expect(fuer('de').befund(importer('item'))).toContain('Exemplarkennung „X1“ steht schon in Zeile 3')
    expect(fuer('de').befund(importer('manifestation'))).toContain('Manifestationskennung „X1“ steht schon in Zeile 3')
  })

  it('laesst den Satz des Pruefdienstes unberuehrt', () => {
    expect(fuer('en').befund(dienst)).toBe('The identifier avefi:LocalResource.X1 is not unique; it occurs more than once in this delivery.')
    expect(fuer('de').befund(dienst)).toContain('Die Kennung avefi:LocalResource.X1 ist nicht eindeutig')
  })
})

describe('Bausteine mit deutscher Beschriftung (Vorabpruefung #10, 18.12.2026)', () => {
  // Der Mappingkern setzt die Beschriftung des Ziels oder Schritts in den Satz.
  // Uebersetzt waren nur die Saetze; in der englischen Oberflaeche stand
  // „“35 mm” is not a permitted value for “Format (alle Traegerklassen)”“.
  const wertfehler = (params: Record<string, unknown>, targetField?: string): ValidationIssue => ({
    severity: 'warning', code: 'target.valueNotAllowed', value: '35 mm', message: '…',
    params: params as ValidationIssue['params'], ...(targetField !== undefined ? { targetField } : {})
  })

  it('uebersetzt das Ziel ueber zielKey (neue Berichte, Editor)', () => {
    const issue = wertfehler({ wert: '35 mm', ziel: 'Format (alle Traegerklassen)', zielKey: 'item.format.any' })
    expect(fuer('en').befund(issue)).toBe('“35 mm” is not a permitted value for “Format (all carrier classes)”')
    expect(fuer('de').befund(issue)).toContain('Format (alle Trägerklassen)')
  })

  it('uebersetzt das Ziel ueber targetField (gespeicherte Berichte)', () => {
    const issue = wertfehler({ wert: 'Spielfilm', ziel: 'Werkart' }, 'work.type')
    expect(fuer('en').befund(issue)).toBe('“Spielfilm” is not a permitted value for “Work type”')
  })

  it('laesst unbekannte Ziele stehen', () => {
    const issue = wertfehler({ wert: 'x', ziel: 'Irgendwas', zielKey: 'gibt.es.nicht' })
    expect(fuer('en').befund(issue)).toContain('“Irgendwas”')
  })

  it('uebersetzt in der Zuordnungsansicht Schritt und Typen', () => {
    const m = fuer('en').meldung({
      code: 'transform.typeMismatch',
      params: { schritt: 2, label: 'Datum nach ISO', erwartet: 'einen Einzelwert', bekommen: 'eine Liste', opKey: 'date', erwartetTyp: 'text', bekommenTyp: 'list' },
      text: 'Schritt 2 (Datum nach ISO) erwartet einen Einzelwert, bekommt aber eine Liste'
    } as never)
    expect(m).toBe('Step 2 (Date to ISO) expects a single value but receives a list')
  })

  it('uebersetzt die Schrittnamen in chain.order', () => {
    const s = fuer('en').pruefung({
      severity: 'warning', code: 'chain.order', sourceField: 'regie', targetField: 'work.activity.directing',
      params: { nachschlag: 'authority', davor: 'split' }, message: '…'
    } as never)
    expect(s).toContain('“Look up authority data” looks up the value before “Split”')
  })
})
