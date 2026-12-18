<script setup lang="ts">
import { usersService } from '~/services/users'
/**
 * Passwort festlegen, bevor es weitergeht (#22).
 *
 * Hierher kommt, wessen Konto „Passwort muss geaendert werden“ traegt: nach dem
 * Seed, nach dem Anlegen oder Neusetzen durch eine Administratorin, auf deren
 * Wunsch oder nach einer Anmeldung mit einem Passwort aus der Dokumentation
 * (changeme …). Bis zum Wechsel antwortet der Server auf alles andere mit 403;
 * die Wache in auth.global.ts haelt die Oberflaeche auf dieser Seite.
 *
 * Bewusst schlank und ohne Hauptnavigation: Es gibt hier nur eine Aufgabe.
 * Abmelden bleibt moeglich, wer das Passwort nicht zur Hand hat.
 */
import { apiFailure, failureText } from '~/components/records/errors'

definePageMeta({ layout: 'auth' })

const { t, te } = useI18n()
const { user, refresh: refreshAuth, logout } = useAuth()
const route = useRoute()
const keepFocus = useKeepFocus()
const nutzerDienst = usersService()
const { data } = await useEigenesProfil()

useHead({ title: () => t('auth.force.pageTitle') })

const minLength = computed(() => data.value?.minPasswordLength ?? 12)
const current = ref('')
const next = ref('')
const confirm = ref('')
const busy = ref(false)
const fehler = ref('')

/** Ziel nach dem Wechsel: nur innerhalb der Anwendung, wie beim Anmelden. */
function ziel(): string {
  const n = String(route.query.next ?? '/')
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/passwort-festlegen') ? n : '/'
}

async function submit() {
  return keepFocus(() => submitInner())
}

async function submitInner() {
  if (busy.value) return
  busy.value = true
  fehler.value = ''
  try {
    await nutzerDienst.eigenesPasswort({ current: current.value, next: next.value, confirm: confirm.value })
    await refreshAuth()
    await navigateTo(ziel())
  } catch (e) {
    fehler.value = failureText(t, te, apiFailure(e), ['admin', 'imports'])
    current.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main id="main" class="auth">
    <div class="login-card" style="max-width:520px">
      <!-- method="post": siehe login.vue, vor der Hydrierung kein GET mit Passwort. -->
      <form class="login-form" method="post" autocomplete="off" @submit.prevent="submit">
        <div>
          <span class="login-logo"><img src="/av-efi-logo.svg" alt="AV-EFI" width="150" height="58"></span>
          <h1 style="font-size:19px;margin-top:14px">{{ t('auth.force.heading') }}</h1>
          <p class="dim small" style="margin:4px 0 6px">{{ t('auth.force.intro') }}</p>
          <p v-if="user" class="note" style="margin:0">{{ t('auth.force.account', { email: user.email }) }}</p>
        </div>

        <div class="live-region" role="alert" aria-live="assertive">
          <div v-if="fehler !== ''" class="ui-alert">{{ fehler }}</div>
        </div>

        <div class="field">
          <label for="pw-cur">{{ t('auth.force.current') }}</label>
          <input id="pw-cur" v-model="current" class="ui-input" type="password" required autofocus
                 autocomplete="current-password">
        </div>
        <div class="field">
          <label for="pw-new">{{ t('auth.force.new') }}</label>
          <input id="pw-new" v-model="next" class="ui-input" type="password" :minlength="minLength" required
                 autocomplete="new-password" aria-describedby="pw-new-hint">
          <span id="pw-new-hint" class="note">{{ t('auth.force.hint', { min: minLength }) }}</span>
        </div>
        <div class="field">
          <label for="pw-conf">{{ t('auth.force.confirm') }}</label>
          <input id="pw-conf" v-model="confirm" class="ui-input" type="password" :minlength="minLength" required
                 autocomplete="new-password">
        </div>

        <button class="btn btn-primary" type="submit" style="justify-content:center;padding:11px" :disabled="busy">
          {{ busy ? t('auth.force.submitting') : t('auth.force.submit') }}
        </button>
        <button class="btn btn-outline" type="button" style="justify-content:center" @click="logout">
          {{ t('auth.force.logout') }}
        </button>
      </form>
    </div>
  </main>
</template>
