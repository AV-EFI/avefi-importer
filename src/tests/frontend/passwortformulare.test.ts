/*
 * Formulare mit einem Passwortfeld schicken per POST ab.
 *
 * `@submit.prevent` wirkt erst, wenn Vue die Seite uebernommen hat. Davor ist
 * das Formular gewoehnliches HTML, und ohne `method` gilt GET: Wer auf einer
 * langsamen Verbindung schnell auf „Anmelden“ klickt, schickt
 * `?email=…&password=…` in der URL ab, und die steht im Zugriffslog des
 * Proxys und im Browserverlauf. Aufgefallen am 11.12.2026 bei einem
 * Oberflaechentest, der vor der Hydrierung ausfuellte.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const wurzel = fileURLToPath(new URL('../..', import.meta.url))

function vueDateien(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const pfad = join(dir, name)
    if (statSync(pfad).isDirectory()) out.push(...vueDateien(pfad))
    else if (name.endsWith('.vue')) out.push(pfad)
  }
  return out
}

/** Die Formulare einer Vorlage: oeffnendes Tag und Inhalt bis zum schliessenden. */
function formulare(quelltext: string): Array<{ tag: string; inhalt: string }> {
  const out: Array<{ tag: string; inhalt: string }> = []
  const re = /<form\b([^>]*)>([\s\S]*?)<\/form>/g
  for (const m of quelltext.matchAll(re)) out.push({ tag: m[1] ?? '', inhalt: m[2] ?? '' })
  return out
}

describe('Passwortformulare', () => {
  const dateien = vueDateien(join(wurzel, 'app'))

  it('findet ueberhaupt Formulare mit Passwortfeld', () => {
    const mitPasswort = dateien.flatMap((d) => formulare(readFileSync(d, 'utf8')))
      .filter((f) => /type="password"/.test(f.inhalt))
    expect(mitPasswort.length).toBeGreaterThanOrEqual(2)
  })

  it('schicken per POST ab, auch vor der Hydrierung', () => {
    const fehler: string[] = []
    for (const datei of dateien) {
      for (const f of formulare(readFileSync(datei, 'utf8'))) {
        if (!/type="password"/.test(f.inhalt)) continue
        if (!/\bmethod="post"/i.test(f.tag)) fehler.push(relative(wurzel, datei))
      }
    }
    expect(fehler).toEqual([])
  })
})
