/*
 * Muster — was die Konverter "Regulaerer Ausdruck" und "Nur wenn" mit einem
 * regulaeren Ausdruck gemeinsam brauchen, und der Zerlege-Assistent des
 * Editors (POST /api/mappings/pattern).
 *
 * Gruppen duerfen benannt sein: `(?<regie>…)`. Herausgeloest wird ueber die
 * Nummer oder den Namen. Ein Name ist bei einer Mischzelle mit drei Teilen
 * lesbarer als „Gruppe 2“, und er bleibt richtig, wenn jemand vorn im Muster
 * eine Klammer ergaenzt.
 *
 * Kein Zeitlimit: JavaScript kann einen laufenden regulaeren Ausdruck nicht
 * abbrechen. Muster, die erkennbar zu katastrophalem Zuruecksetzen neigen,
 * meldet riskantesMuster() deshalb schon im Editor. Eine Bibliothek mit
 * garantiert linearer Laufzeit (re2) waere die harte Loesung, kostet aber
 * einen nativen Bau und weicht in der Syntax ab.
 */

/** Die Zusatzangaben, die wir zulassen. u ist immer gesetzt. */
export function musterFlags(raw: string, mitG: boolean): string {
  return 'u' + (raw.includes('i') ? 'i' : '') + (mitG && raw.includes('g') ? 'g' : '')
}

/** Uebersetzt ein Muster oder liefert null, wenn es keins ist. */
export function kompiliere(pattern: string, flags: string): RegExp | null {
  try {
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

export interface MusterGruppen {
  /** Zahl der Klammergruppen, benannte mitgezaehlt. */
  anzahl: number
  /** Namen der benannten Gruppen, in der Reihenfolge des Musters. */
  namen: string[]
}

/**
 * Welche Gruppen hat ein Muster?
 *
 * Der Trick mit `|`: Die angehaengte leere Alternative passt auf jeden Text,
 * also liefert exec('') immer ein Ergebnis mit allen Gruppen als undefined.
 * Die Namen stehen in der Reihenfolge, in der sie im Muster vorkommen.
 */
export function gruppenDes(pattern: string, flags = 'u'): MusterGruppen | null {
  const re = kompiliere(`${pattern}|`, flags.replace('g', ''))
  if (re === null) return null
  const m = re.exec('')
  if (m === null) return { anzahl: 0, namen: [] }
  return { anzahl: m.length - 1, namen: Object.keys(m.groups ?? {}) }
}

/** Eine Gruppenangabe aus dem Profil: Nummer (auch als Text) oder Name. */
export function istGruppeAngegeben(capture: unknown): boolean {
  return capture !== undefined && capture !== null && String(capture).trim() !== ''
}

/**
 * Gibt es die angegebene Gruppe im Muster?
 *
 * `0` ist der ganze Treffer und immer da. Ohne diese Pruefung lieferte eine
 * Gruppe 3 bei einem Muster mit zwei Gruppen still einen leeren Wert — der
 * Fehler sah aus wie eine leere Zelle.
 */
export function gruppeVorhanden(gruppen: MusterGruppen, capture: unknown): boolean {
  const c = String(capture).trim()
  if (/^\d+$/.test(c)) return Number(c) <= gruppen.anzahl
  return gruppen.namen.includes(c)
}

/** Die vorhandenen Gruppen als Text fuer Meldungen: „1, 2, regie“. */
export function gruppenText(gruppen: MusterGruppen): string {
  const nummern = Array.from({ length: gruppen.anzahl }, (_, i) => String(i + 1))
  const teile = [...nummern, ...gruppen.namen]
  return teile.length > 0 ? teile.join(', ') : '–'
}

/** Den Wert einer Gruppe aus einem Treffer holen. Fehlt die Gruppe, ist er leer. */
export function gruppeAus(treffer: RegExpMatchArray, capture: unknown): string {
  const c = String(capture).trim()
  if (/^\d+$/.test(c)) return treffer[Number(c)] ?? ''
  return treffer.groups?.[c] ?? ''
}

/**
 * Neigt ein Muster zu katastrophalem Zuruecksetzen?
 *
 * Erkannt wird der haeufigste Fall: eine Gruppe, in der schon etwas
 * wiederholt wird, und die selbst noch einmal wiederholt wird — `(a+)+`,
 * `(\w*\s?)*`, `(?:x+y?){2,}`. Bei einem Wert, der fast passt, probiert die
 * Maschine dann exponentiell viele Aufteilungen durch, und eine Konvertierung
 * steht. Das ist eine Heuristik: Sie findet nicht jeden Fall (etwa
 * ueberlappende Alternativen wie `(a|a)*`) und kann ein harmloses Muster
 * melden. Deshalb ist es ein Hinweis, kein Fehler.
 */
export function riskantesMuster(pattern: string): boolean {
  // Je offene Gruppe: Steht darin (auf irgendeiner Tiefe) eine Wiederholung?
  const stapel: boolean[] = []
  let inKlasse = false

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\') {
      i++ // das maskierte Zeichen ueberspringen
      continue
    }
    if (inKlasse) {
      if (ch === ']') inKlasse = false
      continue
    }
    if (ch === '[') {
      inKlasse = true
      continue
    }
    if (ch === '(') {
      stapel.push(false)
      continue
    }
    if (ch === ')') {
      const innenWiederholt = stapel.pop() ?? false
      const danach = wiederholungAb(pattern, i + 1)
      if (innenWiederholt && danach) return true
      // Die Gruppe selbst zaehlt fuer die umschliessende als Wiederholung,
      // wenn sie wiederholt wird oder etwas Wiederholtes enthaelt.
      if (stapel.length > 0 && (innenWiederholt || danach)) stapel[stapel.length - 1] = true
      continue
    }
    if (stapel.length > 0 && wiederholungAb(pattern, i)) stapel[stapel.length - 1] = true
  }
  return false
}

/** Steht an Position i ein Quantor, der unbegrenzt wiederholt (`+`, `*`, `{n,}`, `{n,m}` mit m > 1)? */
function wiederholungAb(pattern: string, i: number): boolean {
  const ch = pattern[i]
  if (ch === '+' || ch === '*') return true
  if (ch !== '{') return false
  const m = /^\{(\d*)(,(\d*))?\}/.exec(pattern.slice(i))
  if (m === null) return false
  if (m[2] === undefined) return Number(m[1] || '0') > 1
  return m[3] === '' || Number(m[3]) > 1
}
