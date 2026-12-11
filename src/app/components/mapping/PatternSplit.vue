<script setup lang="ts">
/**
 * Mit Muster zerlegen: eine Mischzelle auf mehrere Ziele verteilen.
 *
 * In manchen Lieferungen stehen mehrere Angaben in einer Zelle, etwa
 * „Regie: … / Kamera: …“. Das Datenmodell konnte das schon: je Ziel ein Zweig
 * mit „Regulaerer Ausdruck“ und einer Gruppe. Man musste aber dasselbe Muster
 * in jeden Zweig tippen, und jede Zeile ohne Treffer wurde beanstandet.
 *
 * Hier wird das Muster einmal eingegeben, an den Werten der Spalte getestet,
 * und jede Gruppe bekommt ein Ziel. Angelegt werden gewoehnliche Zweige mit
 * gewoehnlichen Schritten — das Profilformat aendert sich nicht, und was der
 * Assistent anlegt, laesst sich danach wie jeder andere Zweig bearbeiten.
 *
 * Gerechnet wird auf dem Server mit derselben Kette wie spaeter bei der
 * Konvertierung (POST /api/mappings/pattern).
 */
import type { TargetBinding } from '#shared/types/domain'
import type { EditorTarget, TransformStep } from './types'
import { mappingsService, type MusterTestAntwort } from '~/services/mappings'
import MappingTargetSelect from './TargetSelect.vue'

const props = defineProps<{
  open: boolean
  column: string
  /** Werte der Spalte (Rohwerte), aus dem Wertevorrat des Editors. */
  values: string[]
  /** Gemeinsame Kette der Spalte — getestet wird hinter ihr. */
  pre: TransformStep[]
  targets: EditorTarget[]
  idBase: string
}>()

const emit = defineEmits<{
  close: []
  apply: [bindings: TargetBinding[]]
}>()

const { t } = useI18n()
const zuordnungen = mappingsService()

const pattern = ref('')
const ignoreCase = ref(false)
const quiet = ref(true)
const result = ref<MusterTestAntwort | null>(null)
const busy = ref(false)
const failed = ref(false)
const ziele = ref<Record<string, string>>({})

const box = ref<HTMLElement | null>(null)
const patternInput = ref<HTMLInputElement | null>(null)
let returnTo: HTMLElement | null = null

const titleId = computed(() => `${props.idBase}-pattern-title`)

/*
 * Muster sind Code, keine Sprache: Sie stehen hier und nicht in den
 * Uebersetzungen (dort sind spitze Klammern ausgeschlossen, und ein Muster
 * waere in beiden Sprachen dasselbe).
 */
const BEISPIEL_GRUPPE = '(?<regie>…)'
const BEISPIEL_MUSTER = '^Regie: (?<regie>[^/]+?)\\s*/\\s*Kamera: (?<kamera>.+)$'

watch(
  () => props.open,
  async (offen) => {
    if (offen) {
      returnTo = document.activeElement as HTMLElement | null
      await nextTick()
      patternInput.value?.focus()
    } else if (returnTo !== null) {
      returnTo.focus()
      returnTo = null
    }
  }
)

/* ------------------------------------------------------------------ Test */

let timer: ReturnType<typeof setTimeout> | null = null
let lauf = 0

function testeSpaeter() {
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => void teste(), 400)
}

async function teste() {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  if (pattern.value.trim() === '') {
    result.value = null
    return
  }
  const meinLauf = ++lauf
  busy.value = true
  failed.value = false
  try {
    const antwort = await zuordnungen.musterTesten({
      pattern: pattern.value,
      ignoreCase: ignoreCase.value,
      values: props.values,
      pre: props.pre
    })
    // Eine langsamere, aeltere Antwort darf eine neuere nicht ueberschreiben.
    if (meinLauf !== lauf) return
    result.value = antwort
    // Zuordnungen zu Gruppen, die es nicht mehr gibt, fallen weg.
    const keys = new Set(antwort.gruppen.map((g) => g.key))
    ziele.value = Object.fromEntries(Object.entries(ziele.value).filter(([k]) => keys.has(k)))
  } catch {
    if (meinLauf === lauf) failed.value = true
  } finally {
    if (meinLauf === lauf) busy.value = false
  }
}

watch([pattern, ignoreCase], testeSpaeter)

/* --------------------------------------------------------------- Anzeige */

const gruppen = computed(() => result.value?.ok ? result.value.gruppen : [])
const zeilen = computed(() => result.value?.ok ? result.value.zeilen.slice(0, 12) : [])

function gruppenName(g: { key: string; nummer: number; name: string | null }): string {
  return g.name ?? String(g.nummer)
}

const zugeordnet = computed(() => gruppen.value.filter((g) => (ziele.value[g.key] ?? '') !== ''))

const applyLabel = computed(() => {
  const n = zugeordnet.value.length
  if (n === 0) return t('mapping.pattern.applyNone')
  return n === 1 ? t('mapping.pattern.applyOne') : t('mapping.pattern.apply', { n })
})

const bilanz = computed(() => {
  const r = result.value
  if (r === null || !r.ok || r.riskant || r.von === 0) return ''
  return r.passt === 0 ? t('mapping.pattern.bilanzNone', { von: r.von }) : t('mapping.pattern.bilanz', { n: r.passt, von: r.von })
})

/* -------------------------------------------------------------- Anlegen */

function anlegen() {
  const bindings: TargetBinding[] = []
  for (const g of zugeordnet.value) {
    const schritt = { ...(g.schritt ?? { op: 'regex', pattern: pattern.value, capture: g.key }) } as TransformStep
    if (!quiet.value) delete schritt['onNoMatch']
    bindings.push({ target: ziele.value[g.key]!, post: [schritt] })
  }
  if (bindings.length === 0) return
  emit('apply', bindings)
  zuruecksetzen()
}

function abbrechen() {
  emit('close')
  zuruecksetzen()
}

function zuruecksetzen() {
  pattern.value = ''
  ignoreCase.value = false
  quiet.value = true
  result.value = null
  ziele.value = {}
}

/* --------------------------------------------------------------- Tastatur */

function onKeydown(e: KeyboardEvent) {
  if (!props.open) return
  if (e.key === 'Escape') {
    // Eine offene Zielauswahl schliesst Escape zuerst selbst. Dieser Horcher
    // laeuft in der Einfangphase und kaeme ihr sonst zuvor: Der ganze Dialog
    // waere zu, samt Muster und Zuordnungen.
    if ((e.target as HTMLElement | null)?.getAttribute('aria-expanded') === 'true') return
    e.stopPropagation()
    abbrechen()
    return
  }
  // Der Fokus bleibt im Dialog.
  if (e.key !== 'Tab' || box.value === null) return
  const focusable = box.value.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  )
  if (focusable.length === 0) return
  const first = focusable[0]!
  const last = focusable[focusable.length - 1]!
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

onMounted(() => document.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  if (timer !== null) clearTimeout(timer)
})
</script>

<template>
  <ClientOnly>
    <Teleport to="body">
      <div v-if="open" class="ui-modal-overlay" @click.self="abbrechen">
        <div ref="box" class="ui-modal-box pattern-box" role="dialog" aria-modal="true" :aria-labelledby="titleId">
          <div class="ui-modal-head">
            <h2 :id="titleId" style="font-size:15px;flex:1">{{ t('mapping.pattern.title', { column }) }}</h2>
            <button class="ui-modal-x" type="button" :aria-label="t('mapping.pattern.close')" @click="abbrechen">×</button>
          </div>

          <div class="ui-modal-body">
            <p class="note" style="margin-top:0">{{ t('mapping.pattern.intro', { beispiel: BEISPIEL_GRUPPE }) }}</p>

            <label class="ui-step-plabel" :for="`${idBase}-pattern`">{{ t('mapping.pattern.patternLabel') }}</label>
            <div class="pattern-row">
              <input :id="`${idBase}-pattern`" ref="patternInput" v-model="pattern" class="ui-input mono"
                     type="text" spellcheck="false" autocomplete="off"
                     :placeholder="BEISPIEL_MUSTER"
                     :aria-describedby="pre.length ? `${idBase}-pattern-pre` : undefined"
                     @keydown.enter.prevent="teste">
              <button type="button" class="btn btn-outline btn-sm" @click="teste">{{ t('mapping.pattern.test') }}</button>
            </div>
            <label class="checkline pattern-opt">
              <input v-model="ignoreCase" type="checkbox"> {{ t('mapping.pattern.ignoreCase') }}
            </label>
            <p v-if="pre.length" :id="`${idBase}-pattern-pre`" class="dim small">{{ t('mapping.pattern.preHint') }}</p>

            <!-- Ergebnis als Statusmeldung, damit ein Vorlesewerkzeug es nach jeder Eingabe hoert. -->
            <div role="status" aria-live="polite" class="pattern-status">
              <span v-if="busy">{{ t('mapping.pattern.testing') }}</span>
              <span v-else-if="failed" class="ui-alert">{{ t('mapping.pattern.failed') }}</span>
              <template v-else-if="result && !result.ok && result.fehler !== 'leer'">
                <span class="ui-alert">{{ t('mapping.pattern.invalid', { detail: result.fehler }) }}</span>
              </template>
              <template v-else-if="result && result.ok">
                <span v-if="result.riskant" class="ui-alert">{{ t('mapping.pattern.risky') }}</span>
                <span v-else-if="gruppen.length === 0">{{ t('mapping.pattern.noGroups') }}</span>
                <span v-else>{{ bilanz }}</span>
              </template>
            </div>

            <div v-if="gruppen.length && zeilen.length" class="pattern-table">
              <table class="ui-table">
                <caption class="sr-only">{{ t('mapping.pattern.tableCaption') }}</caption>
                <thead>
                  <tr>
                    <th scope="col">{{ t('mapping.pattern.colValue') }}</th>
                    <th v-for="g in gruppen" :key="g.key" scope="col" class="mono">{{ gruppenName(g) }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(z, i) in zeilen" :key="i">
                    <th scope="row" class="pattern-val" :title="z.value">{{ z.value }}</th>
                    <td v-if="!z.passt" :colspan="gruppen.length" class="dim">{{ t('mapping.pattern.noMatch') }}</td>
                    <template v-else>
                      <td v-for="g in gruppen" :key="g.key">
                        <span v-if="z.teile[g.key]">{{ z.teile[g.key] }}</span>
                        <span v-else class="dim">{{ t('mapping.pattern.empty') }}</span>
                      </td>
                    </template>
                  </tr>
                </tbody>
              </table>
            </div>

            <fieldset v-if="gruppen.length" class="pattern-groups">
              <legend class="ui-step-plabel">{{ t('mapping.pattern.groupsHeading') }}</legend>
              <div v-for="g in gruppen" :key="g.key" class="pattern-group">
                <span class="pattern-gname mono">{{ t('mapping.pattern.groupLabel', { gruppe: gruppenName(g) }) }}</span>
                <MappingTargetSelect :model-value="ziele[g.key] ?? ''" :targets="targets"
                                     :label="t('mapping.pattern.targetFor', { gruppe: gruppenName(g) })"
                                     :input-id="`${idBase}-pattern-g${g.nummer}`"
                                     @update:model-value="ziele = { ...ziele, [g.key]: $event }" />
              </div>
              <p class="dim small">{{ t('mapping.pattern.skip') }}</p>
              <label class="checkline">
                <input v-model="quiet" type="checkbox"> {{ t('mapping.pattern.quiet') }}
              </label>
            </fieldset>
          </div>

          <div class="ui-modal-foot">
            <button type="button" class="btn btn-outline btn-sm" @click="abbrechen">{{ t('mapping.pattern.cancel') }}</button>
            <button type="button" class="btn btn-primary btn-sm" :disabled="zugeordnet.length === 0" @click="anlegen">
              {{ applyLabel }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>
.pattern-box { max-width: 820px; }
.pattern-row { display: flex; gap: 8px; align-items: center; }
.pattern-row .ui-input { flex: 1; }
/* Abstand zum Musterfeld: sonst liegt das Kontrollkaestchen naeher als 24 px am Testknopf (WCAG 2.2, Zielgroesse). */
.pattern-opt { margin-top: 12px; }
.pattern-status { min-height: 1.6em; margin: 8px 0; }
.pattern-table { max-height: 300px; overflow: auto; margin-bottom: 12px; }
.pattern-table table { width: 100%; border-collapse: collapse; font-size: 13px; }
.pattern-table th, .pattern-table td { padding: 4px 8px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.pattern-val { font-weight: normal; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pattern-groups { border: 0; padding: 0; margin: 0; }
.pattern-group { display: grid; grid-template-columns: minmax(110px, auto) 1fr; gap: 8px; align-items: start; margin-bottom: 8px; }
.pattern-gname { padding-top: 8px; }
</style>
