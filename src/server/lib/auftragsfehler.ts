/*
 * Fehler eines Verarbeitungsauftrags, mit Code statt fertigem Satz.
 *
 * Bis zum 16.12.2026 stand in worker_jobs.error nur der deutsche Text der
 * Ausnahme, und die Importseite zeigte ihn als „Meldung der Verarbeitung“ —
 * auch in der englischen Oberflaeche (#10). Fehler, die eine Nutzerin selbst
 * beheben kann (Adresse falsch, Datei zu gross, falsches Format), tragen jetzt
 * einen Code mit Bausteinen; den Satz bildet die Oberflaeche. Der deutsche Text
 * bleibt als Rueckfall und fuer das Log.
 *
 * Gespeichert wird als JSON in derselben Textspalte. Aeltere Eintraege sind
 * reiner Text und werden so weiter angezeigt.
 */

export type AuftragsCode =
  | 'original_missing'
  | 'url_missing'
  | 'url_invalid'
  | 'url_protocol'
  | 'download_http'
  | 'download_no_body'
  | 'download_empty'
  | 'download_too_large'
  | 'no_sheet'
  | 'profile_missing'
  | 'converter_missing'
  | 'json_invalid'
  | 'no_avefi_records'
  | 'not_marcxml'
  | 'not_ead'
  | 'ead_no_components'
  | 'sheet_missing'
  | 'workbook_xls'
  | 'workbook_ods'
  | 'workbook_unsupported'

export type AuftragsBausteine = Record<string, string | number>

export class AuftragsFehler extends Error {
  constructor(
    readonly code: AuftragsCode,
    readonly params: AuftragsBausteine,
    /** Deutscher Satz: Rueckfall in der Oberflaeche und Text im Log. */
    message: string
  ) {
    super(message)
    this.name = 'AuftragsFehler'
  }
}

export interface GelesenerFehler {
  code: string | null
  params: AuftragsBausteine
  message: string
}

/** Text fuer worker_jobs.error. */
export function fehlerSpalte(e: unknown): string {
  if (e instanceof AuftragsFehler) {
    return JSON.stringify({ code: e.code, params: e.params, message: e.message })
  }
  return e instanceof Error ? e.message : String(e)
}

/** Liest worker_jobs.error, gleich ob JSON (seit #10) oder reiner Text. */
export function leseFehlerSpalte(text: string | null | undefined): GelesenerFehler | null {
  if (text === null || text === undefined || text === '') return null
  if (text.startsWith('{')) {
    try {
      const o = JSON.parse(text) as { code?: unknown; params?: unknown; message?: unknown }
      if (typeof o.code === 'string' && typeof o.message === 'string') {
        const params = (typeof o.params === 'object' && o.params !== null ? o.params : {}) as AuftragsBausteine
        return { code: o.code, params, message: o.message }
      }
    } catch {
      // kein JSON: als Text behandeln
    }
  }
  return { code: null, params: {}, message: text }
}
