/*
 * Dialoge passen in jedes Fenster (#57).
 *
 * Jasper Stratil am 18.12.2026: Im Assistenten „Mit Muster zerlegen“ lag der
 * Knopf unterhalb des sichtbaren Bereichs, und der Dialog liess sich nicht
 * scrollen. `.ui-modal-box` hatte `overflow: hidden` und keine Hoechsthoehe.
 * Geprueft wurde die Behebung in Chromium bei 1280×600, 800×500 und 375×640:
 * Der Knopf in der Fusszeile bleibt im Fenster, der Koerper scrollt.
 * Dieser Waechter haelt die beiden Regeln fest, ohne die das zurueckkaeme.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('app/assets/css/app.css', 'utf8')
const regel = (selektor: string): string => {
  const treffer = css.match(new RegExp(`(?:^|\\n)${selektor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`))
  return treffer?.[1] ?? ''
}

describe('Dialoge', () => {
  it('begrenzen die Hoehe auf das Fenster', () => {
    expect(regel('.ui-modal-box')).toMatch(/max-height:calc\(100dvh - 40px\)/)
    expect(regel('.ui-modal-box')).toMatch(/flex-direction:column/)
  })

  it('lassen den Koerper scrollen, Kopf und Fuss stehen', () => {
    expect(regel('.ui-modal-body')).toMatch(/overflow-y:auto/)
    expect(regel('.ui-modal-body')).toMatch(/min-height:0/)
    expect(css).toMatch(/\.ui-modal-head,\.ui-modal-foot\{flex-shrink:0\}/)
  })

  it('gilt fuer jeden Dialog: alle haben einen Koerper', () => {
    // Ein Dialog ohne .ui-modal-body haette keinen scrollenden Bereich.
    const dateien: string[] = []
    const lauf = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = `${d}/${n}`
        if (statSync(p).isDirectory()) lauf(p)
        else if (p.endsWith('.vue')) dateien.push(p)
      }
    }
    lauf('app')
    const ohne = dateien.filter((p) => {
      const s = readFileSync(p, 'utf8')
      return s.includes('ui-modal-box') && !s.includes('ui-modal-body')
    })
    expect(ohne).toEqual([])
  })
})
