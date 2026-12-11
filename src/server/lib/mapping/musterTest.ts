/*
 * Der Zerlege-Assistent: Was holt ein Muster aus den Werten einer Spalte?
 *
 * Gerechnet wird mit runChain() und genau dem Schritt, den der Assistent
 * spaeter je Gruppe anlegt. Eine eigene Auswertung mit String.match waere
 * schneller geschrieben, aber dann koennte der Test etwas anderes zeigen als
 * die Konvertierung — der Fehler, den die Vorschau des Editors schon einmal
 * gekostet hat.
 */
import type { TransformStep } from '#shared/types/domain'
import { runChain } from './transform.js'
import { gruppenDes, kompiliere, musterFlags, riskantesMuster } from './muster.js'

/** So viele Werte prueft ein Aufruf hoechstens. */
export const MUSTER_TEST_WERTE = 100
/** Laengere Werte werden abgeschnitten — es geht ums Muster, nicht um Volltexte. */
export const MUSTER_TEST_WERTLAENGE = 2000
/** Laengere Muster nimmt der Assistent nicht an. */
export const MUSTER_LAENGE = 500

export interface MusterGruppe {
  /** Was im Profil als `capture` steht: der Name, sonst die Nummer. */
  key: string
  /** Nummer der Klammergruppe, 1-basiert. */
  nummer: number
  name: string | null
  /**
   * Der Schritt, den der Assistent fuer diese Gruppe in einen Zweig legt.
   * Kommt vom Server, damit die Form des Schritts nur an einer Stelle steht.
   */
  schritt?: TransformStep
}

export interface MusterTestZeile {
  value: string
  passt: boolean
  /** Je Gruppe (key) der herausgeloeste Teil, leer wenn er fehlt. */
  teile: Record<string, string>
}

export interface MusterTestErgebnis {
  ok: boolean
  /** Nur bei ok=false: warum. */
  fehler: string | null
  gruppen: MusterGruppe[]
  zeilen: MusterTestZeile[]
  passt: number
  von: number
  riskant: boolean
}

/** Der Schritt, den der Assistent je Gruppe in einen Zweig legt. */
export function zerlegeSchritt(pattern: string, ignoreCase: boolean, key: string): TransformStep {
  return {
    op: 'regex',
    pattern,
    capture: key,
    onNoMatch: 'empty',
    ...(ignoreCase ? { flags: 'i' } : {})
  }
}

/**
 * Die Gruppen eines Musters in der Reihenfolge, in der sie im Muster stehen.
 *
 * Benannte Gruppen tragen in JavaScript zugleich eine Nummer. Damit eine
 * benannte Gruppe nicht doppelt auftaucht (als „regie“ und als „2“), wird
 * die Nummer ueber die Position der oeffnenden Klammer zugeordnet.
 */
export function musterGruppen(pattern: string, flags = 'u'): MusterGruppe[] | null {
  const info = gruppenDes(pattern, flags)
  if (info === null) return null
  const namenNachNummer = new Map<number, string>()
  let nummer = 0
  let inKlasse = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\') { i++; continue }
    if (inKlasse) { if (ch === ']') inKlasse = false; continue }
    if (ch === '[') { inKlasse = true; continue }
    if (ch !== '(') continue
    if (pattern[i + 1] !== '?') { nummer++; continue }
    const benannt = /^\(\?<([A-Za-z_$][\w$]*)>/u.exec(pattern.slice(i))
    if (benannt !== null) {
      nummer++
      namenNachNummer.set(nummer, benannt[1]!)
    }
  }
  const out: MusterGruppe[] = []
  for (let n = 1; n <= info.anzahl; n++) {
    const name = namenNachNummer.get(n) ?? null
    out.push({ key: name ?? String(n), nummer: n, name })
  }
  return out
}

/**
 * Was das Muster aus den Werten macht.
 *
 * `pre` ist die gemeinsame Kette der Spalte. Die angelegten Zweige haengen
 * hinter ihr, also wird auch hinter ihr getestet. Nachschlagende Schritte
 * (Normdaten, Laender) laufen hier ohne ihre Dienste und lassen den Wert
 * stehen; fuer das Zerlegen eines Textes spielt das keine Rolle. Liefert die
 * Kette eine Liste, wird jedes Element einzeln getestet, wie zur Laufzeit.
 */
export function musterTest(
  pattern: string,
  ignoreCase: boolean,
  werte: readonly string[],
  pre: readonly TransformStep[] = []
): MusterTestErgebnis {
  const leer = { gruppen: [], zeilen: [], passt: 0, von: 0, riskant: false }
  if (pattern.trim() === '') return { ok: false, fehler: 'leer', ...leer }
  if (pattern.length > MUSTER_LAENGE) return { ok: false, fehler: 'zuLang', ...leer }

  const flags = musterFlags(ignoreCase ? 'i' : '', false)
  try {
    new RegExp(pattern, flags)
  } catch (e) {
    return { ok: false, fehler: e instanceof Error ? e.message : String(e), ...leer }
  }
  const gruppen = (musterGruppen(pattern, flags) ?? [])
    .map((g) => ({ ...g, schritt: zerlegeSchritt(pattern, ignoreCase, g.key) }))
  const ganz = kompiliere(pattern, flags)!

  // Ein Muster, das zu katastrophalem Zuruecksetzen neigt, wird hier nicht
  // ausgefuehrt: Dieser Aufruf laeuft im Webprozess, und ein haengender
  // Ausdruck legte die Oberflaeche fuer alle lahm. Die Gruppen lassen sich
  // trotzdem zuordnen; die Oberflaeche sagt, warum keine Beispiele kommen.
  if (riskantesMuster(pattern)) {
    return { ok: true, fehler: null, gruppen, zeilen: [], passt: 0, von: 0, riskant: true }
  }

  const zeilen: MusterTestZeile[] = []
  let passt = 0
  const kandidaten: string[] = []
  for (const roh of werte.slice(0, MUSTER_TEST_WERTE)) {
    const wert = String(roh).slice(0, MUSTER_TEST_WERTLAENGE)
    if (pre.length === 0) {
      kandidaten.push(wert)
      continue
    }
    const r = runChain(pre, wert)
    for (const v of Array.isArray(r.value) ? r.value : [r.value]) kandidaten.push(String(v))
  }

  for (const value of kandidaten.slice(0, MUSTER_TEST_WERTE)) {
    if (value.trim() === '') continue
    const treffer = ganz.test(value)
    if (treffer) passt++
    const teile: Record<string, string> = {}
    for (const g of gruppen) {
      const r = runChain([zerlegeSchritt(pattern, ignoreCase, g.key)], value)
      teile[g.key] = Array.isArray(r.value) ? r.value.join(' · ') : String(r.value)
    }
    zeilen.push({ value, passt: treffer, teile })
  }

  return { ok: true, fehler: null, gruppen, zeilen, passt, von: zeilen.length, riskant: false }
}
