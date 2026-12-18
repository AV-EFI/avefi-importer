import { z } from 'zod'
import { db } from '../../db'
import { session } from '../../utils/session'
import { verifyPassword, dummyVerify, type UserWithHash } from '../../lib/users'
import { istBekanntesPasswort } from '../../lib/vorgabewerte'

const Body = z.object({ email: z.string().min(1), password: z.string().min(1) })

export default defineEventHandler(async (event) => {
  const parsed = Body.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Ungueltige Eingabe.' })
  const { email, password } = parsed.data

  const sql = db()
  const rows = await sql<UserWithHash[]>`
    SELECT * FROM users WHERE lower(email) = lower(${email}) AND active = true LIMIT 1`
  const user = rows[0]

  if (!user) {
    await dummyVerify(password)
    throw createError({ statusCode: 401, statusMessage: 'Anmeldung fehlgeschlagen.' })
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    throw createError({ statusCode: 401, statusMessage: 'Anmeldung fehlgeschlagen.' })
  }

  const s = await session(event)
  await s.clear()
  await s.update({ userId: user.id })
  // Mit einem Passwort aus der Dokumentation (changeme …) geht es erst nach
  // einem Wechsel weiter (#22). Die Startpruefung aus #19 warnt nur.
  const mustChange = user.must_change_password || istBekanntesPasswort(password)
  await sql`
    UPDATE users SET last_login_at = now(), must_change_password = ${mustChange}
     WHERE id = ${user.id}`

  return {
    ok: true,
    user: { id: user.id, email: user.email, name: user.name, is_admin: user.is_admin, must_change_password: mustChange }
  }
})
