/*
 * JSON-Fehler orten.
 *
 * JSON.parse meldet in Node zwar eine Position, aber der Text ist englisch und
 * oft wenig aussagekraeftig ("Unexpected token } in JSON at position 4711").
 * Wer eine 60-MB-Datei aus einem Fachverfahren geliefert bekommt, braucht Zeile,
 * Spalte und einen Satz, der sagt, was zu tun ist. Deshalb wird die Quelle im
 * Fehlerfall — und nur dann — mit einem kleinen Parser nachgelesen.
 *
 * Der Wortlaut ist englisch wie der der uebrigen Pruefwerkzeuge: Er steht unter
 * „Wortlaut des Pruefwerkzeugs“, unuebersetzt. Den Satz fuer die Nutzerin bildet
 * die Oberflaeche aus `kind` (#10, Oberflaechenpruefung 01.12.2026).
 */

/** Welche Art Fehler: waehlt Satz und Hinweis in der Oberflaeche. */
export type JsonFehlerArt = 'comma' | 'string' | 'quotes' | 'colon' | 'escape' | 'literal' | 'other'

export interface JsonLocation {
  message: string
  kind: JsonFehlerArt
  offset: number | null
  line: number | null
  column: number | null
}

class LintError extends Error {
  constructor(readonly kind: JsonFehlerArt, message: string, readonly pos: number) {
    super(message)
  }
}

/** null, wenn die Quelle gueltig ist. */
export function locateJsonError(source: string): JsonLocation | null {
  try {
    JSON.parse(source)
    return null
  } catch {
    // weiter unten genauer bestimmen
  }

  const n = source.length
  const state = { p: 0 }
  try {
    skipWs(source, state, n)
    if (state.p >= n) throw new LintError('other', 'The file is empty; a JSON value was expected.', 0)
    readValue(source, state, n)
    skipWs(source, state, n)
    if (state.p < n) throw new LintError('other', 'Unexpected characters after the JSON value.', state.p)
    // Der Parser sieht keinen Strukturfehler. Dann liegt es an etwas anderem,
    // etwa der Kodierung oder der Schachtelungstiefe.
    return at(source, null, 'other', 'The file is not valid JSON, but no structural error was found; the character encoding may be the cause.')
  } catch (e) {
    if (e instanceof LintError) return at(source, e.pos, e.kind, e.message)
    return at(source, null, 'other', e instanceof Error ? e.message : String(e))
  }
}

function at(source: string, pos: number | null, kind: JsonFehlerArt, message: string): JsonLocation {
  if (pos === null) return { message, kind, offset: null, line: null, column: null }
  const before = source.slice(0, Math.min(pos, source.length))
  const lines = before.split('\n')
  return {
    message,
    kind,
    offset: pos,
    line: lines.length,
    column: (lines[lines.length - 1] ?? '').length + 1
  }
}

function visible(c: string | undefined): string {
  if (c === undefined) return 'end of file'
  if (c === '\n') return 'line break'
  if (c === '\t') return 'tab'
  return `"${c}"`
}

function skipWs(s: string, st: { p: number }, n: number): void {
  while (st.p < n) {
    const c = s[st.p] as string
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') st.p++
    else break
  }
}

function readValue(s: string, st: { p: number }, n: number): void {
  if (st.p >= n) throw new LintError('other', 'Unexpected end of file; a value was expected.', st.p)
  const c = s[st.p] as string
  if (c === '{') return readObject(s, st, n)
  if (c === '[') return readArray(s, st, n)
  if (c === '"') return readString(s, st, n)
  if (c === '-' || (c >= '0' && c <= '9')) return readNumber(s, st, n)
  if (c === 't') return readLiteral(s, st, n, 'true')
  if (c === 'f') return readLiteral(s, st, n, 'false')
  if (c === 'n') return readLiteral(s, st, n, 'null')
  if (c === "'") throw new LintError('quotes', 'JSON does not allow single quotes; use ".', st.p)
  throw new LintError(
    'literal',
    `Unexpected character ${visible(c)}; expected a value (object, array, string, number, true/false/null).`,
    st.p
  )
}

function readObject(s: string, st: { p: number }, n: number): void {
  st.p++
  skipWs(s, st, n)
  if (st.p < n && s[st.p] === '}') {
    st.p++
    return
  }
  for (;;) {
    skipWs(s, st, n)
    if (st.p >= n) throw new LintError('other', 'Object not closed; "}" is missing.', st.p)
    if (s[st.p] === "'") {
      throw new LintError('quotes', 'JSON does not allow single quotes; use ".', st.p)
    }
    if (s[st.p] !== '"') throw new LintError('quotes', 'An object key must be a string in "…".', st.p)
    readString(s, st, n)
    skipWs(s, st, n)
    if (st.p >= n || s[st.p] !== ':') throw new LintError('colon', 'Expected ":" after the key.', st.p)
    st.p++
    skipWs(s, st, n)
    readValue(s, st, n)
    skipWs(s, st, n)
    if (st.p >= n) throw new LintError('other', 'Object not closed; "}" is missing.', st.p)
    if (s[st.p] === ',') {
      // Die Markierung gehoert an das Komma, nicht an die Klammer dahinter:
      // Steht die Klammer in der naechsten Zeile, zeigte der Bericht sonst
      // eine Zeile zu tief (#10, broken.json).
      const komma = st.p
      st.p++
      skipWs(s, st, n)
      if (st.p < n && s[st.p] === '}') throw new LintError('comma', 'Trailing comma before "}".', komma)
      continue
    }
    if (s[st.p] === '}') {
      st.p++
      return
    }
    throw new LintError('comma', `Expected "," or "}", found ${visible(s[st.p])}.`, st.p)
  }
}

function readArray(s: string, st: { p: number }, n: number): void {
  st.p++
  skipWs(s, st, n)
  if (st.p < n && s[st.p] === ']') {
    st.p++
    return
  }
  for (;;) {
    skipWs(s, st, n)
    readValue(s, st, n)
    skipWs(s, st, n)
    if (st.p >= n) throw new LintError('other', 'Array not closed; "]" is missing.', st.p)
    if (s[st.p] === ',') {
      const komma = st.p
      st.p++
      skipWs(s, st, n)
      if (st.p < n && s[st.p] === ']') throw new LintError('comma', 'Trailing comma before "]".', komma)
      continue
    }
    if (s[st.p] === ']') {
      st.p++
      return
    }
    throw new LintError('comma', `Expected "," or "]", found ${visible(s[st.p])}.`, st.p)
  }
}

function readString(s: string, st: { p: number }, n: number): void {
  const start = st.p
  st.p++
  while (st.p < n) {
    const c = s[st.p] as string
    if (c === '"') {
      st.p++
      return
    }
    if (c === '\\') {
      const esc = s[st.p + 1]
      if (esc === undefined) throw new LintError('string', 'Unexpected end of file inside a string.', st.p)
      if (!'"\\/bfnrtu'.includes(esc)) {
        throw new LintError('escape', `Invalid escape sequence \\${esc}. Allowed are \\" \\\\ \\/ \\b \\f \\n \\r \\t and \\uXXXX.`, st.p)
      }
      st.p += esc === 'u' ? 6 : 2
      continue
    }
    if (c === '\n') {
      throw new LintError('string', 'String not closed; a line break must be written as \\n.', start)
    }
    st.p++
  }
  throw new LintError('string', 'String not closed; the closing " is missing.', start)
}

function readNumber(s: string, st: { p: number }, n: number): void {
  const start = st.p
  if (s[st.p] === '-') st.p++
  while (st.p < n && /[0-9]/.test(s[st.p] as string)) st.p++
  if (st.p < n && s[st.p] === '.') {
    st.p++
    while (st.p < n && /[0-9]/.test(s[st.p] as string)) st.p++
  }
  if (st.p < n && (s[st.p] === 'e' || s[st.p] === 'E')) {
    st.p++
    if (st.p < n && (s[st.p] === '+' || s[st.p] === '-')) st.p++
    while (st.p < n && /[0-9]/.test(s[st.p] as string)) st.p++
  }
  if (st.p === start) throw new LintError('literal', 'Invalid number.', start)
}

function readLiteral(s: string, st: { p: number }, n: number, word: string): void {
  if (s.slice(st.p, st.p + word.length) !== word) {
    throw new LintError('literal', 'Only true, false and null are allowed (lower case, without quotes).', st.p)
  }
  st.p += word.length
}

/** Klartexthinweis (deutscher Rueckfall; die Oberflaeche uebersetzt nach `kind`). */
export function jsonHint(kind: JsonFehlerArt): string {
  switch (kind) {
    case 'comma': return 'Ueberzaehliges Komma entfernen bzw. fehlendes Komma zwischen den Eintraegen ergaenzen.'
    case 'string': return 'Zeichenkette mit " abschliessen; enthaltene " als \\" und Zeilenumbrueche als \\n schreiben.'
    case 'quotes': return 'JSON verlangt doppelte Anfuehrungszeichen (") um Schluessel und Text — keine einfachen.'
    case 'colon': return 'Zwischen Schluessel und Wert gehoert ein Doppelpunkt: "schluessel": wert.'
    case 'escape': return 'Gueltige Escapes sind \\" \\\\ \\/ \\b \\f \\n \\r \\t und \\uXXXX.'
    case 'literal': return 'Nur true, false und null sind erlaubt, klein geschrieben und ohne Anfuehrungszeichen.'
    default: return 'An der markierten Stelle Klammern, Kommas und Anfuehrungszeichen pruefen.'
  }
}
