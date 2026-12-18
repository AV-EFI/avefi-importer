/** Ohne Anmeldung geht nur die Anmeldeseite. */
const PUBLIC = new Set(['/login'])

/** Muss das Konto sein Passwort wechseln (#22), geht nur diese Seite. */
const PASSWORT_SEITE = '/passwort-festlegen'

export default defineNuxtRouteMiddleware(async (to) => {
  if (PUBLIC.has(to.path)) return
  const { user, loaded, refresh } = useAuth()
  if (!loaded.value) await refresh()
  if (!user.value) return navigateTo(`/login?next=${encodeURIComponent(to.fullPath)}`)
  // Der Server sperrt ohnehin alles andere mit 403 password_change_required;
  // hier landet man gleich auf der Seite, die weiterhilft.
  if (user.value.must_change_password && to.path !== PASSWORT_SEITE) {
    return navigateTo(`${PASSWORT_SEITE}?next=${encodeURIComponent(to.fullPath)}`)
  }
  if (!user.value.must_change_password && to.path === PASSWORT_SEITE) return navigateTo('/')
})
