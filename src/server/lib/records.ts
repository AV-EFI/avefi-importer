/*
 * Datenzugriff fuer erzeugte Datensaetze.
 *
 * data_json haelt den vollstaendigen AVefi-Datensatz samt Herkunft; die
 * Listenspalten (Titel, Jahr, Art, Zaehler) sind daraus abgeleitet und dienen
 * nur der Anzeige und Sortierung.
 */
import type { Sql } from 'postgres'
import type { RecordRow } from '#shared/types/domain'
import type { AvefiNode, SourceInfo } from './converters/types'
import { completeness, workDisplay } from './converters/avefi'

/** Was in data_json steht. */
export interface RecordPayload {
  avefi: {
    work: AvefiNode
    manifestations: AvefiNode[]
    items: AvefiNode[]
  }
  source: SourceInfo
  /**
   * Ergebnis der Pruefung beim letzten Speichern im Editor (#28). Fehlt bei
   * konvertierten und bei vor dem 16.12.2026 bearbeiteten Datensaetzen; ein
   * bearbeiteter Datensatz ohne Eintrag gilt als ungeprueft.
   */
  pruefung?: { ok: boolean; at: string }
}

export async function deleteRecordsOfImport(sql: Sql, importId: string): Promise<void> {
  await sql`DELETE FROM records WHERE import_id = ${importId}`
}

export interface NewRecord {
  work: AvefiNode
  manifestations: AvefiNode[]
  items: AvefiNode[]
  source: SourceInfo
}

function toRow(importId: string, rec: NewRecord): Record<string, unknown> {
  const nodes = [rec.work, ...rec.manifestations, ...rec.items]
  const display = workDisplay(rec.work)
  const payload: RecordPayload = {
    avefi: { work: rec.work, manifestations: rec.manifestations, items: rec.items },
    source: rec.source
  }
  return {
    import_id: importId,
    work_title: display.title,
    work_year: display.year,
    work_type: display.type,
    manifestation_count: rec.manifestations.length,
    item_count: rec.items.length,
    completeness: completeness(nodes),
    data_json: payload,
    source_row: rec.source.row ?? null
  }
}

export async function insertRecord(sql: Sql, importId: string, rec: NewRecord): Promise<number> {
  const row = toRow(importId, rec)
  const rows = await sql<Array<{ id: number }>>`
    INSERT INTO records ${sql(row as never)} RETURNING id`
  const inserted = rows[0]
  if (!inserted) throw new Error('Datensatz konnte nicht angelegt werden.')
  return inserted.id
}

/**
 * Mehrere Datensaetze in einem Rutsch.
 * Einzelne INSERTs kosten bei 300.000 Zeilen eine Netzwerkrunde je Zeile;
 * gebuendelt bleibt die Konvertierung im Sekundenbereich.
 */
export async function insertRecords(sql: Sql, importId: string, list: readonly NewRecord[]): Promise<number> {
  if (list.length === 0) return 0
  const rows = list.map((r) => toRow(importId, r))
  await sql`INSERT INTO records ${sql(rows as never)}`
  return rows.length
}

export async function listRecords(sql: Sql, importId: string, limit = 500, offset = 0): Promise<RecordRow[]> {
  return sql<RecordRow[]>`
    SELECT * FROM records WHERE import_id = ${importId} ORDER BY id LIMIT ${limit} OFFSET ${offset}`
}

export async function countRecords(sql: Sql, importId: string): Promise<number> {
  const rows = await sql<Array<{ n: string }>>`SELECT COUNT(*) AS n FROM records WHERE import_id = ${importId}`
  return Number(rows[0]?.n ?? 0)
}

export async function findRecord(sql: Sql, id: number, importId: string): Promise<RecordRow | null> {
  const rows = await sql<RecordRow[]>`SELECT * FROM records WHERE id = ${id} AND import_id = ${importId}`
  return rows[0] ?? null
}

/** Speichert einen von Hand bearbeiteten Datensatz und pflegt die Listenspalten. */
export async function saveRecord(
  sql: Sql, id: number, importId: string, rec: NewRecord, pruefungOk: boolean | null = null
): Promise<void> {
  const nodes = [rec.work, ...rec.manifestations, ...rec.items]
  const display = workDisplay(rec.work)
  const payload: RecordPayload = {
    avefi: { work: rec.work, manifestations: rec.manifestations, items: rec.items },
    source: rec.source,
    ...(pruefungOk === null ? {} : { pruefung: { ok: pruefungOk, at: new Date().toISOString() } })
  }
  await sql`
    UPDATE records
       SET work_title = ${display.title},
           work_year = ${display.year},
           work_type = ${display.type},
           manifestation_count = ${rec.manifestations.length},
           item_count = ${rec.items.length},
           completeness = ${completeness(nodes)},
           data_json = ${sql.json(payload as never)},
           edited_at = now()
     WHERE id = ${id} AND import_id = ${importId}`
}

export async function markEdited(sql: Sql, id: number, importId: string): Promise<void> {
  await sql`UPDATE records SET edited_at = now() WHERE id = ${id} AND import_id = ${importId}`
}

/**
 * Wie viele Datensaetze von Hand bearbeitet sind, und wie viele davon beim
 * Speichern nicht ohne Fehler geprueft wurden. Beides zaehlt fuer die Frage,
 * ob die Ausgabedatei als geprueft gelten darf (#28).
 */
export interface Bearbeitung {
  edited: number
  unchecked: number
}

export const KEINE_BEARBEITUNG: Bearbeitung = Object.freeze({ edited: 0, unchecked: 0 })

export async function countEdited(sql: Sql, importId: string): Promise<Bearbeitung> {
  const rows = await sql<Array<{ n: string; offen: string }>>`
    SELECT COUNT(*) AS n,
           COUNT(*) FILTER (WHERE COALESCE((data_json->'pruefung'->>'ok')::boolean, false) = false) AS offen
      FROM records WHERE import_id = ${importId} AND edited_at IS NOT NULL`
  return { edited: Number(rows[0]?.n ?? 0), unchecked: Number(rows[0]?.offen ?? 0) }
}

/** import_id -> bearbeitete Datensaetze, fuer eine ganze Institution. */
export async function editedCounts(sql: Sql, institutionId: number): Promise<Record<string, Bearbeitung>> {
  const rows = await sql<Array<{ import_id: string; n: string; offen: string }>>`
    SELECT r.import_id, COUNT(*) AS n,
           COUNT(*) FILTER (WHERE COALESCE((r.data_json->'pruefung'->>'ok')::boolean, false) = false) AS offen
      FROM records r JOIN imports i ON i.id = r.import_id
     WHERE i.institution_id = ${institutionId} AND r.edited_at IS NOT NULL
     GROUP BY r.import_id`
  const out: Record<string, Bearbeitung> = {}
  for (const r of rows) out[r.import_id] = { edited: Number(r.n), unchecked: Number(r.offen) }
  return out
}

/**
 * Die Knoten aller Datensaetze eines Imports, in der Reihenfolge der
 * Konvertierung (#28).
 *
 * Grundlage fuer die Ausgabedatei, sobald ein Datensatz von Hand bearbeitet
 * ist: Die Datei von der Konvertierung kennt die Aenderungen nicht. Gelesen
 * wird seitenweise ueber die id, damit auch grosse Importe nicht auf einmal im
 * Speicher landen. Ein leeres Werk (Manifestationen ohne Werk aus einer
 * nativen Datei) wird wie bei der Konvertierung nicht geschrieben.
 */
export async function* avefiNodesOfImport(sql: Sql, importId: string, seite = 500): AsyncGenerator<AvefiNode> {
  let nach = 0
  for (;;) {
    const rows = await sql<Array<{ id: number; data_json: RecordPayload | null }>>`
      SELECT id, data_json FROM records
       WHERE import_id = ${importId} AND id > ${nach}
       ORDER BY id LIMIT ${seite}`
    if (rows.length === 0) return
    for (const row of rows) {
      const avefi = row.data_json?.avefi
      if (avefi === undefined) continue
      if (Object.keys(avefi.work ?? {}).length > 0) yield avefi.work
      for (const m of avefi.manifestations ?? []) yield m
      for (const i of avefi.items ?? []) yield i
    }
    nach = rows[rows.length - 1]!.id
  }
}
