/*
 * GET /api/imports/:id/avefi.json — die erzeugte AVefi-Datei.
 *
 * Ein Stand, der nicht gegen das Schema geprueft ist, geht trotzdem heraus:
 * Zur Fehlersuche braucht man genau ihn. Er wird aber eindeutig gekennzeichnet
 * — im Dateinamen, im Kopf der Antwort und in der Oberflaeche —, damit er
 * nicht versehentlich als Lieferung weitergereicht wird.
 *
 * Handbearbeitungen (#28): Die Datei der Konvertierung kennt sie nicht. Bis zum
 * 16.12.2026 ging trotzdem genau diese Datei heraus, und Aenderungen aus dem
 * Datensatzeditor fehlten im Export (Luca Wollny, 22.10.2026). Ist ein Datensatz
 * bearbeitet, entsteht die Datei deshalb beim Herunterladen aus der Tabelle
 * `records`, die auch der Editor schreibt. Ohne Bearbeitung bleibt es bei der
 * Datei der Konvertierung, zeichengenau wie bisher.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { db } from '../../../db'
import { avefiPath, avefiTextStrom } from '../../../lib/storage'
import { avefiNodesOfImport, countEdited } from '../../../lib/records'
import type { ExtendedImportReport } from '../../../lib/imports'
import { fail, ownedImport } from '../_lib'

export default defineEventHandler(async (event) => {
  const { row } = await ownedImport(event)
  const path = avefiPath(row.id)

  const info = await stat(path).catch(() => null)
  if (info === null || info.size === 0) {
    throw fail(404, 'no_avefi', {}, 'Noch keine AVefi-Datei vorhanden.')
  }

  const report = (row.report_json ?? null) as ExtendedImportReport | null
  const errors = (report?.issues ?? []).filter((i) => i.severity === 'error').length
  const bearbeitung = await countEdited(db(), row.id)
  // Ein bearbeiteter Datensatz zaehlt nur als geprueft, wenn er beim letzten
  // Speichern ohne Fehler durch den Pruefdienst ging.
  const validated = row.status === 'converted' && errors === 0 && bearbeitung.unchecked === 0

  const name = validated
    ? `avefi-${row.id}.json`
    : `avefi-${row.id}.NICHT-VALIDIERT.json`

  setHeader(event, 'content-type', 'application/json; charset=utf-8')
  setHeader(event, 'content-disposition', `attachment; filename="${name}"`)
  // Maschinenlesbare Kennzeichnung fuer alles, was die Datei weiterverarbeitet.
  setHeader(event, 'x-avefi-validated', validated ? 'true' : 'false')
  setHeader(event, 'x-avefi-import', row.id)
  setHeader(event, 'x-avefi-edited', String(bearbeitung.edited))

  if (bearbeitung.edited > 0) {
    return sendStream(event, Readable.from(avefiTextStrom(avefiNodesOfImport(db(), row.id))))
  }
  setHeader(event, 'content-length', info.size)
  return sendStream(event, createReadStream(path))
})
