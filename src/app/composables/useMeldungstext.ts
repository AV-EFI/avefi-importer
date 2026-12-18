/*
 * Saetze aus Codes bauen, an einer Stelle.
 *
 * Server, Mappingkern und Pruefdienst schicken Codes und Bausteine (`params`),
 * dazu einen deutschen Satz als Rueckfall. Angezeigt werden sie an vielen
 * Stellen: Pruefbericht, zeilengenaue Diagnose, Zuordnungseditor, Zweigansicht,
 * Datensatzeditor. Bis zum 30.09.2026 baute nur ein Teil davon den Satz selbst;
 * der Pruefbericht zeigte `issue.message` roh, und die englische Oberflaeche
 * war dort deutsch (#10, Stefan Stretz am 29.09.). Jetzt geht jede Stelle
 * hierueber.
 *
 * Reihenfolge der Suche: zuerst die Variante nach `params.kind`
 * (`<code>__<kind>`), dann der Code selbst; zuerst im Bereich der Berichte,
 * dann in dem des Mappingkerns. Fehlt beides, gewinnt der mitgereiste deutsche
 * Satz. Ein Code in der Oberflaeche waere schlechter als ein Satz in der
 * falschen Sprache.
 *
 * Betrifft ein Befund den ganzen Datensatz (`params.field` ist leer), wird
 * vor jedem Schluessel seine Variante `…__record` gesucht. Bis zum 10.11.2026
 * stand dann „den Datensatz“ an der Stelle von {field} — ein Akkusativ, der
 * nur in „Das AVefi-Schema beanstandet {field}“ passt. In „{field} enthaelt
 * Angaben …“ wurde daraus „den Datensatz enthaelt Angaben …“ (Luca Wollny,
 * #45). Ein Platzhalter fuer mehrere Satzstellen hat im Deutschen keine
 * richtige Fuellung; deshalb eigene Saetze. tests/pruefung/ganzer-datensatz.test.ts
 * verlangt sie fuer jeden Satz mit {field}.
 */
import type { CompletenessHint, MappingMessage, ValidationIssue } from '#shared/types/domain'
import { BRAUCHT_BAUSTEINE } from '#shared/meldungscodes'
import type { MappingCheck } from '~/components/mapping/types'
import type { DiagnosticEntry } from '~/components/imports/types'

type Bausteine = Record<string, unknown>

/**
 * Listen fuer den Satzbau zusammenfassen.
 *
 * Der Berichtsvertrag fuehrt `members`, `referrers`, `expected` und `errors`
 * als Listen. In einer Vorlage soll daraus eine lesbare Aufzaehlung werden,
 * kein `[object Object]`. Objekte bleiben unangetastet; sie kommen in keinem
 * Satz als Platzhalter vor.
 */
function flach(wert: unknown): unknown {
  if (Array.isArray(wert)) {
    return wert.map((teil) => (typeof teil === 'object' && teil !== null
      ? JSON.stringify(teil)
      : String(teil))).join(', ')
  }
  if (wert === null) return ''
  return wert
}

function bausteine(...quellen: Array<Record<string, unknown> | undefined>): Bausteine {
  const out: Bausteine = {}
  for (const quelle of quellen) {
    if (quelle === undefined) continue
    for (const [key, value] of Object.entries(quelle)) out[key] = flach(value)
  }
  return out
}

/** Punkt und Bindestrich sind in Codes zulaessig, in i18n-Schluesseln nicht. */
export function codeSchluessel(code: string): string {
  return code.replace(/[.-]/g, '_')
}

const BERICHT = ['imports.issueText', 'mapping.checkMsg']

export interface Meldungstexte {
  meldung: (m: MappingMessage) => string
  hinweis: (h: CompletenessHint) => string
  befund: (issue: ValidationIssue) => string
  pruefung: (check: MappingCheck, zielname?: (key: string) => string) => string
  diagnose: (entry: DiagnosticEntry) => { text: string; hint: string }
  pruefdienstUrsache: (
    reason: { code: string; params: Record<string, string | number> } | null | undefined,
    wortlaut: string | null
  ) => string
}

type Uebersetzer = (key: string, named?: Record<string, unknown>, plural?: number) => string

export function useMeldungstext(): Meldungstexte {
  const { t, te } = useI18n()
  return meldungstexte(t as Uebersetzer, te)
}

/**
 * Dasselbe ohne Nuxt-Kontext, mit uebergebenem `t` und `te` — damit sich die
 * Satzbildung (Variante, Mehrzahl, Rueckfall) gegen die echten
 * Uebersetzungsdateien testen laesst (tests/frontend/meldungstext.test.ts).
 */
export function meldungstexte(tRoh: Uebersetzer, te: (key: string) => boolean): Meldungstexte {
  const t = (key: string, named: Record<string, unknown> = {}, plural?: number): string =>
    plural === undefined ? tRoh(key, named) : tRoh(key, named, plural)

  function satz(
    code: string | undefined, params: Bausteine, rueckfall: string, bereiche: readonly string[], mehrzahl = true,
    ganzerSatz = false
  ): string {
    if (code === undefined || code === '') return rueckfall
    const k = codeSchluessel(code)
    const kind = params['kind'] !== undefined ? codeSchluessel(String(params['kind'])) : null
    // `n` waehlt Einzahl oder Mehrzahl („in Zeile 5" / „in den Zeilen 5, 9").
    const plural = mehrzahl && typeof params['n'] === 'number' ? params['n'] : null
    for (const bereich of bereiche) {
      const grund = kind !== null ? [`${bereich}.${k}__${kind}`, `${bereich}.${k}`] : [`${bereich}.${k}`]
      const kandidaten = ganzerSatz ? grund.flatMap((key) => [`${key}__record`, key]) : grund
      for (const key of kandidaten) {
        if (!te(key)) continue
        return plural !== null ? t(key, params, plural) : t(key, params)
      }
    }
    return rueckfall
  }

  /**
   * Warum der Pruefdienst nichts geprueft hat, als Satz in der Sprache der
   * Oberflaeche. Antworten ohne Code (aeltere Server) zeigen den Wortlaut.
   */
  function pruefdienstUrsache(
    reason: { code: string; params: Record<string, string | number> } | null | undefined,
    wortlaut: string | null
  ): string {
    if (reason !== null && reason !== undefined) {
      const key = `pruefdienst.${reason.code}`
      // Der Satz setzt seinen eigenen Punkt; ein Wortlaut mit Punkt ergaebe „.).“.
      const params = Object.fromEntries(
        Object.entries(reason.params).map(([k, v]) => [k, typeof v === 'string' ? ohneSchlusspunkt(v) : v])
      )
      if (te(key)) return t(key, params)
    }
    return t('pruefdienst.other', { detail: ohneSchlusspunkt(wortlaut ?? '') })
  }

  function ohneSchlusspunkt(text: string): string {
    return text.replace(/[\s.]+$/u, '')
  }

  function mitSchlusspunkt(text: string): string {
    return /[.!?…]\s*$/u.test(text) ? text : `${text.trimEnd()}.`
  }

  /**
   * Bausteine, die der Server als deutsche Beschriftung mitschickt, in der
   * Sprache der Oberflaeche.
   *
   * Der Mappingkern setzt in manche Saetze die Beschriftung eines Ziels oder
   * Schritts ein (`ziel`, `label`) und beschreibt Typen in Worten
   * (`erwartet`, `bekommen`). Die Saetze selbst waren uebersetzt, die
   * Bausteine nicht: In der englischen Oberflaeche stand „“35 mm” is not a
   * permitted value for “Format (alle Traegerklassen)”“ (Vorabpruefung zu #10,
   * 18.12.2026). Ersetzt wird ueber den Schluessel, den der Server daneben
   * schickt (`zielKey`, `opKey`, `erwartetTyp`, `bekommenTyp`), sonst ueber
   * `targetField`. Ohne Uebersetzung bleibt der mitgeschickte Wert.
   */
  function sprachBausteine(p: Bausteine, zielFeld?: string): Bausteine {
    const out: Bausteine = { ...p }
    const zielKey = typeof p['zielKey'] === 'string' && p['zielKey'] !== '' ? p['zielKey'] : zielFeld
    if (zielKey !== undefined && zielKey !== '' && te(`mapping.targets.${zielKey}`)) {
      const name = t(`mapping.targets.${zielKey}`)
      if ('ziel' in out) out['ziel'] = name
      if ('label' in out && !('opKey' in out)) out['label'] = name
    }
    const op = p['opKey']
    if (typeof op === 'string' && te(`mapping.op.${op}`)) out['label'] = t(`mapping.op.${op}`)
    for (const [roh, ziel] of [['erwartetTyp', 'erwartet'], ['bekommenTyp', 'bekommen']] as const) {
      const typ = p[roh]
      if (typeof typ === 'string' && te(`mapping.checkTyp.${typ}`)) out[ziel] = t(`mapping.checkTyp.${typ}`)
    }
    // `chain.order` nennt Schritte mit ihrem Kurznamen.
    for (const name of ['nachschlag', 'davor'] as const) {
      const wert = p[name]
      if (typeof wert === 'string' && te(`mapping.op.${wert}`)) out[name] = t(`mapping.op.${wert}`)
    }
    return out
  }

  function zielnameVorgabe(key: string): string {
    const i18nKey = `mapping.targets.${key}`
    return te(i18nKey) ? t(i18nKey) : key
  }

  function meldung(m: MappingMessage): string {
    const key = `mapping.checkMsg.${codeSchluessel(String(m.code))}`
    if (!te(key)) return m.text ?? m.code
    return t(key, sprachBausteine({ ...(m.params ?? {}) }))
  }

  function hinweis(h: CompletenessHint): string {
    // hint.noItem -> records.hint.noItem
    const key = `records.${h.code}`
    return te(key) ? t(key) : h.text
  }

  /** Eine Beanstandung aus Pruefbericht, Pruefdienst oder Datensatzeditor. */
  function befund(issue: ValidationIssue): string {
    const code = issue.code ?? ''
    if (issue.params === undefined && BRAUCHT_BAUSTEINE.has(code)) return issue.message
    const p: Bausteine = bausteine(
      {
        column: issue.sourceField ?? '',
        value: issue.value ?? ''
      },
      issue.params,
      // Die Praesentationsangaben des Dienstes fuellen, was der Vertrag
      // absichtlich offenlaesst (`kind`, `field`, `missing`, `value`). Sie
      // stehen hinter `params`, damit der Vertrag Vorrang behaelt, falls
      // beide denselben Schluessel nennen.
      issue.display
    )
    // Betrifft den ganzen Datensatz: eigener Satz (`…__record`), sonst bleibt
    // der Akkusativ als Rueckfall fuer Saetze, in die er passt.
    Object.assign(p, sprachBausteine(p, issue.targetField))
    const ganzerSatz = p['field'] === ''
    if (ganzerSatz) p['field'] = t('imports.issue.wholeRecord')
    const feldKey = p['feldKey']
    if (typeof feldKey === 'string' && te(`imports.issueField.${feldKey}`)) p['feld'] = t(`imports.issueField.${feldKey}`)

    if (code.startsWith('parse_')) {
      const d = diagnose({ code, params: issue.params, message: issue.message, hint: '' } as DiagnosticEntry)
      return d.text === issue.message ? issue.message : `${d.text} ${d.hint}`.trim()
    }

    const s = satz(code, p, issue.message, BERICHT, true, ganzerSatz)
    // Gebuendelte Hinweise tragen Zahl und Beispiele; der Rueckfall hat sie
    // schon im Satz, der uebersetzte bekommt sie angehaengt.
    const count = issue.params?.['count']
    if (s === issue.message || typeof count !== 'number') return s
    const beispiele = String(issue.params?.['beispiele'] ?? '')
    const zeilen = String(issue.params?.['zeilen'] ?? '')
    // Ein Sammelsatz (`kind: 'sammel'`) nennt die Zahl schon selbst.
    const sammel = issue.params?.['kind'] === 'sammel'
    return [
      // „Betrifft …“ ist ein eigener Satz; ohne Punkt davor liefen beide ineinander.
      mitSchlusspunkt(s),
      ...(sammel ? [] : [t('imports.issueText.betrifft', { count }, count)]),
      ...(zeilen !== '' ? [t('imports.issueText.zeilen', { zeilen })] : []),
      ...(beispiele !== '' ? [t('imports.issueText.beispiele', { beispiele })] : [])
    ].join(' ')
  }

  /** Eine Beanstandung des Zuordnungseditors (Checks, Zweigansicht). */
  function pruefung(check: MappingCheck, zielname: (key: string) => string = zielnameVorgabe): string {
    return satz(check.code, sprachBausteine({
      field: check.targetField !== undefined ? zielname(check.targetField) : '',
      column: check.sourceField ?? '',
      value: check.value ?? '',
      n: check.count ?? 0,
      // Bausteine, die der Mappingkern mitschickt — ohne sie muesste der
      // deutsche Serversatz stehen bleiben.
      ...(check.params ?? {})
    }, check.targetField), check.message, ['mapping.checkMsg'], false)
  }

  /** Ein Befund der zeilengenauen Diagnose: Satz und Loesungshinweis. */
  function diagnose(entry: DiagnosticEntry): { text: string; hint: string } {
    const p: Bausteine = { ...(entry.params ?? {}) }
    if (p['delimiter'] === '\t') p['delimiter'] = t('imports.issue.tab')
    else if (typeof p['delimiter'] === 'string') p['delimiter'] = `„${p['delimiter']}“`
    const text = satz(entry.code, p, entry.message, ['imports.diagText'])
    const hintKey = entry.code ? `imports.diagHint.${codeSchluessel(entry.code)}` : ''
    const hint = hintKey !== '' && te(hintKey) ? t(hintKey, p) : entry.hint
    return { text, hint }
  }

  return { meldung, hinweis, befund, pruefung, diagnose, pruefdienstUrsache }
}
