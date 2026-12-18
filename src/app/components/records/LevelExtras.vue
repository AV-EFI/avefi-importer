<script setup lang="ts">
/**
 * Weitere Titel, Ereignisse und Weblinks an Manifestation und Exemplar (#32).
 *
 * Die Zuordnung konnte diese Felder schon fuellen, der Datensatzeditor zeigte
 * sie aber nicht: Er reichte sie unveraendert durch, sehen oder aendern liessen
 * sie sich nicht. Eine Komponente fuer beide Ebenen, damit Manifestation und
 * Exemplar gleich aussehen und gleich heissen.
 */
import { emptyEvent, emptyTitle, emptyValue, DEFAULT_ALT_TITLE_TYPE, type UiEvent, type UiTitle, type UiValue } from './model'

const props = defineProps<{
  altTitles: UiTitle[]
  events: UiEvent[]
  webresources: UiValue[]
  /** Ereignisarten, die auf dieser Ebene angeboten werden. */
  categories: readonly string[]
  /** Werteliste je Ereignisart aus der Konfiguration. */
  eventCategories: ReadonlyArray<{ category: string; enumName: string | null }>
  enums: (name: string) => string[]
  /** Ebene fuer die zugaenglichen Namen, etwa „Manifestation 1“. */
  scope: string
  idPrefix: string
}>()

const { t } = useI18n()

function scoped(text: string): string {
  return t('records.editor.aria.inScope', { scope: props.scope, text })
}

/** Angebotene Arten, dazu eine gelesene, die nicht dazugehoert — sie bleibt sichtbar. */
function categoriesFor(e: UiEvent): string[] {
  return props.categories.includes(e.category) ? [...props.categories] : [...props.categories, e.category]
}

function enumOf(category: string): string[] {
  const name = props.eventCategories.find((c) => c.category === category)?.enumName
  return name ? props.enums(name) : []
}

function removeAt<T>(list: T[], index: number) {
  list.splice(index, 1)
}
</script>

<template>
  <div class="ed-sub">
    <span class="ed-sublabel">{{ t('records.editor.extra.altTitles') }}</span>
    <div v-for="(title, j) in altTitles" :key="title.key" class="ed-title-row">
      <input v-model="title.has_name" class="ui-input" type="text"
             :aria-label="scoped(t('records.editor.extra.altTitle', { index: j + 1 }))"
             :placeholder="t('records.editor.work.altTitle')">
      <RecordsEnumSelect :id="`${idPrefix}-alt-type-${title.key}`" v-model="title.type" :values="enums('TitleTypeEnum')"
                         :label="t('records.editor.work.titleType')" />
      <button type="button" class="iconbtn-del"
              :aria-label="scoped(t('records.editor.extra.removeAltTitle', { index: j + 1 }))"
              @click="removeAt(altTitles, j)"><span aria-hidden="true">🗑</span></button>
    </div>
    <button type="button" class="btn btn-outline btn-sm" :aria-label="scoped(t('records.editor.extra.addAltTitle'))"
            @click="altTitles.push(emptyTitle(DEFAULT_ALT_TITLE_TYPE))">
      <span aria-hidden="true">+</span> {{ t('records.editor.extra.addAltTitle') }}
    </button>
  </div>

  <div class="ed-sub">
    <span class="ed-sublabel">{{ t('records.editor.extra.events') }}</span>
    <div v-for="(event, j) in events" :key="event.key" class="ed-title-row">
      <select v-model="event.category" class="ui-input"
              :aria-label="scoped(t('records.editor.extra.eventCategory', { index: j + 1 }))">
        <option v-for="c in categoriesFor(event)" :key="c" :value="c">{{ t(`records.editor.event.${c}`) }}</option>
      </select>
      <RecordsEnumSelect :id="`${idPrefix}-event-type-${event.key}`" v-model="event.type" :values="enumOf(event.category)"
                         :label="t('records.editor.work.eventType')" :placeholder="t('records.editor.work.eventType')" />
      <input v-model="event.has_date" class="ui-input" type="text"
             :aria-label="scoped(t('records.editor.extra.eventDate', { index: j + 1 }))"
             :placeholder="t('records.editor.work.eventDate')">
      <button type="button" class="iconbtn-del"
              :aria-label="scoped(t('records.editor.work.removeEvent', { index: j + 1 }))"
              @click="removeAt(events, j)"><span aria-hidden="true">🗑</span></button>
    </div>
    <button type="button" class="btn btn-outline btn-sm" :aria-label="scoped(t('records.editor.work.addEvent'))"
            @click="events.push(emptyEvent(categories[0] ?? 'avefi:PublicationEvent'))">
      <span aria-hidden="true">+</span> {{ t('records.editor.work.addEvent') }}
    </button>
  </div>

  <div class="ed-sub">
    <span class="ed-sublabel">{{ t('records.editor.extra.webresources') }}</span>
    <div v-for="(link, j) in webresources" :key="link.key" class="ed-title-row">
      <input v-model="link.value" class="ui-input" type="url" inputmode="url"
             :aria-label="scoped(t('records.editor.extra.webresource', { index: j + 1 }))"
             :aria-describedby="`${idPrefix}-web-hint`" placeholder="https://">
      <button type="button" class="iconbtn-del"
              :aria-label="scoped(t('records.editor.extra.removeWebresource', { index: j + 1 }))"
              @click="removeAt(webresources, j)"><span aria-hidden="true">🗑</span></button>
    </div>
    <p v-if="webresources.length > 0" :id="`${idPrefix}-web-hint`" class="note" style="margin:0 0 6px">
      {{ t('records.editor.extra.webresourceHint') }}
    </p>
    <button type="button" class="btn btn-outline btn-sm" :aria-label="scoped(t('records.editor.extra.addWebresource'))"
            @click="webresources.push(emptyValue())">
      <span aria-hidden="true">+</span> {{ t('records.editor.extra.addWebresource') }}
    </button>
  </div>
</template>
