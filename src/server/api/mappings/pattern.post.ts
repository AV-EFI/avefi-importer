/*
 * POST /api/mappings/pattern — Zerlege-Assistent des Editors.
 *
 * Nimmt ein Muster und Beispielwerte einer Spalte und sagt, was jede Gruppe
 * daraus herausloest. Haengt an keinem Profil: Der Assistent arbeitet am
 * Entwurf im Browser, gespeichert wird erst mit dem Profil.
 */
import type { TransformStep } from '#shared/types/domain'
import { requireUser } from '../../utils/session'
import { musterTest } from '../../lib/mapping/index'
import { noStore } from './_lib'

export default defineEventHandler(async (event) => {
  await requireUser(event)
  noStore(event)
  const body = (await readBody(event)) as {
    pattern?: unknown; ignoreCase?: unknown; values?: unknown; pre?: unknown
  } | null
  const pattern = typeof body?.pattern === 'string' ? body.pattern : ''
  const values = Array.isArray(body?.values) ? body.values.map((v) => String(v ?? '')) : []
  // Nur Schritte in Objektform; alles andere ignoriert die Kette ohnehin.
  const pre = Array.isArray(body?.pre)
    ? body.pre.filter((s): s is TransformStep => typeof s === 'object' && s !== null && typeof (s as TransformStep).op === 'string')
    : []
  return musterTest(pattern, body?.ignoreCase === true, values, pre)
})
