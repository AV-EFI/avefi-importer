/*
 * GET /api/health (#42): Bewertung, Token, oeffentliche und Detailstufe,
 * Lebenszeichen des Workers.
 *
 * Anlass waren #38 und #39. Zweimal sah die Oberflaeche gesund aus, waehrend
 * der Worker etwas nicht erreichte: einmal den Pruefdienst, einmal das Netz zu
 * lobid, VIAF und Wikidata.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  adresseOhneZugang,
  bewerte,
  detailAntwort,
  fehlerCode,
  messe,
  normdatenZustand,
  oeffentlicheAntwort,
  pruefeToken,
  tokenAusAnfrage,
  workerZustand,
  WORKER_STILL_SEKUNDEN,
  type Erhebung,
  type Erreichbarkeit,
  type WorkerZeile
} from '../../server/lib/gesundheit'
import { AuthorityHttpError } from '../../server/lib/authority/http'
import { PruefdienstHttpFehler } from '../../server/worker/validate'
import { meldeWechsel, probeUrls, pruefeAusWorkerSicht, starteLebenszeichen } from '../../server/worker/lebenszeichen'

const OK: Erreichbarkeit = { status: 'ok', geprueft: '2026-12-18T15:00:00.000Z', dauerMs: 12, fehler: null }
const FEHLER: Erreichbarkeit = { status: 'fehler', geprueft: '2026-12-18T15:00:00.000Z', dauerMs: 6000, fehler: 'network ENETUNREACH' }

function zeile(teil: Partial<WorkerZeile> = {}): WorkerZeile {
  return {
    started_at: '2026-12-18T14:50:00.000Z',
    seen_at: '2026-12-18T15:00:00.000Z',
    alter_s: 10,
    aktiv: 1,
    pruefungen: { pruefdienst: OK, normdatenEin: true, normdaten: { gnd: OK, viaf: OK, wikidata: OK } },
    info: { version: '2.0.0', commit: null, node: 'v24', maxUptimeSekunden: 600, authorityLimit: 500 },
    ...teil
  }
}

function erhebung(teil: Partial<Erhebung> = {}): Erhebung {
  return { db: OK, pruefdienst: OK, pruefdienstSchema: '3.0', worker: zeile(), warteschlange: null, ...teil }
}

describe('Bewertung', () => {
  it('ist ok, wenn alles geht', () => {
    expect(bewerte({ db: 'ok', pruefdienst: 'ok', worker: 'ok', normdaten: 'ok' })).toEqual({ status: 'ok', http: 200 })
  })

  it.each(['db', 'pruefdienst', 'worker'] as const)('meldet 503, wenn %s ausfaellt', (teil) => {
    const t = { db: 'ok', pruefdienst: 'ok', worker: 'ok', normdaten: 'ok', [teil]: 'fehler' } as const
    expect(bewerte(t)).toEqual({ status: 'fehler', http: 503 })
  })

  it('bleibt bei 200, wenn nur Normdatenquellen fehlen', () => {
    expect(bewerte({ db: 'ok', pruefdienst: 'ok', worker: 'ok', normdaten: 'fehler' })).toEqual({ status: 'eingeschraenkt', http: 200 })
  })

  it('wertet ausgeschaltete oder unbekannte Normdaten nicht als Stoerung', () => {
    expect(bewerte({ db: 'ok', pruefdienst: 'ok', worker: 'ok', normdaten: 'aus' }).http).toBe(200)
    expect(bewerte({ db: 'ok', pruefdienst: 'ok', worker: 'ok', normdaten: 'unbekannt' }).status).toBe('ok')
  })
})

describe('Worker und Normdaten aus Sicht des Workers', () => {
  it('gilt ohne Zeile als ausgefallen', () => {
    expect(workerZustand(null)).toBe('fehler')
  })

  it('gilt nach zwei Minuten ohne Meldung als ausgefallen', () => {
    expect(workerZustand(zeile({ alter_s: WORKER_STILL_SEKUNDEN }))).toBe('ok')
    expect(workerZustand(zeile({ alter_s: WORKER_STILL_SEKUNDEN + 1 }))).toBe('fehler')
  })

  it('meldet Normdaten als aus, wenn der Worker sie ausgeschaltet hat', () => {
    expect(normdatenZustand(zeile({ pruefungen: { pruefdienst: OK, normdatenEin: false, normdaten: null } }))).toBe('aus')
  })

  it('meldet fehler, sobald eine Quelle nicht antwortet (#38)', () => {
    expect(normdatenZustand(zeile({ pruefungen: { pruefdienst: OK, normdatenEin: true, normdaten: { gnd: OK, viaf: FEHLER, wikidata: OK } } }))).toBe('fehler')
  })

  it('weiss ohne lebenden Worker oder vor der ersten Pruefung nichts', () => {
    expect(normdatenZustand(null)).toBe('unbekannt')
    expect(normdatenZustand(zeile({ alter_s: 999 }))).toBe('unbekannt')
    expect(normdatenZustand(zeile({ pruefungen: { pruefdienst: null, normdatenEin: true, normdaten: null } }))).toBe('unbekannt')
  })
})

describe('Token', () => {
  it('liest den Bearer-Kopf vor dem Anfrageparameter', () => {
    expect(tokenAusAnfrage('Bearer abc', 'xyz')).toBe('abc')
    expect(tokenAusAnfrage('bearer   abc ', undefined)).toBe('abc')
    expect(tokenAusAnfrage(undefined, 'xyz')).toBe('xyz')
    expect(tokenAusAnfrage('Basic dTpw', ['xyz'])).toBe('xyz')
    expect(tokenAusAnfrage(undefined, '')).toBeNull()
    expect(tokenAusAnfrage('Bearer ', undefined)).toBeNull()
  })

  it('kennt ohne HEALTH_TOKEN keine Detailstufe', () => {
    expect(pruefeToken('irgendwas', '')).toBe('aus')
    expect(pruefeToken(null, undefined)).toBe('aus')
    expect(pruefeToken('irgendwas', '   ')).toBe('aus')
  })

  it('unterscheidet fehlend, falsch und richtig', () => {
    expect(pruefeToken(null, 'geheim')).toBe('fehlt')
    expect(pruefeToken('geheim2', 'geheim')).toBe('falsch')
    expect(pruefeToken('g', 'geheim')).toBe('falsch')
    expect(pruefeToken('geheim', 'geheim')).toBe('ok')
  })
})

describe('oeffentliche Stufe', () => {
  it('enthaelt nur Zustaende und die letzte Worker-Meldung', () => {
    const { http, body } = oeffentlicheAntwort(erhebung())
    expect(http).toBe(200)
    expect(body).toEqual({
      status: 'ok',
      db: 'ok',
      pruefdienst: 'ok',
      worker: { status: 'ok', letzteMeldung: '2026-12-18T15:00:00.000Z' },
      normdaten: 'ok'
    })
  })

  it('verraet weder Versionen noch Fehlercodes noch Adressen', () => {
    const text = JSON.stringify(oeffentlicheAntwort(erhebung({ pruefdienst: FEHLER })).body)
    expect(text).not.toMatch(/ENETUNREACH|2\.0\.0|3\.0|http:\/\/|dauerMs/)
  })

  it('meldet 503 ohne Worker', () => {
    const { http, body } = oeffentlicheAntwort(erhebung({ worker: null }))
    expect(http).toBe(503)
    expect(body.worker).toEqual({ status: 'fehler', letzteMeldung: null })
    expect(body.normdaten).toBe('unbekannt')
  })
})

describe('Detailstufe', () => {
  const umgebung = {
    appVersion: '2.0.0',
    appCommit: 'abc1234',
    node: 'v24.19.0',
    berichtsvertrag: '2.0',
    normdatenWeb: true,
    authorityLimit: 500,
    validateUrl: 'http://nutzer:passwort@validate:8000/?x=1',
    demoSchutz: false
  }

  it('zeigt Versionen, Worker, Warteschlange und Konfiguration', () => {
    const e = erhebung({ warteschlange: { wartend: 2, laufend: 1, aeltesterWartenderSeit: null, fehlgeschlagen24h: 0 } })
    const { http, body } = detailAntwort(e, umgebung)
    expect(http).toBe(200)
    expect(body.version).toEqual({ app: '2.0.0', commit: 'abc1234', node: 'v24.19.0', berichtsvertrag: '2.0', pruefdienstSchema: '3.0' })
    expect(body.worker.normdaten).toEqual({ gnd: OK, viaf: OK, wikidata: OK })
    expect(body.worker.laufzeitSekunden).toBe(610)
    expect(body.warteschlange?.wartend).toBe(2)
    expect(body.konfiguration.validateUrl).toBe('http://validate:8000')
    expect(body.konfiguration.normdatenWorker).toBe(true)
  })

  it('hat denselben Gesamtzustand wie die oeffentliche Stufe', () => {
    const e = erhebung({ db: FEHLER })
    expect(detailAntwort(e, umgebung).body.status).toBe(oeffentlicheAntwort(e).body.status)
    expect(detailAntwort(e, umgebung).http).toBe(503)
    expect(detailAntwort(e, umgebung).body.db.fehler).toBe('network ENETUNREACH')
  })
})

describe('Fehlercodes und Messung', () => {
  it('nennt Art, aber keinen Text', () => {
    expect(fehlerCode(new AuthorityHttpError('HTTP 503 bei https://lobid.org', 503, true), 6000)).toBe('http 503')
    expect(fehlerCode(new PruefdienstHttpFehler(500), 6000)).toBe('http 500')
    expect(fehlerCode(Object.assign(new Error('x'), { name: 'TimeoutError' }), 6000)).toBe('timeout')
    expect(fehlerCode(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 6000)).toBe('network ECONNREFUSED')
    expect(fehlerCode(new Error('etwas mit https://geheim.intern'), 6000)).toBe('other')
  })

  it('wirft nie und misst die Dauer', async () => {
    let t = 1000
    const jetzt = () => t
    const gut = await messe(async () => { t += 15 }, 1000, jetzt)
    expect(gut).toMatchObject({ status: 'ok', dauerMs: 15, fehler: null })
    const schlecht = await messe(async () => { throw new PruefdienstHttpFehler(502) }, 1000, jetzt)
    expect(schlecht).toMatchObject({ status: 'fehler', fehler: 'http 502' })
  })

  it('entfernt Zugangsdaten aus Adressen', () => {
    expect(adresseOhneZugang('https://a:b@host:8000/pfad/?token=x#y')).toBe('https://host:8000/pfad')
    expect(adresseOhneZugang('kaputt')).toBe('(keine gueltige Adresse)')
  })
})

describe('Pruefung aus Sicht des Workers', () => {
  function antwort(status: number, body: unknown = {}) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }

  it('fragt ohne Normdaten nur den Pruefdienst', async () => {
    const doFetch = vi.fn(async () => antwort(200, { schema: { version: '3.0' } }))
    const p = await pruefeAusWorkerSicht({ normdatenEin: false, doFetch: doFetch as unknown as typeof fetch })
    expect(p.normdatenEin).toBe(false)
    expect(p.normdaten).toBeNull()
    expect(p.pruefdienst?.status).toBe('ok')
    expect(doFetch).toHaveBeenCalledTimes(1)
  })

  it('fragt bei eingeschalteten Normdaten jede Quelle genau einmal', async () => {
    const urls: string[] = []
    const doFetch = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url))
      return String(url).includes('viaf') ? antwort(503) : antwort(200, {})
    })
    const p = await pruefeAusWorkerSicht({ normdatenEin: true, doFetch: doFetch as unknown as typeof fetch })
    expect(p.normdaten?.gnd?.status).toBe('ok')
    expect(p.normdaten?.wikidata?.status).toBe('ok')
    expect(p.normdaten?.viaf).toMatchObject({ status: 'fehler', fehler: 'http 503' })
    // Kein Wiederholen: Gefragt ist, ob die Quelle jetzt antwortet.
    expect(urls.filter((u) => u.includes('viaf'))).toHaveLength(1)
    expect(urls).toHaveLength(4)
  })

  it('fragt bei jeder Quelle nach genau einem Treffer', () => {
    const u = probeUrls()
    expect(u.gnd).toContain('lobid.org')
    expect(u.gnd).toContain('size=1')
    expect(u.wikidata).toContain('limit=1')
    expect(u.viaf).toContain('viaf')
  })
})

describe('Lebenszeichen', () => {
  function sqlAttrappe() {
    const aufrufe: string[] = []
    const sql = Object.assign(
      (strings: TemplateStringsArray) => {
        aufrufe.push(strings.join('?').replace(/\s+/g, ' ').trim())
        return Promise.resolve([])
      },
      { json: (v: unknown) => v }
    )
    return { sql: sql as never, aufrufe }
  }

  it('schreibt sofort und prueft hoechstens alle fuenf Minuten', async () => {
    const { sql, aufrufe } = sqlAttrappe()
    let t = 0
    const fetchJson = vi.fn(async () => ({}))
    const doFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const lz = starteLebenszeichen(sql, {
      normdatenEin: true,
      fetchJson,
      doFetch: doFetch as unknown as typeof fetch,
      info: { version: '2.0.0', commit: null, node: 'v24', maxUptimeSekunden: 600, authorityLimit: 500 },
      id: 'test:1',
      jetzt: () => t,
      log: { warn: () => undefined, log: () => undefined }
    }, false)
    await lz.takt()
    expect(fetchJson).toHaveBeenCalledTimes(3)
    t += 30_000
    await lz.takt()
    expect(fetchJson).toHaveBeenCalledTimes(3)
    t += 5 * 60_000
    await lz.takt()
    expect(fetchJson).toHaveBeenCalledTimes(6)
    expect(aufrufe.filter((a) => a.startsWith('INSERT INTO worker_status')).length).toBeGreaterThanOrEqual(3)
    expect(aufrufe.some((a) => a.startsWith('DELETE FROM worker_status'))).toBe(true)
    await lz.stop()
  })

  it('meldet einen Schreibfehler einmal und nicht bei jedem Takt', async () => {
    const warn = vi.fn()
    const sql = Object.assign(() => Promise.reject(new Error('relation "worker_status" does not exist')), { json: (v: unknown) => v })
    const lz = starteLebenszeichen(sql as never, {
      normdatenEin: false,
      doFetch: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
      info: { version: null, commit: null, node: 'v24', maxUptimeSekunden: null, authorityLimit: 500 },
      log: { warn, log: () => undefined }
    }, false)
    await lz.takt()
    await lz.takt()
    await lz.takt()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('schreibt nur beim Wechsel der Erreichbarkeit ins Log', () => {
    const warn = vi.fn()
    const log = vi.fn()
    const vorher = { pruefdienst: OK, normdatenEin: true, normdaten: { gnd: OK, viaf: OK, wikidata: OK } }
    const nachher = { pruefdienst: OK, normdatenEin: true, normdaten: { gnd: FEHLER, viaf: OK, wikidata: OK } }
    meldeWechsel(vorher, vorher, { warn, log })
    expect(warn).not.toHaveBeenCalled()
    meldeWechsel(vorher, nachher, { warn, log })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('GND'))
    meldeWechsel(nachher, vorher, { warn, log })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('wieder erreichbar'))
  })
})

describe('Einbindung', () => {
  const quelle = (pfad: string) => readFileSync(new URL(`../../${pfad}`, import.meta.url), 'utf8')

  it('laesst /api/health am Demo-Zugriffsschutz vorbei', () => {
    expect(quelle('server/middleware/00.demo-gate.ts')).toContain("path === '/api/health'")
  })

  it('legt die Tabelle worker_status im Schema an', () => {
    expect(quelle('db/schema.sql')).toMatch(/CREATE TABLE IF NOT EXISTS worker_status/)
  })

  it('startet und beendet das Lebenszeichen im Worker', () => {
    const main = quelle('server/worker/main.ts')
    expect(main).toContain('starteLebenszeichen(')
    expect(main).toContain('lebenszeichen.stop()')
  })

  it('haelt den Endpunkt duenn', () => {
    const ep = quelle('server/api/health.get.ts')
    expect(ep).not.toMatch(/SELECT|INSERT/)
  })
})
