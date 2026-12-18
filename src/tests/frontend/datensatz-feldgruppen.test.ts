/*
 * Sieben Feldgruppen an Manifestation und Exemplar im Datensatzeditor (#32).
 *
 * Die Zuordnung konnte weitere Titel, Ereignisse, Weblinks und die Laenge
 * schon fuellen; der Editor reichte sie nur durch. Jetzt fuehrt er sie, und
 * dabei darf nichts verloren gehen, was er weiterhin nicht zeigt (Ort und
 * Beteiligte eines Ereignisses, Genauigkeit einer Laenge).
 */
import { describe, expect, it } from 'vitest'
import {
  emptyEvent, emptyItem, emptyManifestation, emptyTitle, emptyValue, ITEM_EVENT_CATEGORIES,
  MANIFESTATION_EVENT_CATEGORIES, parseRecord, serializeRecord
} from '../../app/components/records/model'
import type { EditorConfig } from '../../app/components/records/types'

const config: EditorConfig = {
  schemaVersion: null,
  schemaError: null,
  enums: {},
  subjectKinds: [],
  activityCategories: [],
  eventCategories: [],
  resourceTypes: {},
  targets: []
}

const ort = { category: 'avefi:GeographicName', has_name: 'Berlin' }

function datensatz() {
  return {
    work: {
      category: 'avefi:WorkVariant', type: 'Monographic',
      has_primary_title: { has_name: 'T', type: 'PreferredTitle' },
      has_event: [
        { category: 'avefi:ProductionEvent', has_date: '1927' },
        { category: 'avefi:PublicationEvent', type: 'ReleaseEvent', has_date: '1927-01-10', located_in: [ort] }
      ]
    },
    manifestations: [{
      category: 'avefi:Manifestation',
      is_manifestation_of: [],
      has_primary_title: { has_name: 'M', type: 'TitleProper' },
      has_alternative_title: [{ has_name: 'Metropolis (US)', type: 'TranslatedTitle' }],
      has_event: [{ category: 'avefi:PublicationEvent', type: 'ReleaseEvent', has_date: '1927', located_in: [ort] }],
      has_webresource: ['https://example.org/m/1']
    }],
    items: [{
      category: 'avefi:Item',
      is_item_of: { id: 'm' },
      has_alternative_title: [{ has_name: 'Rolle 1', type: 'SearchTitle' }],
      has_event: [
        { category: 'avefi:PreservationEvent', type: 'DigitisationEvent', has_date: '2019' },
        { category: 'avefi:ManufactureEvent', has_date: '1951' }
      ],
      has_webresource: ['https://example.org/i/1'],
      has_extent: { has_value: 1250, has_unit: 'Metre', has_precision: 'Approximate' }
    }]
  } as never
}

describe('Lesen und unveraendert Zurueckschreiben', () => {
  it('fuehrt alle sieben Feldgruppen', () => {
    const ui = parseRecord(datensatz(), config)
    const m = ui.manifestations[0]!
    const it = ui.items[0]!
    expect(m.altTitles.map((t) => t.has_name)).toEqual(['Metropolis (US)'])
    expect(m.events.map((e) => [e.category, e.type, e.has_date])).toEqual([['avefi:PublicationEvent', 'ReleaseEvent', '1927']])
    expect(m.webresources.map((v) => v.value)).toEqual(['https://example.org/m/1'])
    expect(it.altTitles.map((t) => t.type)).toEqual(['SearchTitle'])
    expect(it.events.map((e) => e.category)).toEqual(['avefi:PreservationEvent', 'avefi:ManufactureEvent'])
    expect(it.webresources.map((v) => v.value)).toEqual(['https://example.org/i/1'])
    expect([it.extent.value, it.extent.unit]).toEqual(['1250', 'Metre'])
  })

  it('schreibt einen unberuehrten Datensatz gleich zurueck', () => {
    const vorher = datensatz() as { manifestations: unknown[]; items: unknown[] }
    const nachher = serializeRecord(parseRecord(datensatz(), config), config)
    expect(nachher.manifestations).toEqual(vorher.manifestations)
    expect(nachher.items).toEqual(vorher.items)
  })

  it('behaelt Ort und Beteiligte eines Ereignisses, die der Editor nicht zeigt', () => {
    const nachher = serializeRecord(parseRecord(datensatz(), config), config)
    const werk = (nachher.work as { has_event: Array<Record<string, unknown>> }).has_event
    // Bis zum 19.12.2026 fiel located_in an Ereignissen ausser der Produktion weg.
    expect(werk[1]).toEqual({ category: 'avefi:PublicationEvent', type: 'ReleaseEvent', has_date: '1927-01-10', located_in: [ort] })
    const m = (nachher.manifestations[0] as { has_event: unknown[] }).has_event
    expect(m[0]).toMatchObject({ located_in: [ort] })
  })

  it('laesst ein Ereignis ohne Typ und Datum stehen, wenn es noch einen Ort traegt', () => {
    const ui = parseRecord(datensatz(), config)
    ui.manifestations[0]!.events[0]!.type = ''
    ui.manifestations[0]!.events[0]!.has_date = ''
    const m = serializeRecord(ui, config).manifestations[0] as { has_event: unknown[] }
    expect(m.has_event).toEqual([{ category: 'avefi:PublicationEvent', located_in: [ort] }])
  })
})

describe('Bearbeiten', () => {
  it('nimmt neue Titel, Ereignisse und Weblinks auf und laesst leere weg', () => {
    const ui = parseRecord(datensatz(), config)
    const m = ui.manifestations[0]!
    const t = emptyTitle('AlternativeTitle'); t.has_name = 'Zweiter Titel'
    m.altTitles.push(t, emptyTitle('AlternativeTitle'))
    const e = emptyEvent('avefi:ManufactureEvent'); e.has_date = '1960'
    m.events.push(e, emptyEvent('avefi:PreservationEvent'))
    const w = emptyValue(); w.value = ' https://example.org/m/2 '
    m.webresources.push(w, emptyValue())
    const out = serializeRecord(ui, config).manifestations[0] as Record<string, unknown[]>
    expect(out.has_alternative_title).toHaveLength(2)
    expect(out.has_event).toEqual([
      { category: 'avefi:PublicationEvent', type: 'ReleaseEvent', has_date: '1927', located_in: [ort] },
      { category: 'avefi:ManufactureEvent', has_date: '1960' }
    ])
    expect(out.has_webresource).toEqual(['https://example.org/m/1', 'https://example.org/m/2'])
  })

  it('schreibt die Laenge als Zahl und behaelt die Genauigkeit', () => {
    const ui = parseRecord(datensatz(), config)
    ui.items[0]!.extent.value = '312,5'
    ui.items[0]!.extent.unit = 'Feet'
    const it = serializeRecord(ui, config).items[0] as { has_extent: unknown }
    expect(it.has_extent).toEqual({ has_precision: 'Approximate', has_value: 312.5, has_unit: 'Feet' })
  })

  it('laesst die Laenge weg, wenn das Feld leer ist, und laesst Unsinn zur Pruefung stehen', () => {
    const ui = parseRecord(datensatz(), config)
    ui.items[0]!.extent.value = ''
    expect((serializeRecord(ui, config).items[0] as Record<string, unknown>).has_extent).toBeUndefined()
    ui.items[0]!.extent.value = 'etwa 300'
    expect((serializeRecord(ui, config).items[0] as { has_extent: { has_value: unknown } }).has_extent.has_value).toBe('etwa 300')
  })

  it('legt neue Manifestationen und Exemplare mit leeren Gruppen an', () => {
    const m = emptyManifestation('X')
    const it = emptyItem('X')
    expect([m.altTitles, m.events, m.webresources]).toEqual([[], [], []])
    expect([it.altTitles, it.events, it.webresources, it.extent.value]).toEqual([[], [], [], ''])
  })

  it('bietet je Ebene die vereinbarten Ereignisarten an', () => {
    expect([...MANIFESTATION_EVENT_CATEGORIES]).toContain('avefi:PublicationEvent')
    expect([...ITEM_EVENT_CATEGORIES]).toEqual(['avefi:PreservationEvent', 'avefi:ManufactureEvent'])
  })
})
