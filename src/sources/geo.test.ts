/**
 * Adapter Geopolitik und Sicherheitslage (S-GEO) gegen die Proben in docs/research/samples, dazu je Adapter:
 * Sperrseite mit HTTP 200, leere Antwort, fehlender Schlüssel und 429. Abgeschnittene Proben werden nur an der
 * Schnittstelle geschlossen (letzter vollständiger Datensatz), nie mit erfundenen Werten ergänzt.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { forgetSecrets } from '@/modules/conflict/logic/shared';
import { BLOCK, gdeltTsv, hdxSample, sample, sanctionsSample, travelSample, wikiSample, zipBase64 } from '@/modules/conflict/logic/test-fixtures';
import airspace, { czibCountry, fetchCzibs, parseCzibList } from './airspace.source';
import assemblies, { fetchBerlinAssemblies, parseBerlinAssemblies } from './assemblies.source';
import conflict, {
  fetchAcled, fetchDisplacement, fetchHdxDatasets, fetchReliefDisasters, fetchReliefReports, fetchUcdpApiEvents, fetchUcdpFile, fetchUcdpFiles, fetchWikidataConflicts,
  fetchWikiSummary, loadUcdpRecent,
} from './conflict.source';
import gdelt, { clearGdeltCache, fetchGdeltBatch, fetchGdeltDoc, fetchGdeltGkg, fetchGdeltLatest, gdeltLagNote, gdeltWindow, parseLastUpdate } from './gdelt.source';
import sanctions, { fetchEuSanctions, fetchOfacSdn, fetchOpenSanctions, fetchUnSanctions, parseEuSanctions, parseOfacSdn, parseUnSanctions } from './sanctions.source';
import travel, { fetchUsTravel, parseUsTravel } from './travel.source';

const ALL = [...gdelt, ...assemblies, ...conflict, ...travel, ...sanctions, ...airspace];

/* ── Kern-Nachbildung ─────────────────────────────────────────────────── */
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const enabled = (...ids: string[]): RpcHandlers => ({ 'repo.list': ({ table }) => (table === 'sources' ? ids.map((id) => ({ id, enabled: 1 })) : []) });
const present = (...names: string[]): RpcHandlers => ({ 'secrets.status': () => names.map((name) => ({ name, present: true, hint: null, hosts: [] })) });
/** Antwort wie vom Kern: JSON geparst, Bytes als Base64, sonst Text */
const reply = (body: string, headers: Record<string, string> = {}) => (req: NetRequest) =>
  netResponse(req.responseType === 'json' ? JSON.parse(body) : req.responseType === 'base64' ? btoa(body) : body, { headers });
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind ?? e.name);

/** Sperrseite mit HTTP 200: Bei JSON lehnt der Kern ab und liefert einen Auszug, sonst kommt die Seite an */
const blockedPage = (req: NetRequest) => {
  if (req.responseType === 'json') throw new CoreError({ code: 'invalid', message: 'json', detail: { status: 200, excerpt: BLOCK } });
  return netResponse(req.responseType === 'base64' ? btoa(BLOCK) : BLOCK);
};
const emptyBody = (req: NetRequest) => {
  if (req.responseType === 'json') throw new CoreError({ code: 'invalid', message: 'empty', detail: { status: 200, reason: 'empty' } });
  return netResponse('');
};
const tooMany = () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '120' } } }); };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(ALL);
  clearGdeltCache();
  forgetSecrets();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, Intervall, Zweck; nicht nutzbare nennen den Grund', () => {
    const ids = new Set<string>();
    for (const d of ALL) {
      expect(ids.has(d.id), d.id).toBe(false);
      ids.add(d.id);
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license.length, d.id).toBeGreaterThan(3);
      expect(Number.isFinite(d.intervalSec), d.id).toBe(true);
      expect(d.purpose.de && d.purpose.en, d.id).toBeTruthy();
      if (d.access === 'unavailable') expect(d.accessNote?.de.length, d.id).toBeGreaterThan(60);
      if (d.access === 'key') expect(d.secrets?.length, d.id).toBeGreaterThan(0);
    }
    expect(ALL.filter((d) => d.access === 'unavailable').map((d) => d.id).sort()).toEqual([
      'auswaertiges-amt', 'bundesregierung', 'bundestag-web', 'crisiswatch', 'ead-notam', 'gpsjam', 'hdx-hapi', 'ocha-feeds', 'safeairspace', 'streikankuendigungen',
      'un-peacekeeping', 'versammlungen-andere',
    ]);
    expect(ALL.filter((d) => d.access === 'key').map((d) => [d.id, d.secrets])).toEqual([['ucdp-api', ['ucdp']], ['acled', ['acled']], ['reliefweb', ['reliefweb_appname']]]);
    expect(ALL.find((d) => d.id === 'gpsjam')!.accessNote!.de).toMatch(/Entscheidung des Nutzers/);
  });
  it('gesperrte und nicht nutzbare Anbieter werden nie abgerufen', async () => {
    for (const id of ['gpsjam', 'auswaertiges-amt', 'bundestag-web', 'bundesregierung']) {
      expect(await testSource(id), id).toMatchObject({ ok: false });
      expect(await kindOf(fetchSource(id, { url: 'https://gpsjam.org/data/manifest.csv', expect: 'csv', validate: (b) => b })), id).toBe('disabled');
    }
    expect(fetches()).toHaveLength(0);
  });
  it('kostenpflichtige oder zugangspflichtige Quellen sind ab Werk aus', () => {
    for (const d of ALL.filter((x) => x.access === 'key')) expect(d.defaultEnabled ?? false, d.id).toBe(false);
  });
});

describe('GDELT Export', () => {
  it('liest lastupdate.txt und wechselt auf https', () => {
    expect(parseLastUpdate(sample('gdelt_lastupdate.txt'))).toEqual({ stamp: '20261217210000', exportUrl: 'https://data.gdeltproject.org/gdeltv2/20261217210000.export.CSV.zip', size: 79813 });
    expect(() => parseLastUpdate('<html>nichts</html>')).toThrow();
  });
  it('liest eine Exportdatei: Zip, TAB ohne Anführungszeichen, 61 Spalten', async () => {
    const zip = await zipBase64('20261217210000.export.CSV', gdeltTsv());
    core({ 'net.fetch': () => netResponse(zip) });
    const { parsed } = await fetchGdeltBatch('20261217210000');
    expect(parsed.total).toBe(3);
    expect(parsed.rows.map((r) => [r.id, r.code, r.country, r.precision, r.lat])).toEqual([
      ['1338583338', '141', 'IL', 'city', 31.4167], ['1338583342', '141', 'IL', 'city', 31.4167], ['1338583469', '143', 'CA', 'country', null],
    ]);
    expect(fetches()[0]).toMatchObject({ url: 'https://data.gdeltproject.org/gdeltv2/20261217210000.export.CSV.zip', responseType: 'base64', cacheTtlSec: 604800 });
  });
  it('Fenster: neueste Datei muss gelingen, ältere fehlen (404) oder scheitern einzeln', async () => {
    const zip = await zipBase64('x.export.CSV', gdeltTsv());
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
        if (req.url.includes('20261217204500')) throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404 } });
        if (req.url.includes('20261217203000')) throw new CoreError({ code: 'timeout', message: 'timeout' });
        return netResponse(zip);
      },
    });
    const w = await gdeltWindow(1);
    expect(w.latest).toBe('20261217210000');
    expect(w.stamps).toEqual(['20261217210000', '20261217201500']);
    expect(w.missing).toEqual(['20261217204500']);
    expect(w.failed.map((f) => f.stamp)).toEqual(['20261217203000']);
    expect(w.partial).toBe(true);
    // gleiche Ereigniskennungen aus zwei Dateien zählen einmal
    expect(w.rows).toHaveLength(3);
  });
  it('scheitert die neueste Datei, scheitert das Fenster', async () => {
    core({ 'net.fetch': (req) => (req.url.endsWith('lastupdate.txt') ? netResponse(sample('gdelt_lastupdate.txt')) : blockedPage(req)) });
    expect(await kindOf(gdeltWindow(1))).toBe('blocked');
  });
  /** Live 19.12.2026: lastupdate.txt nannte 00:45, der Zwischenspeicher des Anbieters lieferte für 00:45 und 00:30 noch HTTP 404 (Age 2.640 s), 00:15 war da */
  const notFound = () => { throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404, body: '', headers: { age: '2640', 'cache-control': 'public, max-age=3600' } } }); };
  it('neueste genannte Dateien noch 404: weicht auf die nächstältere aus und sagt das (FIX1)', async () => {
    const zip = await zipBase64('x.export.CSV', gdeltTsv());
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
        if (req.url.includes('20261217210000') || req.url.includes('20261217204500')) return notFound();
        return netResponse(zip);
      },
    });
    const w = await gdeltWindow(1);
    expect(w).toMatchObject({ announced: '20261217210000', latest: '20261217203000', unpublished: ['20261217210000', '20261217204500'], missing: [], failed: [], partial: false });
    expect(w.stamps).toEqual(['20261217203000', '20261217201500', '20261217200000', '20261217194500']);
    expect(w.latestAt).toBe(Date.UTC(2026, 11, 17, 20, 30));
    expect(w.rows).toHaveLength(3);
    expect(gdeltLagNote(w)).toBe('neueste 2 Dateien ab 17.12. 21:00 UTC beim Anbieter noch nicht abrufbar (HTTP 404), Stand 17.12. 20:30 UTC');
    // ein zweites Fenster in den nächsten Minuten fragt die 404-Dateien nicht erneut ab
    const before = fetches().length;
    const second = await gdeltWindow(1);
    const again = fetches().slice(before).map((r) => r.url);
    expect(again.some((u) => u.includes('20261217210000') || u.includes('20261217204500'))).toBe(false);
    expect(second.unpublished).toEqual(['20261217210000', '20261217204500']);
  });
  it('nach 8 Schritten zurück ohne Datei: Abruf fehlgeschlagen mit HTTP 404 und Grund', async () => {
    core({ 'net.fetch': (req) => (req.url.endsWith('lastupdate.txt') ? netResponse(sample('gdelt_lastupdate.txt')) : notFound()) });
    const e = await gdeltWindow(1).catch((x) => x);
    expect(e).toMatchObject({ kind: 'http', status: 404 });
    expect(e.message).toMatch(/17\.12\. 21:00 UTC.*8 davor.*HTTP 404/);
    expect(fetches().filter((r) => r.url.endsWith('.export.CSV.zip'))).toHaveLength(9);
  });
  it('nur 404 führt zur älteren Datei; eine Sperrseite der neuesten nicht', async () => {
    const zip = await zipBase64('x.export.CSV', gdeltTsv());
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
        if (req.url.includes('20261217210000')) return notFound();
        if (req.url.includes('20261217204500')) return blockedPage(req);
        return netResponse(zip);
      },
    });
    expect(await kindOf(gdeltWindow(1))).toBe('blocked');
  });
  it('Verbindungstest nennt die gelesene Datei und den Rückstand', async () => {
    const zip = await zipBase64('x.export.CSV', gdeltTsv());
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
        if (req.url.includes('20261217210000')) return notFound();
        return netResponse(zip);
      },
    });
    const r = await testSource('gdelt-events');
    expect(r).toMatchObject({ ok: true, count: 3 });
    expect(r.message).toMatch(/^Datei 20261217204500: 3 Zeilen.*neueste Datei ab 17\.12\. 21:00 UTC beim Anbieter noch nicht abrufbar \(HTTP 404\), Stand 17\.12\. 20:45 UTC$/);
  });
  it('Zip ohne lesbaren Export ist eine unbrauchbare Antwort', async () => {
    core({ 'net.fetch': () => netResponse(btoa('PK\u0003\u0004 kaputt')) });
    expect(await kindOf(fetchGdeltBatch('20261217210000'))).toBe('bad_payload');
  });
});

describe('GDELT DOC und GKG', () => {
  it('DOC: Probe, keine Treffer, 429 ohne Wiederholung', async () => {
    core({ 'net.fetch': reply(sample('gdelt_doc_artlist.json')) });
    const { data } = await fetchGdeltDoc('protest sourcelang:german', { timespan: '1d', max: 5 });
    expect(data.map((a) => a.domain)).toEqual(['taz.de', 'hessenschau.de']);
    expect(data[0]).toMatchObject({ seenAt: Date.UTC(2026, 11, 16, 21, 15), sourceCountry: 'Germany' });
    expect(fetches()[0]).toMatchObject({ retries: 0, cacheTtlSec: 900 });
    core({ 'net.fetch': () => netResponse({}) });
    expect((await fetchGdeltDoc('x', { timespan: '2d' })).data).toEqual([]);
  });
  it('GKG ist ab Werk aus; eingeschaltet liest er die Orte mit Genauigkeit', async () => {
    expect(await kindOf(fetchGdeltGkg())).toBe('disabled');
    core({ ...enabled('gdelt-gkg'), 'net.fetch': reply(sample('gdelt_v1_gkg_geojson.json')) });
    resetCore(ALL);
    const { data } = await fetchGdeltGkg();
    expect(data.map((p) => [p.place, p.precision])).toEqual([
      ['London, London, City Of, United Kingdom', 'city'], ['Timis, Romania (General), Romania', 'region'], ['Nigeria', 'country'],
    ]);
  });
});

describe('Versammlungen Berlin', () => {
  it('liest die Probe mit Ortszeit; Lizenz und fehlende Koordinaten stehen in der Quelle', async () => {
    core({ 'net.fetch': reply(sample('berlin_versammlungen.json')) });
    const { data } = await fetchBerlinAssemblies();
    expect(data.count).toBe(1228);
    expect(data.complete).toBe(false); // Probe enthält 3 von 1228 Einträgen
    expect(data.items.map((a) => [a.id, a.day, a.from, a.to])).toEqual([['2', '2026-12-17', '09:00', '10:00'], ['5', '2026-12-17', '09:00', '10:00'], ['8', '2026-12-17', '10:30', '13:00']]);
    expect(data.items[0].start).toBe(Date.UTC(2026, 11, 17, 8, 0)); // 09:00 MEZ
    expect(data.items[0]).toMatchObject({ plz: '12101', street: 'Tempelhofer Damm 12', topic: expect.stringContaining('rechter Straftaten') });
  });
  it('Berlin live (18.12.2026): HTML-Entitäten im Thema werden aufgelöst', () => {
    const { items } = parseBerlinAssemblies(JSON.parse(sample('berlin_versammlungen_live_2026-12-18.json')));
    expect(items[0].topic).toContain('Duʿāʾ Kumayl');
    expect(items[0].topic).not.toMatch(/&#\d+;/);
    expect(items[0]).toMatchObject({ plz: '12099', street: 'Ordensmeisterstr. 5', day: '2026-12-17' });
  });
  it('über Mitternacht und ohne Uhrzeit', () => {
    const { items } = parseBerlinAssemblies({ results: { count: 2 }, index: [
      { id: 1, datum: '31.12.2026', von: '22:00', bis: '02:00', thema: 'A', plz: '10117', strasse_nr: 'Pariser Platz', aufzugsstrecke: '' },
      { id: 2, datum: '01.01.2027', von: '', bis: '', thema: 'B', plz: '', strasse_nr: '', aufzugsstrecke: '' },
    ] });
    expect(items[0].end! - items[0].start!).toBe(4 * 3_600_000);
    expect(items[1].start).toBe(Date.UTC(2026, 11, 31, 23, 0));
  });
  it('leere Liste heißt keine Treffer, fehlender Index unbrauchbar', async () => {
    expect(parseBerlinAssemblies({ results: { count: 0 }, index: [] }).items).toEqual([]);
    core({ 'net.fetch': () => netResponse({ messages: { success: false } }) });
    expect(await kindOf(fetchBerlinAssemblies())).toBe('bad_payload');
  });
});

describe('UCDP', () => {
  it('Candidate-CSV der Probe mit mehrzeiligen Quellenfeldern', async () => {
    core({ 'net.fetch': reply(sample('ucdp_candidate_ged_head.csv')) });
    const { data } = await fetchUcdpFile({ url: 'https://ucdp.uu.se/downloads/candidateged/GEDEvent_v26_0_10.csv', version: '26.0.10', year: 2026, month: 10 });
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({
      id: '644785', conflictId: '484', violence: 3, sideA: 'Government of Afghanistan', sideB: 'Civilians', country: 'AF', precision: 'city', wherePrec: 1,
      lat: 34.663769, lon: 70.20739, start: Date.UTC(2026, 9, 6), deaths: { best: 1, low: 1, high: 1, civilians: 1 }, sourceOffices: ['Hasht e Subh Daily', 'Kabul Now'],
    });
    expect(data[1].deaths.best).toBe(0);
  });
  it('Download-Seite: monatliche Dateien, neueste zuerst; ohne Verweise unbrauchbar', async () => {
    const html = '<html><body><a href="/downloads/candidateged/GEDEvent_v26_0_9.csv">Sep</a><a href="https://ucdp.uu.se/downloads/candidateged/GEDEvent_v26_0_10.csv">Okt</a><a href="/downloads/candidateged/GEDEvent_v26_01_26_09.csv">Jan–Sep</a></body></html>';
    core({ 'net.fetch': reply(html) });
    expect((await fetchUcdpFiles()).data.map((f) => f.version)).toEqual(['26.0.10', '26.0.9']);
    core({ 'net.fetch': reply('<html><body>Wartung</body></html>') });
    resetCore(ALL);
    expect(await kindOf(fetchUcdpFiles(undefined, 0))).toBe('bad_payload');
  });
  it('Download-Seite gesperrt: erschlossene Dateinamen, fehlender Monat (404) wird übersprungen', async () => {
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('/downloads/')) return blockedPage(req);
        if (req.url.endsWith('GEDEvent_v26_0_11.csv')) throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404 } });
        return netResponse(sample('ucdp_candidate_ged_head.csv'));
      },
    });
    const r = await loadUcdpRecent(1, undefined, Date.UTC(2026, 11, 17));
    expect(r.guessed).toBe(true);
    expect(r.files.map((f) => f.version)).toEqual(['26.0.10']);
    expect(r.events).toHaveLength(2);
  });
  it('API nur mit Schlüssel: ausgeschaltet, fehlender Schlüssel, 401 aus der Probe', async () => {
    expect(await kindOf(fetchUcdpApiEvents('484'))).toBe('disabled');
    core(enabled('ucdp-api'));
    resetCore(ALL);
    expect(await kindOf(fetchUcdpApiEvents('484'))).toBe('missing_secret');
    expect(fetches()).toHaveLength(0);
    core({ ...enabled('ucdp-api'), ...present('ucdp'), 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '401', detail: { status: 401, body: sample('ucdp_api_401.txt') } }); } });
    resetCore(ALL);
    const err = await fetchUcdpApiEvents('484').catch((e) => e);
    expect(err).toMatchObject({ kind: 'http', status: 401 });
    expect(fetches()[0].headers).toEqual({ 'x-ucdp-access-token': '{{secret:ucdp}}' });
    expect(fetches()[0].url).toBe('https://ucdpapi.pcr.uu.se/api/gedevents/26.1?pagesize=1000&Conflict=484');
  });
});

describe('ACLED und ReliefWeb (nur mit Zugang)', () => {
  const range = { from: Date.UTC(2026, 11, 10), to: Date.UTC(2026, 11, 17) };
  it('ACLED: aus, ohne Schlüssel, mit Schlüssel als Bearer; Akteure und Notizen werden nicht übernommen', async () => {
    expect(await kindOf(fetchAcled([['event_type', 'Protests']], range))).toBe('disabled');
    core(enabled('acled'));
    resetCore(ALL);
    expect(await kindOf(fetchAcled([['event_type', 'Protests']], range))).toBe('missing_secret');
    // Aufbau nach der ACLED-Dokumentation (keine Probe verfügbar, Zugang gesperrt)
    const doc = { success: true, data: [{ event_id_cnty: 'DEU1', event_date: '2026-12-16', event_type: 'Protests', sub_event_type: 'Peaceful protest', actor1: 'Protesters (Germany)', notes: 'Name einer Person', country: 'Germany', admin1: 'Berlin', location: 'Berlin', latitude: '52.52', longitude: '13.41', geo_precision: '1', fatalities: '0', timestamp: '1797400000' }] };
    core({ ...enabled('acled'), ...present('acled'), 'net.fetch': () => netResponse(doc) });
    resetCore(ALL);
    const { data } = await fetchAcled([['event_type', 'Protests']], range);
    expect(data[0]).toEqual({ id: 'DEU1', date: Date.UTC(2026, 11, 16), day: '2026-12-16', eventType: 'Protests', subEventType: 'Peaceful protest', country: 'DE', countryName: 'Germany', admin1: 'Berlin', location: 'Berlin', lat: 52.52, lon: 13.41, geoPrecision: 1, fatalities: 0, sourceScale: null, updatedAt: 1797400000000 });
    expect(JSON.stringify(data)).not.toMatch(/Protesters|Name einer Person/);
    const req = fetches()[0];
    expect(req.headers).toEqual({ authorization: 'Bearer {{secret:acled}}' });
    expect(req.url).toContain('event_date=2026-12-10%7C2026-12-17');
  });
  it('ReliefWeb: Appname als Platzhalter in der Abfrage; 403 aus der Probe ist „Abruf fehlgeschlagen“', async () => {
    core({ ...enabled('reliefweb') });
    resetCore(ALL);
    expect(await kindOf(fetchReliefReports('SDN'))).toBe('missing_secret');
    const [forbidden] = sample('reliefweb_403_appname.json').split('\n');
    core({ ...enabled('reliefweb'), ...present('reliefweb_appname'), 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '403', detail: { status: 403, body: forbidden } }); } });
    resetCore(ALL);
    expect(await fetchReliefDisasters().catch((e) => e)).toMatchObject({ kind: 'http', status: 403 });
    expect(fetches()[0].url).toMatch(/^https:\/\/api\.reliefweb\.int\/v2\/disasters\?appname=\{\{secret:reliefweb_appname\}\}&/);
  });
});

describe('HDX, UNHCR, Wikidata, Wikipedia', () => {
  it('HDX: Paket der Probe im CKAN-Umschlag; success=false ist unbrauchbar', async () => {
    core({ 'net.fetch': () => netResponse(hdxSample()) });
    const { data } = await fetchHdxDatasets('BDI');
    expect(data).toEqual({ total: 127, datasets: [{ name: 'ucdp-data-for-burundi', title: 'Burundi - Data on Conflict Events', organization: 'HDX', license: 'cc-by-igo', modifiedAt: Date.parse('2026-03-01T20:33:06.508Z'), period: '[1990-08-13T00:00:00 TO 2024-12-28T23:59:59]', url: 'https://data.humdata.org/dataset/ucdp-data-for-burundi' }] });
    expect(fetches()[0].url).toBe('https://data.humdata.org/api/3/action/package_search?fq=groups%3Abdi&rows=8&sort=metadata_modified%20desc');
    core({ 'net.fetch': () => netResponse({ success: false, error: { message: 'x' } }) });
    resetCore(ALL);
    expect(await kindOf(fetchHdxDatasets('BDI'))).toBe('bad_payload');
  });
  it('UNHCR: Probe mit Zahlen als Text, „-“ heißt keine Angabe', async () => {
    core({ 'net.fetch': reply(sample('unhcr_population.json')) });
    const { data } = await fetchDisplacement(undefined, Date.UTC(2026, 11, 17));
    expect(data.year).toBe(2024);
    expect(data.items[0]).toMatchObject({ iso3: 'AFG', iso2: 'AF', refugees: 5766586, asylumSeekers: 384732, idps: 3199710, otherInNeed: null });
    expect(data.items[1]).toMatchObject({ iso3: 'AIA', refugees: 0, asylumSeekers: 5 });
    expect(fetches()[0].url).toBe('https://api.unhcr.org/population/v1/population/?limit=1000&yearFrom=2024&yearTo=2025&coo_all=true&page=1');
  });
  it('Wikidata: Probe (eine Zeile je Teilnehmer) und gruppierte Form der App', async () => {
    core({ 'net.fetch': reply(sample('wikidata_ongoing_conflicts.json')) });
    const { data } = await fetchWikidataConflicts();
    expect(data.map((c) => [c.qid, c.name, c.lat, c.lon, c.parties.map((p) => p.name)])).toEqual([
      ['Q123036458', 'Israeli invasion of the Gaza Strip', 31.5, 34.5, ['Hamas', 'Israel Defense Forces']],
      ['Q2946372', 'Mali War', 12.65, -8.000555555, []],
    ]);
    expect(fetches()[0]).toMatchObject({ headers: { accept: 'application/sparql-results+json' }, cacheTtlSec: 86400 });
    const grouped = { results: { bindings: [{ c: { value: 'http://www.wikidata.org/entity/Q1' }, cLabel: { value: 'Krieg A' }, countries: { value: 'UA|RU' }, parts: { value: 'http://www.wikidata.org/entity/Q159~Russland~RU|http://www.wikidata.org/entity/Q212~Ukraine~UA' }, enwiki: { value: 'https://en.wikipedia.org/wiki/Russo-Ukrainian_war' } }] } };
    core({ 'net.fetch': () => netResponse(grouped) });
    resetCore(ALL);
    const [c] = (await fetchWikidataConflicts(undefined, 0)).data;
    expect(c).toMatchObject({ countries: ['UA', 'RU'], parties: [{ qid: 'Q159', name: 'Russland', iso2: 'RU' }, { qid: 'Q212', name: 'Ukraine', iso2: 'UA' }], enwiki: 'Russo-Ukrainian war' });
  });
  it('Wikipedia: Kurzfassung der Probe; 404 heißt kein Artikel', async () => {
    core({ 'net.fetch': () => netResponse(wikiSample()) });
    const r = await fetchWikiSummary('en', 'Russo-Ukrainian war');
    expect(r!.data).toMatchObject({ title: 'Russo-Ukrainian war', qid: 'Q15860072', revisedAt: Date.UTC(2026, 11, 17, 8, 2, 32), url: 'https://en.wikipedia.org/wiki/Russo-Ukrainian_war' });
    expect(r!.data.extract).toMatch(/^The Russo-Ukrainian war began in February 2014/);
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404 } }); } });
    resetCore(ALL);
    expect(await fetchWikiSummary('de', 'Gibt es nicht')).toBeNull();
  });
});

describe('Reisewarnungen, Sanktionen, Luftraum', () => {
  it('US-Reisehinweise: Land aus FIPS (MU = Oman), Stufe und Gefahren', async () => {
    core({ 'net.fetch': () => netResponse(travelSample()) });
    const { data } = await fetchUsTravel();
    expect(data.advisories).toHaveLength(1);
    expect(data.advisories[0]).toMatchObject({ country: 'OM', name: 'Oman', level: 3, risks: expect.arrayContaining(['armed-conflict', 'terrorism']), updatedAt: Date.parse('2026-12-11T00:00:00Z') });
    expect(parseUsTravel([{ Title: 'Kein Hinweis' }]).skipped).toBe(1);
  });
  it('EU-Sanktionskarte: Regime mit Land, Beschluss und Änderungsdatum', async () => {
    core({ 'net.fetch': () => netResponse(sanctionsSample()) });
    const { data } = await fetchEuSanctions();
    expect(data[0]).toMatchObject({ id: '1', country: 'AF', countryName: 'Afghanistan', adoptedBy: 'UN', amendedAt: 1726178400000, title: 'Restrictive measures imposed with respect to the Taliban' });
    expect(() => parseEuSanctions({ regimes: [] })).toThrow();
  });
  it('UN- und OFAC-Liste werden gezählt, nicht als Personen ausgegeben', () => {
    const un = parseUnSanctions(sample('un_sanctions_consolidated_head.xml'));
    expect(un.generatedAt).toBe(Date.parse('2026-12-17T00:00:03.694Z'));
    expect(un.individuals).toBeGreaterThan(0);
    expect(un.byRegime.DRC).toBe(un.individuals);
    const ofac = parseOfacSdn(sample('ofac_sdn_head.xml'));
    expect(ofac).toMatchObject({ generatedAt: Date.UTC(2026, 11, 17), recordCount: 19617 });
    expect(ofac.byRegime.CUBA).toBeGreaterThanOrEqual(2);
    expect(() => parseUnSanctions('<html></html>')).toThrow();
  });
  it('EASA: Spaltenreihenfolge über das Ausgabejahr, Land aus dem Titel, Meeresgebiet ohne Land', () => {
    const list = parseCzibList(`<html><body><div>${sample('easa_czib_list_excerpt.txt')}</div></body></html>`);
    const by = Object.fromEntries(list.map((c) => [c.id, c]));
    expect(by['CZIB-2022-01']).toMatchObject({ title: 'Airspace of Ukraine', country: 'UA', revision: 14, active: true, issuedAt: Date.UTC(2022, 1, 24), validUntil: Date.UTC(2027, 0, 31) });
    expect(by['CZIB-2023-01']).toMatchObject({ title: 'Airspace of Sudan', country: 'SD', issuedAt: Date.UTC(2023, 3, 26) });
    expect(by['CZIB-2025-01']).toMatchObject({ country: 'RU', revision: 3 });
    expect(by['CZIB-2026-08']).toMatchObject({ title: 'Airspace of Jordan', country: 'JO' });
    expect(by['CZIB-2026-07']).toMatchObject({ title: 'Airspace of the Persian Gulf and Gulf of Oman', country: null });
    expect(by['CZIB-2018-02']).toMatchObject({ country: 'PK', area: 'Baluchistan and Khyber Pakhtunkhwa provinces' });
    for (const c of list) expect(new Date(c.issuedAt!).getUTCFullYear(), c.id).toBe(Number(c.id.slice(5, 9)));
    expect(czibCountry('Airspace of the Russian Federation')).toEqual({ country: 'RU', area: null });
  });
  it('EASA als Tabelle: jede Zeile ein Bulletin, inaktive erkannt', async () => {
    const html = `<html><body><table>
      <tr><td>Airspace of Mali</td><td>CZIB-2017-05R12</td><td>Status: Active</td><td>view</td><td>01/09/2017</td><td>01/06/2026</td><td>31/12/2026</td></tr>
      <tr><td>Airspace of Libya</td><td>CZIB-2017-03R9</td><td>Status: Withdrawn</td><td>view</td><td>15/05/2017</td><td>01/01/2026</td><td>01/06/2026</td></tr>
    </table></body></html>`;
    core({ 'net.fetch': reply(html) });
    const { data } = await fetchCzibs();
    expect(data.map((c) => [c.id, c.country, c.active, c.revision])).toEqual([['CZIB-2017-05', 'ML', true, 12], ['CZIB-2017-03', 'LY', false, 9]]);
  });
  it('EASA: Seite ohne erkennbare Bulletins ist keine Trefferliste, sondern ein fehlgeschlagener Test', async () => {
    core({ 'net.fetch': reply('<html><body><p>Neue Seite</p></body></html>') });
    expect(await testSource('easa-czib')).toMatchObject({ ok: false, count: 0 });
  });
});

/* ── Fehlerarten je Adapter ───────────────────────────────────────────── */
const ADAPTERS: [string, string, () => Promise<unknown>][] = [
  ['gdelt-events', 'lastupdate', () => fetchGdeltLatest()],
  ['gdelt-events', 'Export', () => fetchGdeltBatch('20261217210000')],
  ['gdelt-doc', 'DOC', () => fetchGdeltDoc('protest')],
  ['berlin-versammlungen', 'Berlin', () => fetchBerlinAssemblies()],
  ['ucdp', 'Candidate-CSV', () => fetchUcdpFile({ url: 'https://ucdp.uu.se/downloads/candidateged/GEDEvent_v26_0_10.csv', version: '26.0.10', year: 2026, month: 10 })],
  ['ucdp', 'Download-Seite', () => fetchUcdpFiles()],
  ['hdx', 'HDX', () => fetchHdxDatasets('SDN')],
  ['unhcr', 'UNHCR', () => fetchDisplacement()],
  ['conflict-wikidata', 'Wikidata', () => fetchWikidataConflicts()],
  ['conflict-wikipedia', 'Wikipedia', () => fetchWikiSummary('en', 'X')],
  ['us-travel', 'Reisehinweise', () => fetchUsTravel()],
  ['eu-sanctionsmap', 'Sanktionskarte', () => fetchEuSanctions()],
  ['un-sanctions', 'UN-Liste', () => fetchUnSanctions()],
  ['easa-czib', 'EASA', () => fetchCzibs()],
];
const KEYED: [string, string, () => Promise<unknown>][] = [
  ['ucdp-api', 'UCDP-API', () => fetchUcdpApiEvents('484')],
  ['acled', 'ACLED', () => fetchAcled([], { from: 0, to: 1 })],
  ['reliefweb', 'ReliefWeb', () => fetchReliefReports('SDN')],
  ['ofac-sdn', 'OFAC (ab Werk aus)', () => fetchOfacSdn()],
  ['opensanctions', 'OpenSanctions (ab Werk aus)', () => fetchOpenSanctions()],
];

describe.each([...ADAPTERS, ...KEYED])('%s: %s', (id, _name, call) => {
  const keyed = KEYED.some(([k]) => k === id);
  const on = () => {
    const secret = ALL.find((d) => d.id === id)?.secrets ?? [];
    return { ...enabled(id), ...present(...secret) };
  };
  it('Sperrseite mit HTTP 200 → gesperrt', async () => {
    core({ ...on(), 'net.fetch': blockedPage });
    resetCore(ALL);
    expect(await kindOf(call())).toBe('blocked');
  });
  it('leere Antwort → unbrauchbar, nicht „keine Treffer“', async () => {
    core({ ...on(), 'net.fetch': emptyBody });
    resetCore(ALL);
    expect(await kindOf(call())).toBe('bad_payload');
  });
  it('429 → Abruflimit, danach kein weiterer Abruf bis zur Freigabe', async () => {
    core({ ...on(), 'net.fetch': tooMany });
    resetCore(ALL);
    expect(await kindOf(call())).toBe('rate_limited');
    const n = fetches().length;
    expect(await kindOf(call())).toBe('rate_limited');
    expect(fetches()).toHaveLength(n);
  });
  it.runIf(keyed)('ohne Freischaltung oder ohne Schlüssel kein Abruf', async () => {
    expect(await kindOf(call())).toBe('disabled');
    const def = ALL.find((d) => d.id === id)!;
    if (def.secrets?.length) {
      core(enabled(id));
      resetCore(ALL);
      expect(await kindOf(call())).toBe('missing_secret');
    }
    expect(fetches()).toHaveLength(0);
  });
});
