/*
 * Export nach Handbearbeitung (#28).
 *
 * Luca Wollny am 22.10.2026: Aenderungen aus dem Datensatzeditor erscheinen in
 * der JSON-Vorschau, aber nicht im AVefi-Export. Der Export las die Datei der
 * Konvertierung, der Editor schreibt in die Tabelle `records`. Jetzt entsteht
 * der Export nach einer Bearbeitung aus der Tabelle — im selben Format wie die
 * Datei der Konvertierung.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AvefiWriter, avefiPath, avefiTextStrom } from '../../server/lib/storage.js'
import { avefiNodesOfImport, type RecordPayload } from '../../server/lib/records.js'

const werk = (n: number, titel: string) => ({
  category: 'avefi:WorkVariant',
  has_primary_title: { has_name: titel, type: 'PreferredTitle' },
  has_identifier: [{ category: 'avefi:LocalResource', id: `r${n}_work` }]
})
const manifestation = (n: number) => ({
  category: 'avefi:Manifestation',
  is_manifestation_of: [{ category: 'avefi:LocalResource', id: `r${n}_work` }]
})
const exemplar = (n: number, format: string) => ({
  category: 'avefi:Item',
  has_format: [{ category: 'avefi:Video', type: format }],
  is_item_of: { category: 'avefi:LocalResource', id: `r${n}_manifestation` }
})

function datensatz(id: number, avefi: RecordPayload['avefi']): { id: number; data_json: RecordPayload } {
  return { id, data_json: { avefi, source: { file: 'x.csv', row: id } } }
}

/** Ein Ersatz fuer postgres: liefert Zeilen mit id > nach, hoechstens `seite`. */
function tabelle(zeilen: Array<{ id: number; data_json: RecordPayload }>): { sql: Sql; abfragen: number } {
  const zustand = { abfragen: 0 }
  const sql = ((_: TemplateStringsArray, _import: string, nach: number, seite: number) => {
    zustand.abfragen++
    return Promise.resolve(zeilen.filter((z) => z.id > nach).sort((a, b) => a.id - b.id).slice(0, seite))
  }) as unknown as Sql
  return { sql, get abfragen() { return zustand.abfragen } }
}

async function text(strom: AsyncIterable<string>): Promise<string> {
  let out = ''
  for await (const teil of strom) out += teil
  return out
}

let ordner = ''
const vorher = process.env.FILES_PATH
beforeAll(async () => {
  ordner = await mkdtemp(join(tmpdir(), 'avefi-export-'))
  process.env.FILES_PATH = ordner
})
afterAll(async () => {
  if (vorher === undefined) delete process.env.FILES_PATH
  else process.env.FILES_PATH = vorher
  await rm(ordner, { recursive: true, force: true })
})

describe('Export aus den Datensaetzen', () => {
  const zeilen = [
    datensatz(1, { work: werk(1, 'Metropolis'), manifestations: [manifestation(1)], items: [exemplar(1, 'VHS')] }),
    datensatz(2, { work: werk(2, 'Nosferatu'), manifestations: [manifestation(2)], items: [] })
  ]

  it('ist zeichengleich mit der Datei der Konvertierung, solange nichts geaendert ist', async () => {
    const writer = await AvefiWriter.open('gleich')
    for (const z of zeilen) {
      const a = z.data_json.avefi
      await writer.write([a.work, ...a.manifestations, ...a.items])
    }
    await writer.close()
    const datei = await readFile(avefiPath('gleich'), 'utf8')

    expect(await text(avefiTextStrom(avefiNodesOfImport(tabelle(zeilen).sql, 'imp')))).toBe(datei)
  })

  it('enthaelt die Aenderung aus dem Editor', async () => {
    const bearbeitet = [
      datensatz(1, { work: werk(1, 'Metropolis'), manifestations: [manifestation(1)], items: [exemplar(1, 'Betacam')] }),
      zeilen[1]!
    ]
    const json = JSON.parse(await text(avefiTextStrom(avefiNodesOfImport(tabelle(bearbeitet).sql, 'imp'))))
    expect(json).toHaveLength(5)
    expect(json[2].has_format[0].type).toBe('Betacam')
  })

  it('liest seitenweise und laesst ein leeres Werk weg', async () => {
    const viele = Array.from({ length: 7 }, (_, i) => datensatz(i + 1, {
      work: i === 6 ? {} : werk(i + 1, `Film ${i + 1}`), manifestations: [manifestation(i + 1)], items: []
    }))
    const t = tabelle(viele)
    const knoten: unknown[] = []
    for await (const k of avefiNodesOfImport(t.sql, 'imp', 3)) knoten.push(k)

    expect(knoten).toHaveLength(13)
    expect(t.abfragen).toBe(4)
  })

  it('eine leere Tabelle ergibt ein leeres Feld', async () => {
    expect(await text(avefiTextStrom(avefiNodesOfImport(tabelle([]).sql, 'imp')))).toBe('[]\n')
  })
})
