/*
 * Passwort beim naechsten Anmelden wechseln (#22).
 *
 * Das Kennzeichen `must_change_password` wird gesetzt beim Seed, beim Anlegen
 * und Neusetzen durch eine Administratorin, per Haken in der Kontenverwaltung
 * und bei einer Anmeldung mit einem Passwort aus der Dokumentation. Solange es
 * gesetzt ist, sperrt der Server alles ausser dem Passwortwechsel; der eigene
 * Wechsel loescht es.
 *
 * Die Endpunkte haengen an Nitro (useSession, createError) und lassen sich
 * hier nicht ohne Server aufrufen. Die Tests halten deshalb die Regel fest und
 * pruefen den Quelltext an den Stellen, an denen sie sonst still verloren
 * ginge; auf der Testinstanz ist der Ablauf von Hand durchgespielt.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { istBekanntesPasswort, VORGABE_PASSWOERTER } from '../../server/lib/vorgabewerte'

const quelle = (pfad: string): string => readFileSync(pfad, 'utf8')

function dateien(dir: string): string[] {
  const out: string[] = []
  for (const n of readdirSync(dir)) {
    const p = `${dir}/${n}`
    if (statSync(p).isDirectory()) out.push(...dateien(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

describe('bekannte Passwoerter', () => {
  it('erkennt jedes Passwort aus der Liste, gleich in welcher Schreibweise', () => {
    for (const p of VORGABE_PASSWOERTER) {
      expect(istBekanntesPasswort(p)).toBe(true)
      expect(istBekanntesPasswort(p.toUpperCase())).toBe(true)
    }
    expect(istBekanntesPasswort(' Changeme ')).toBe(true)
  })

  it('laesst eigene Passwoerter in Ruhe', () => {
    expect(istBekanntesPasswort('korrekt-pferd-batterie-heftklammer')).toBe(false)
    expect(istBekanntesPasswort('changeme2026!')).toBe(false)
    expect(istBekanntesPasswort('')).toBe(false)
  })
})

describe('Sperre im Server', () => {
  const session = quelle('server/utils/session.ts')

  it('liest das Kennzeichen mit dem Konto', () => {
    expect(session).toMatch(/SELECT[^`]*must_change_password[^`]*FROM users/)
  })

  it('sperrt in requireUser mit 403 password_change_required', () => {
    expect(session).toMatch(/u\.must_change_password && options\.trotzPasswortpflicht !== true/)
    expect(session).toMatch(/statusCode: 403[\s\S]{0,120}code: 'password_change_required'/)
  })

  it('laesst nur Profil lesen und Passwort aendern durch', () => {
    const ausnahmen = dateien('server')
      .filter((p) => quelle(p).includes('trotzPasswortpflicht: true'))
      .sort()
    expect(ausnahmen).toEqual(['server/api/profile/index.get.ts', 'server/api/profile/password.post.ts'])
  })
})

describe('Wann das Kennzeichen gesetzt und geloescht wird', () => {
  it('beim Anmelden mit einem Passwort aus der Dokumentation', () => {
    const login = quelle('server/api/auth/login.post.ts')
    expect(login).toContain('istBekanntesPasswort(password)')
    expect(login).toMatch(/must_change_password = \$\{mustChange\}/)
  })

  it('wenn eine Administratorin ein Konto anlegt oder ein Passwort neu setzt', () => {
    expect(quelle('server/api/users/index.post.ts')).toMatch(/must_change_password\)\s*VALUES \([^)]*, true, true\)/)
    expect(quelle('server/api/users/[id]/password.post.ts')).toMatch(/must_change_password = true/)
  })

  it('per Haken in der Kontenverwaltung, nicht fuer das eigene Konto', () => {
    const patch = quelle('server/api/users/[id].patch.ts')
    expect(patch).toContain('mustChangePassword: z.boolean().optional()')
    expect(patch).toContain("'user_self_force_password'")
    expect(patch).toMatch(/must_change_password = \$\{mustChange\}/)
  })

  it('beim Seed, neu und zurueckgesetzt', () => {
    const seed = quelle('server/db/seed.ts')
    expect(seed.match(/must_change_password/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('geloescht nur durch den eigenen Wechsel, und nicht auf ein bekanntes Passwort', () => {
    const pw = quelle('server/api/profile/password.post.ts')
    expect(pw).toMatch(/must_change_password = false/)
    expect(pw).toContain('istBekanntesPasswort(next)')
    expect(pw.indexOf('istBekanntesPasswort(next)')).toBeLessThan(pw.indexOf('must_change_password = false'))
  })

  it('steht im Schema', () => {
    expect(quelle('db/schema.sql')).toContain('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false')
  })
})

describe('Oberflaeche', () => {
  it('leitet um, solange das Kennzeichen gesetzt ist', () => {
    const mw = quelle('app/middleware/auth.global.ts')
    expect(mw).toMatch(/user\.value\.must_change_password && to\.path !== PASSWORT_SEITE/)
  })

  it('hat fuer jeden neuen Fehlercode einen Satz in beiden Sprachen', () => {
    for (const sprache of ['de', 'en']) {
      const admin = JSON.parse(quelle(`i18n/locales/${sprache}/admin.json`)).admin.error
      for (const code of ['password_change_required', 'password_known', 'user_self_force_password']) {
        expect(typeof admin[code], `${sprache}: ${code}`).toBe('string')
      }
      expect(Object.keys(JSON.parse(quelle(`i18n/locales/${sprache}/auth.json`)).auth.force).length).toBe(11)
    }
  })
})
