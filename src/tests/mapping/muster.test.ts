/*
 * Mit Muster zerlegen (Goodie vom 11.12.2026).
 *
 * Eine Mischzelle wie „Regie: Fritz Lang / Kamera: Karl Freund“ soll auf
 * mehrere Ziele gehen. Dafuer gibt es benannte Gruppen, „Wert passt nicht:
 * leer lassen“, den Zerlege-Assistenten und zwei Pruefungen am Muster selbst.
 * Die Beispielzeilen sind ausgedacht und den Mischzellen typischer
 * Lieferungen nachempfunden.
 */

import { describe, expect, it } from 'vitest'
import { chainType, runChain } from '../../server/lib/mapping/transform.js'
import { gruppenDes, riskantesMuster } from '../../server/lib/mapping/muster.js'
import { musterGruppen, musterTest, zerlegeSchritt } from '../../server/lib/mapping/musterTest.js'
import { buildPreview } from '../../server/lib/mapping/preview.js'
import { emptyMapping } from '../../server/lib/mapping/profile.js'
import { staticCheck } from '../../server/lib/mapping/runner.js'
import { ProfileRun } from '../../server/lib/converters/mappingBridge.js'
import { IssueCollector } from '../../server/lib/converters/types.js'
import { testSchema } from './fixtures.js'
import type { MappingJson, TransformStep } from '#shared/types/domain'

const MUSTER = '^Regie: (?<regie>[^/]+?)\\s*(?:/\\s*Kamera: (?<kamera>.+))?$'
const WERTE = [
  'Regie: Fritz Lang / Kamera: Karl Freund',
  'Regie: Lotte Reiniger',
  'Regie: Slatan Dudow / Kamera: Günther Krampf',
  '1931, 12 Min., s/w'
]

function lauf(chain: TransformStep[], value: string) {
  return runChain(chain, value)
}

describe('Regulaerer Ausdruck: benannte Gruppen', () => {
  it('loest eine benannte Gruppe heraus', () => {
    const r = lauf([{ op: 'regex', pattern: MUSTER, capture: 'kamera' }], WERTE[0]!)
    expect(r.value).toBe('Karl Freund')
    expect(r.errors).toEqual([])
  })

  it('nimmt eine Nummer auch als Text an, wie sie das Textfeld speichert', () => {
    expect(lauf([{ op: 'regex', pattern: '(\\d{4})', capture: '1' }], 'Berlin 1927').value).toBe('1927')
    // Gespeicherte Zahlen aus aelteren Profilen gelten unveraendert.
    expect(lauf([{ op: 'regex', pattern: '(\\d{4})', capture: 1 }], 'Berlin 1927').value).toBe('1927')
  })

  it('liefert eine optionale Gruppe ohne Inhalt leer und ohne Meldung', () => {
    const r = lauf([{ op: 'regex', pattern: MUSTER, capture: 'kamera' }], WERTE[1]!)
    expect(r.value).toBe('')
    expect(r.errors).toEqual([])
  })

  it('kennt benannte Gruppen auch bei „Nur wenn“', () => {
    const r = lauf([{ op: 'only', pattern: '^\\[(?<titel>.*)\\]$', capture: 'titel' }], '[ohne Titel]')
    expect(r.value).toBe('ohne Titel')
  })
})

describe('Wert passt nicht: leer lassen', () => {
  it('beanstandet ohne Angabe wie bisher', () => {
    const r = lauf([{ op: 'regex', pattern: MUSTER, capture: 'regie' }], WERTE[3]!)
    expect(r.value).toBe('')
    expect(r.errors.map((e) => e.code)).toEqual(['transform.noMatch'])
  })

  it('meldet mit „leer lassen“ nur einen Hinweis', () => {
    const r = lauf([{ op: 'regex', pattern: MUSTER, capture: 'regie', onNoMatch: 'empty' }], WERTE[3]!)
    expect(r.value).toBe('')
    expect(r.errors).toEqual([
      { code: 'transform.patternNoMatch', params: { wert: WERTE[3], muster: MUSTER }, severity: 'info' }
    ])
  })

  it('laesst leere Zellen still', () => {
    const r = lauf([{ op: 'regex', pattern: MUSTER, capture: 'regie', onNoMatch: 'empty' }], '  ')
    expect(r.errors).toEqual([])
  })
})

describe('Pruefung am Muster', () => {
  it('beanstandet eine Gruppe, die es nicht gibt (Nummer und Name)', () => {
    const nummer = chainType([{ op: 'regex', pattern: '(a)(b)', capture: 3 }])
    expect(nummer.errors.map((e) => e.code)).toEqual(['transform.unknownGroup'])
    expect(nummer.errors[0]!.params).toMatchObject({ gruppe: '3', vorhanden: '1, 2' })

    const name = chainType([{ op: 'regex', pattern: MUSTER, capture: 'schnitt' }])
    expect(name.errors[0]!.params).toMatchObject({ gruppe: 'schnitt', vorhanden: '1, 2, regie, kamera' })
  })

  it('laesst vorhandene Gruppen und Gruppe 0 in Ruhe', () => {
    expect(chainType([{ op: 'regex', pattern: '(a)(b)', capture: 2 }]).errors).toEqual([])
    expect(chainType([{ op: 'regex', pattern: '(a)(b)', capture: 0 }]).errors).toEqual([])
    expect(chainType([{ op: 'regex', pattern: MUSTER, capture: 'kamera' }]).errors).toEqual([])
  })

  it('meldet riskante Muster mit verschachtelter Wiederholung', () => {
    expect(riskantesMuster('(a+)+$')).toBe(true)
    expect(riskantesMuster('^(\\w*\\s?)*$')).toBe(true)
    expect(riskantesMuster('(?:x+y?){2,}')).toBe(true)
    expect(riskantesMuster('((ab)+c)*')).toBe(true)
    expect(chainType([{ op: 'regex', pattern: '(a+)+$' }]).errors.map((e) => e.code)).toEqual(['transform.riskyRegex'])
  })

  it('haelt gewoehnliche Muster nicht fuer riskant', () => {
    expect(riskantesMuster(MUSTER)).toBe(false)
    expect(riskantesMuster('^\\[([^\\[\\]]*)\\]$')).toBe(false)
    expect(riskantesMuster('(\\d{4})')).toBe(false)
    expect(riskantesMuster('(ab){2}')).toBe(false)
    // In einer Zeichenklasse ist + ein Zeichen, kein Quantor.
    expect(riskantesMuster('([+*]x)+')).toBe(false)
    expect(riskantesMuster('(\\+x)+')).toBe(false)
  })

  it('zaehlt Gruppen und Namen', () => {
    expect(gruppenDes(MUSTER)).toEqual({ anzahl: 2, namen: ['regie', 'kamera'] })
    expect(gruppenDes('(?:a)(b)')).toEqual({ anzahl: 1, namen: [] })
    expect(gruppenDes('(')).toBeNull()
  })

  it('kommt als Warnung in der statischen Pruefung an, nicht als Sperre', () => {
    const m = emptyMapping(['Angaben'], '1.2.3')
    m.columns['Angaben'] = {
      pre: [],
      targets: [{ target: 'work.activity.directing', post: [{ op: 'regex', pattern: MUSTER, capture: 'schnitt' }] }]
    }
    const c = staticCheck(m, testSchema).find((x) => x.code === 'transform.unknownGroup')
    expect(c?.severity).toBe('warning')
  })
})

describe('Zerlege-Assistent', () => {
  it('nennt die Gruppen in Musterreihenfolge, benannte mit Namen', () => {
    expect(musterGruppen(MUSTER)).toEqual([
      { key: 'regie', nummer: 1, name: 'regie' },
      { key: 'kamera', nummer: 2, name: 'kamera' }
    ])
    expect(musterGruppen('(\\d{4}), (?<laenge>\\d+) Min\\., ([^,]+)$')).toEqual([
      { key: '1', nummer: 1, name: null },
      { key: 'laenge', nummer: 2, name: 'laenge' },
      { key: '3', nummer: 3, name: null }
    ])
    // Eine Klammer in einer Zeichenklasse oder maskiert ist keine Gruppe.
    expect(musterGruppen('[(]x\\((y)')).toEqual([{ key: '1', nummer: 1, name: null }])
  })

  it('testet mit demselben Schritt, den er anlegt', () => {
    const r = musterTest(MUSTER, false, WERTE)
    expect(r.ok).toBe(true)
    expect(r.passt).toBe(3)
    expect(r.von).toBe(4)
    expect(r.zeilen[0]!.teile).toEqual({ regie: 'Fritz Lang', kamera: 'Karl Freund' })
    expect(r.zeilen[1]!.teile).toEqual({ regie: 'Lotte Reiniger', kamera: '' })
    expect(r.zeilen[3]).toMatchObject({ passt: false, teile: { regie: '', kamera: '' } })
    expect(r.gruppen[0]!.schritt).toEqual(zerlegeSchritt(MUSTER, false, 'regie'))
    expect(r.gruppen[0]!.schritt).toEqual({ op: 'regex', pattern: MUSTER, capture: 'regie', onNoMatch: 'empty' })
  })

  it('testet hinter der gemeinsamen Kette, Listen elementweise', () => {
    const r = musterTest('^(?<jahr>\\d{4})$', false, ['1931 | 1932'], [{ op: 'split', sep: '|' }])
    expect(r.zeilen.map((z) => z.teile['jahr'])).toEqual(['1931', '1932'])
  })

  it('beachtet Gross- und Kleinschreibung nur auf Wunsch', () => {
    expect(musterTest('^regie: (?<r>.+)$', false, ['Regie: X']).passt).toBe(0)
    const r = musterTest('^regie: (?<r>.+)$', true, ['Regie: X'])
    expect(r.passt).toBe(1)
    expect(r.gruppen[0]!.schritt).toMatchObject({ flags: 'i' })
  })

  it('fuehrt ein riskantes Muster nicht aus, nennt aber die Gruppen', () => {
    const r = musterTest('^(?<w>(a+)+)$', false, ['a'.repeat(40) + '!'])
    expect(r).toMatchObject({ ok: true, riskant: true, zeilen: [], von: 0 })
    expect(r.gruppen.map((g) => g.key)).toEqual(['w', '2'])
  })

  it('meldet ein ungueltiges, leeres oder zu langes Muster', () => {
    expect(musterTest('(', false, WERTE)).toMatchObject({ ok: false })
    expect(musterTest('  ', false, WERTE)).toMatchObject({ ok: false, fehler: 'leer' })
    expect(musterTest('a'.repeat(501), false, WERTE)).toMatchObject({ ok: false, fehler: 'zuLang' })
  })
})

/** Ein Profil, wie es der Assistent mit zwei Gruppen anlegt. */
function zerlegt(): MappingJson {
  const m = emptyMapping(['Angaben'], '1.2.3')
  m.columns['Angaben'] = {
    pre: [],
    targets: [
      { target: 'work.activity.directing', post: [zerlegeSchritt(MUSTER, false, 'regie')] },
      { target: 'work.activity.cinematography', post: [zerlegeSchritt(MUSTER, false, 'kamera')] }
    ]
  }
  return m
}

describe('Bilanz in Editor und Pruefbericht', () => {
  it('zeigt im Editor, auf wie viele Zeilen das Muster passt', () => {
    const p = buildPreview(
      { columns: ['Angaben'], rows: WERTE.map((Angaben) => ({ Angaben })) },
      zerlegt(),
      { schema: testSchema }
    )
    const luecke = p.checks.find((c) => c.code === 'data.patternGap')
    expect(luecke?.severity).toBe('warning')
    // Gezaehlt wird ueber alle Zeilen der Stichprobe, nicht nur ueber die
    // drei Beispiele: Die nicht passende vierte Zeile waere sonst unsichtbar.
    expect(luecke?.params).toMatchObject({ n: 3, zeilen: 4, ohne: 1, beispiele: '4' })
  })

  it('meldet die Bilanz als Hinweis, wenn alles passt', () => {
    const p = buildPreview(
      { columns: ['Angaben'], rows: WERTE.slice(0, 3).map((Angaben) => ({ Angaben })) },
      zerlegt(),
      { schema: testSchema }
    )
    expect(p.checks.find((c) => c.code === 'data.patternBalance')?.params).toMatchObject({ zeilen: 3, ohne: 0 })
  })

  it('fasst im Pruefbericht zusammen und zaehlt jede Zeile einmal, nicht je Zweig', () => {
    const run = new ProfileRun(zerlegt(), { schema: testSchema })
    const collector = new IssueCollector()
    const zeilen = [...WERTE, 'Laufzeit 90 Min.', 'Regie: Ella Bergmann-Michel']
    zeilen.forEach((Angaben, i) => collector.addAll(run.runRow({ Angaben }, `r${i + 1}`, i + 2).issues))
    const hinweise = collector.all().filter((i) => i.code === 'transform.patternNoMatch')
    expect(hinweise).toHaveLength(1)
    expect(hinweise[0]).toMatchObject({ severity: 'info', sourceField: 'Angaben' })
    expect(hinweise[0]!.params).toMatchObject({ count: 2, zeilen: '5–6' })
    // Keine Warnung, kein Fehler aus der Kette: Die Zeilen sind nicht falsch,
    // sie haben diesen Teil nur nicht.
    expect(collector.all().some((i) => i.code === 'transform.noMatch')).toBe(false)
  })
})

describe('Semikolon-CSV mit Mischzellen', () => {
  it('erkennt das Semikolon und liest Zellen mit Schraegstrich und Komma als einen Wert', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { streamTableRows } = await import('../../server/lib/converters/table.js')
    const dir = await mkdtemp(join(tmpdir(), 'muster-'))
    const datei = join(dir, 'mischzellen.csv')
    await writeFile(datei, [
      'Titel;Angaben;Technik',
      'Metropolis;Regie: Fritz Lang / Kamera: Karl Freund;"35 mm, s/w"',
      'Kuhle Wampe;Regie: Slatan Dudow;"35 mm; Ton"'
    ].join('\n'))
    const zeilen: Array<Record<string, string>> = []
    for await (const { row } of streamTableRows(datei, 'csv')) zeilen.push(row as Record<string, string>)
    expect(zeilen).toHaveLength(2)
    expect(zeilen[0]!['Angaben']).toBe('Regie: Fritz Lang / Kamera: Karl Freund')
    expect(zeilen[1]!['Technik']).toBe('35 mm; Ton')
    expect(lauf([zerlegeSchritt(MUSTER, false, 'kamera')], zeilen[0]!['Angaben']!).value).toBe('Karl Freund')
  })
})
