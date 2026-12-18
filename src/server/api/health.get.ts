/*
 * GET /api/health — Zustand von Datenbank, Pruefdienst, Worker und Normdaten (#42).
 *
 * Ohne Anmeldung und auch bei gesetztem DEMO_PASSWORD erreichbar, damit ein
 * Uptime-Check oder eine Kubernetes-Probe ihn nutzen kann. Oeffentlich stehen
 * nur Zustaende darin. Mit HEALTH_TOKEN (`Authorization: Bearer …` oder
 * `?token=…`) kommen Versionen, Worker im Detail, Warteschlange und
 * Konfiguration dazu. Ein falsches Token ergibt 401.
 *
 * 200 bei `ok` und `eingeschraenkt`, 503 bei `fehler`. Die Logik steht in
 * server/lib/gesundheit.ts; hier wird nur uebersetzt.
 */
import { db } from '../db'
import { authorityEnabledFromEnv, authorityLimitFromEnv } from '../lib/authority/resolve'
import { detailAntwort, erhebe, oeffentlicheAntwort, pruefeToken, tokenAusAnfrage } from '../lib/gesundheit'
import { baseUrl, EXPECTED_REPORT_CONTRACT } from '../worker/validate'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const gegeben = tokenAusAnfrage(getRequestHeader(event, 'authorization'), getQuery(event).token)
  const token = pruefeToken(gegeben, process.env.HEALTH_TOKEN || String(config.healthToken ?? ''))
  if (token === 'falsch') {
    setResponseHeader(event, 'www-authenticate', 'Bearer realm="AVefi Importer health"')
    throw createError({ statusCode: 401, statusMessage: 'Invalid health token.' })
  }
  const detail = token === 'ok'

  const erhebung = await erhebe(db(), { detail })
  const antwort = detail
    ? detailAntwort(erhebung, {
      appVersion: String(config.appVersion ?? '') || null,
      appCommit: (process.env.APP_COMMIT || String(config.appCommit ?? '')).trim() || null,
      node: process.version,
      berichtsvertrag: EXPECTED_REPORT_CONTRACT,
      normdatenWeb: authorityEnabledFromEnv(),
      authorityLimit: authorityLimitFromEnv(),
      validateUrl: baseUrl(),
      demoSchutz: (process.env.DEMO_PASSWORD || String(config.demoPassword ?? '')) !== ''
    })
    : oeffentlicheAntwort(erhebung)

  setResponseStatus(event, antwort.http)
  return antwort.body
})
