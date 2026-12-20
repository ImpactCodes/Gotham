import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import { cameraItem } from '@/layers/webcams.layers';
import { cameraById, CATALOG_GROUPS, filterCameras, loadGroup, loadProvidersIn, resetWindyCatalogs, useCatalog, WINDY_CATALOG_RETRY_MS, WINDY_CATALOG_WAIT_MS, type CatalogGroup } from './catalog';
import { analysisPermission, mayAnalyse } from './analysis';
import { checkCamera, checkYoutube, checkYoutubeCameras, refineEmbedDenied, reportPlayback } from './check';
import { BASE_SOURCES, baseCameras, fallbackOf, parseDigitraffic, parseTfl, parseWindy } from './providers';
import { parseSkyline, SKYLINE_LICENSE, SKYLINE_LIVE_LINK, SKYLINE_SOURCE, skylineCameras } from './skyline';
import list from './cameras.json';
import { statusOf, timeZoneOf } from './status';
import type { Camera } from './types';
import { fitSlots, placeCamera, saveOwnCamera, walls } from './walls';

const handlers = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@/core/rpc', async (original) => ({
  ...(await original<typeof import('@/core/rpc')>()),
  rpc: (cmd: never, args: unknown) => rpcMock(handlers.current as RpcHandlers)(cmd, args),
}));

const NOW = Date.UTC(2026, 11, 17, 21, 0);
const still: Camera = {
  id: 's1', name: 'Test', lat: 1, lon: 2, operator: 'X', kind: 'still', embed: 'image', url: 'https://example.org/a.jpg',
  pageUrl: 'https://example.org', refreshSec: 600, license: 'CC BY', analysisAllowed: true, sourceId: 'tfl-jamcams',
};
const net = (fn: (r: NetRequest) => unknown) => { handlers.current = { 'net.fetch': fn }; };
const groups = (p: Partial<Record<CatalogGroup, Camera[]>>) => ({ ...Object.fromEntries(CATALOG_GROUPS.map((g) => [g, []])), ...p }) as Record<CatalogGroup, Camera[]>;
const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const http = (status: number) => new CoreError({ code: 'http_status', message: `HTTP ${status}`, detail: { status, body: '', headers: {} } });

beforeEach(() => {
  resetCore(['youtube', 'tfl-jamcams', 'digitraffic-cams', 'caltrans-cctv', 'windy', 'cita-cams', 'dgt-cams'].map((id) => sourceDef(id)));
  handlers.current = {};
  useSettings.setState((s) => ({ values: { ...s.values, 'cv.analysisGrants': DEFAULTS['cv.analysisGrants'] } }));
  useCatalog.setState({ groups: groups({ base: baseCameras(), london: [still] }), checks: {}, errors: {}, loading: {}, loadedAt: {}, hidden: {}, alternatives: {} });
});

describe('Grundliste', () => {
  const all = list as Camera[];
  it('enthält 381 Kameras mit eindeutigen Kennungen: 325 von Hand geprüft, dazu je Anbieterliste eine Grundauswahl', () => {
    expect(all).toHaveLength(381);
    expect(new Set(all.map((c) => c.id)).size).toBe(381);
    // Grundliste: 325 aus cameras.json und 107 Einträge von SkylineWebcams
    expect(baseCameras()).toHaveLength(432);
    expect(new Set(baseCameras().map((c) => c.id)).size).toBe(432);
    expect(baseCameras().every((c) => BASE_SOURCES.includes(c.sourceId))).toBe(true);
    expect(baseCameras().filter((c) => c.embed === 'youtube')).toHaveLength(170);
    expect(fallbackOf('foto-webcam').map((c) => c.id)).toContain('fw-flensburg');
  });
  it('gibt ohne eigene Erlaubnis nur offene Lizenzen zur Objekterkennung frei, nie YouTube, foto-webcam oder Windy', () => {
    useSettings.setState((s) => ({ values: { ...s.values, 'cv.analysisGrants': [] } }));
    expect(new Set(all.filter((c) => c.analysisAllowed).map((c) => c.sourceId))).toEqual(new Set([
      'digitraffic-cams', 'tfl-jamcams', 'bretten-webcams', 'mpifr-webcam', 'dwd-webcams', 'vegvesen-cams', 'vegagerdin-cams', 'cita-cams', 'dgt-cams', 'drivebc-cams', 'toronto-cams', 'idot-cams', 'usgs-hivis',
    ]));
    expect(all.filter((c) => c.embed === 'youtube' || c.sourceId === 'foto-webcam').some(mayAnalyse)).toBe(false);
    expect(skylineCameras().some(mayAnalyse)).toBe(false);
  });
  it('CAM3: Kameras im D-A-CH-Raum, Deutschland zuerst, jede mit Ort und Quelle', () => {
    const cam3 = all.slice(124, 231);
    expect(cam3).toHaveLength(107);
    const by = (cc: string) => cam3.filter((c) => c.country === cc).length;
    expect([by('DE'), by('AT'), by('CH')]).toEqual([86, 6, 15]);
    expect(cam3.filter((c) => c.sourceId === 'youtube')).toHaveLength(106);
    expect(cam3.every((c) => c.lat > 45.8 && c.lat < 55.1 && c.lon > 5.8 && c.lon < 17.2 && !c.analysisAllowed)).toBe(true);
    // Ton nur mit Beleg: zwei mit Ton, zwei ohne (ein Livestream ohne Ton, das Hamburger Standbild)
    expect(cam3.filter((c) => c.hasAudio === true).map((c) => c.id).sort()).toEqual(['yt-ThGtckZhldE', 'yt-giXtBYYbnU8']);
    expect(cam3.filter((c) => c.hasAudio === false).map((c) => c.id).sort()).toEqual(['hhwebcam-nikolaifleet', 'yt-q5s233GZRXM']);
    expect(all.slice(0, 124).some((c) => 'hasAudio' in c)).toBe(false);
    expect(cam3.find((c) => c.sourceId === 'hamburg-webcam')).toMatchObject({
      kind: 'still', embed: 'image', url: 'https://www.hamburg-webcam.com/webcam/images/image_1.jpg', display: { creditUrl: 'https://www.hamburg-webcam.com/' },
    });
  });
  it('CAM4: Radioteleskop Effelsberg, Standbild alle 10 s unter CC BY-SA 4.0 mit Quellenangabe', () => {
    const cam4 = all.slice(231);
    const count = (id: string) => cam4.filter((c) => c.sourceId === id).length;
    expect(cam4).toHaveLength(150);
    expect([count('mpifr-webcam'), count('blickfix'), count('dwd-webcams'), count('livespotting'), count('ipcamlive')]).toEqual([1, 13, 9, 126, 1]);
    expect(cam4.every((c) => c.country === 'DE' && c.lat > 47.2 && c.lat < 55.1 && c.lon > 5.8 && c.lon < 15.1)).toBe(true);
    expect(cam4[0]).toMatchObject({
      sourceId: 'mpifr-webcam', kind: 'still', embed: 'image', refreshSec: 10, width: 1280, height: 720, analysisAllowed: true, hasAudio: false,
      url: 'https://effwebcam.mpifr-bonn.mpg.de/EffObs/Main_files/effbgview2.jpg', lat: 50.5232857, lon: 6.880723, direction: 45,
      display: { credit: expect.stringContaining('CC BY-SA 4.0'), creditUrl: 'https://www.mpifr-bonn.mpg.de/effelsberg/webcam' },
    });
    expect(BASE_SOURCES).toContain('mpifr-webcam');
    // offene Lizenz: Objekterkennung auch ohne eigene Erlaubnis des Nutzers
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': [] } }));
    expect(mayAnalyse(cam4[0])).toBe(true);
  });
  it('CAM4: BlickFix, sieben Full-HD-Livestreams und sechs Wetterbild-Kameras im offiziellen Player, ohne Ton und ohne offene Lizenz', () => {
    const bf = all.filter((c) => c.sourceId === 'blickfix');
    expect(bf).toHaveLength(13);
    expect(BASE_SOURCES).toContain('blickfix');
    const live = bf.filter((c) => c.kind === 'live');
    expect(live).toHaveLength(7);
    expect(live.every((c) => c.refreshSec === 0 && c.width === 1920 && c.height === 1080)).toBe(true);
    // Wetterbilder alle 10 Minuten, ehrlich als Standbild
    expect(bf.filter((c) => c.kind === 'still').every((c) => c.refreshSec === 600 && c.embed === 'iframe')).toBe(true);
    for (const c of bf) {
      expect(c, c.id).toMatchObject({
        embed: 'iframe', url: `https://tech.blickfix.eu/player/v1/index.php?c=${c.id.slice(3)}`,
        hasAudio: false, analysisAllowed: false, country: 'DE', providerUrl: c.pageUrl, display: { credit: 'Webcam: BlickFix', creditUrl: c.pageUrl },
      });
      expect(c.pageUrl).toMatch(/^https:\/\/www\.blickfix\.eu\/live-streams\/[a-z0-9-]+\/$/);
      expect(c.lat > 47.5 && c.lat < 48 && c.lon > 11.4 && c.lon < 13.1, c.id).toBe(true);
    }
    // ohne Erlaubnis des Nutzers keine Objekterkennung
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': [] } }));
    expect(bf.some(mayAnalyse)).toBe(false);
  });
  it('CAM4: DWD-Webcams, neun Standorte unter CC BY 4.0, 1920 px alle 10 Minuten, Objekterkennung ohne eigene Erlaubnis', () => {
    const dwd = all.filter((c) => c.sourceId === 'dwd-webcams');
    expect(dwd.map((c) => c.city)).toEqual(['Hamburg', 'Hamburg', 'Rostock', 'Offenbach am Main', 'Offenbach am Main', 'Hohenpeißenberg', 'Tauche', 'Schmücke', 'Gersfeld (Rhön)']);
    for (const c of dwd) {
      expect(c, c.id).toMatchObject({ kind: 'still', embed: 'image', refreshSec: 600, width: 1920, height: 1080, analysisAllowed: true, hasAudio: false, license: 'CC BY 4.0 (Deutscher Wetterdienst)' });
      expect(c.url).toMatch(/^https:\/\/opendata\.dwd\.de\/weather\/webcam\/([\w-]+)\/\1_latest_1920\.jpg$/);
      expect(c.display?.credit).toContain('Deutscher Wetterdienst');
    }
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': [] } }));
    expect(dwd.every(mayAnalyse)).toBe(true);
  });
  it('CAM4: livespotting und IPCamLive mit Erlaubnis des Anbieters; Erkennung nur über die Freigabeliste', () => {
    const ls = all.filter((c) => c.sourceId === 'livespotting');
    const ipc = all.filter((c) => c.sourceId === 'ipcamlive');
    const PERMIT = 'Einbinden und Objekterkennung für privates, nicht-kommerzielles Projekt mit Erlaubnis des Anbieters (19.12.2026)';
    expect([ls.length, ipc.length]).toEqual([126, 1]);
    expect(ls.every((c) => c.kind === 'live' && c.embed === 'hls' && /^https:\/\/cdn\.livespotting\.com\/vpu\/\w+\/\w+\.m3u8$/.test(c.url!)
      && (!c.stillUrl || /^https:\/\/cdn\.livespotting\.com\/vpu\//.test(c.stillUrl)) && c.pageUrl.startsWith('https://livespotting.tv/deutschland/')
      && (c.height ?? 0) >= 720 && c.license === PERMIT && !c.analysisAllowed)).toBe(true);
    // Ton nur mit Beleg: 125 Ströme ohne Audiospur, einer mit Audiospur bleibt ungeprüft
    expect(ls.filter((c) => c.hasAudio === false)).toHaveLength(125);
    expect(ls.some((c) => c.hasAudio === true)).toBe(false);
    expect(ipc[0]).toMatchObject({ kind: 'live', embed: 'iframe', url: 'https://g0.ipcamlive.com/player/player.php?alias=640f181265006', hasAudio: false, license: PERMIT, analysisAllowed: false });
    // Prioritätsstädte mit neuen Livestreams
    const cities = new Set(ls.map((c) => c.city));
    for (const city of ['Hamburg', 'Kiel', 'Rostock', 'Berlin', 'Düsseldorf', 'Stuttgart']) expect(cities.has(city), city).toBe(true);
    // Freigabe der Erkennung über `cv.analysisGrants` (Entscheidung des Nutzers), nicht über die Lizenz
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': DEFAULTS['cv.analysisGrants'] } }));
    expect(mayAnalyse(ls[0])).toBe(true);
    expect(analysisPermission(ipc[0], { windowCapture: true })).toEqual({ allowed: true, basis: 'grant', frame: 'window' });
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': [] } }));
    expect(ls.some(mayAnalyse) || analysisPermission(ipc[0], { windowCapture: true }).allowed).toBe(false);
  });
  it('lädt Bilder nur über https und zeigt nur extern, was keine Einbettungsbedingungen hat', () => {
    expect(all.every((c) => [c.url, c.stillUrl, c.pageUrl].every((u) => u == null || u.startsWith('https://')))).toBe(true);
    expect(all.filter((c) => c.sourceId === 'webcam-links').every((c) => c.kind === 'external' && c.embed === 'none' && !c.url)).toBe(true);
  });
});

describe('Status', () => {
  it('trennt aktuelles, verzögertes und ungeprüftes Standbild', () => {
    expect(statusOf(still, undefined, NOW)).toBe('unknown');
    expect(statusOf({ ...still, imageAt: NOW - 10 * 60_000 }, undefined, NOW)).toBe('still');
    expect(statusOf({ ...still, imageAt: NOW - 3 * 3_600_000 }, undefined, NOW)).toBe('delayed');
    expect(statusOf(still, { state: 'ok', at: NOW }, NOW)).toBe('unknown');
    expect(statusOf(still, { state: 'ok', at: NOW, imageAt: NOW - 86_400_000 }, NOW)).toBe('delayed');
  });
  it('macht aus einer gescheiterten Prüfung kein offline', () => {
    const live = baseCameras().find((c) => c.kind === 'live')!;
    expect(statusOf(live)).toBe('unknown');
    expect(statusOf(live, { state: 'unknown', at: NOW })).toBe('unknown');
    expect(statusOf(live, { state: 'offline', at: NOW })).toBe('offline');
    expect(statusOf(live, { state: 'ok', at: NOW })).toBe('live');
    expect(statusOf(baseCameras().find((c) => c.kind === 'external')!, { state: 'ok', at: NOW })).toBe('external');
  });
  it('nennt nur sichere Zeitzonen', () => {
    expect(timeZoneOf({ country: 'US', lat: 40.7, lon: -74 })).toBe('America/New_York');
    expect(timeZoneOf({ country: 'US', lat: 39, lon: -105 })).toBeUndefined();
    expect(timeZoneOf({ country: 'DE', lat: 54, lon: 9 })).toBe('Europe/Berlin');
  });
});

describe('Anbieter', () => {
  it('SkylineWebcams: 45 eigene Kameras als offizielles Einbett-Bild mit Link, 62 Verweise „Aus dem Web“', () => {
    const sky = skylineCameras();
    const own = sky.filter((c) => c.kind !== 'external');
    const web = sky.filter((c) => c.kind === 'external');
    expect([own.length, web.length]).toEqual([45, 62]);
    const by = (cc: string) => own.filter((c) => c.country === cc).length;
    expect([by('DE'), by('AT'), by('CH')]).toEqual([20, 14, 11]);
    expect(own.every((c) => c.kind === 'still' && c.embed === 'image' && c.url === `https://embed.skylinewebcams.com/img/${c.id.slice(4)}.jpg`
      && c.license === SKYLINE_LICENSE && !c.analysisAllowed && c.display?.noCrop && c.display.clickTo === c.pageUrl
      && c.display.credit === SKYLINE_LIVE_LINK && c.pageUrl.startsWith('https://www.skylinewebcams.com/de/webcam/'))).toBe(true);
    expect(own.find((c) => c.id === 'sky-1040')).toMatchObject({ name: 'Baden-Baden, Goetheplatz vom Theater', lat: 48.75968, lon: 8.23786, refreshSec: 120, width: 450, height: 264 });
    // „Aus dem Web“: nur Verweis, verbunden über die YouTube-Adresse; abgespielt wird das Original
    expect(web.every((c) => c.embed === 'none' && !c.url && !c.youtubeId && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(c.providerUrl!) && !!c.alternativeNote)).toBe(true);
    // Erkennung über die Erlaubnis des Nutzers (cv.analysisGrants), nicht über die Lizenz
    expect(analysisPermission(own[0], { windowCapture: false })).toEqual({ allowed: true, basis: 'grant', frame: 'element' });
    useSettings.setState((st) => ({ values: { ...st.values, 'cv.analysisGrants': [] } }));
    expect(analysisPermission(own[0], { windowCapture: false }).allowed).toBe(false);
  });
  it('SkylineWebcams: ein offizieller Live-Einbett-Code macht aus dem Bild einen Player, fremde Adressen zählen nicht', () => {
    const e = { id: 7, country: 'DE', title: 'Test', description: '', path: '/de/webcam/deutschland/test.html', lat: 50, lon: 8 };
    expect(parseSkyline([{ ...e, liveEmbed: 'https://www.skylinewebcams.com/embed/7' }])[0]).toMatchObject({
      kind: 'live', embed: 'iframe', url: 'https://www.skylinewebcams.com/embed/7', stillUrl: 'https://embed.skylinewebcams.com/img/7.jpg',
    });
    expect(parseSkyline([{ ...e, liveEmbed: 'https://hd-auth.example.org/live.m3u8' }])[0]).toMatchObject({ kind: 'still', embed: 'image' });
    expect(parseSkyline([{ ...e, path: 'https://evil.example/x' }, { ...e, id: -1 }, { ...e, youtubeId: 'kurz' }])).toEqual([]);
  });
  it('liest Digitraffic mit Aufnahmezeit und Blickrichtungen', () => {
    const stations = { features: [
      { id: 'C01503', geometry: { coordinates: [23.99, 60.05, 0] }, properties: { name: 'kt51_Inkoo', collectionStatus: 'GATHERING', presets: [{ id: 'C0150301', inCollection: true }, { id: 'C0150302', inCollection: false }, { id: 'C0150309', inCollection: true }] } },
      { id: 'C2', geometry: null, properties: { name: 'x', presets: [] } },
    ] };
    const [cam, ...rest] = parseDigitraffic(stations, { stations: [{ id: 'C01503', presets: [{ id: 'C0150301', measuredTime: '2026-12-17T20:55:00Z' }] }] }, NOW);
    expect(rest).toHaveLength(0);
    expect(cam).toMatchObject({ id: 'dt-C01503', name: 'Inkoo (kt51)', city: 'Inkoo', imageAt: Date.UTC(2026, 11, 17, 20, 55), providerOffline: false });
    expect(cam.presets).toHaveLength(2);
    expect(() => parseDigitraffic({}, {}, NOW)).toThrow();
  });
  it('Digitraffic mit echten Proben: Stationsliste (17.12.) plus /stations/data (live 18.12.2026); die Stationsliste allein ist kein /data', () => {
    const read = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
    const stations = read('digitraffic_weathercam_stations.json');
    const cams = parseDigitraffic(stations, read('digitraffic_weathercam_stations_data.json'), NOW);
    expect(cams.map((c) => c.id)).toEqual(['dt-C01503', 'dt-C01504']);
    expect(cams[0]).toMatchObject({ lat: 60.05374, lon: 23.99616, url: 'https://weathercam.digitraffic.fi/C0150301.jpg', imageAt: Date.UTC(2026, 11, 18, 21, 7, 16) });
    // So entstand die Meldung „Stationsliste fehlt" im Probenlauf: dieselbe Datei auch für /stations/data
    expect(() => parseDigitraffic(stations, stations, NOW)).toThrow('Stationsliste fehlt');
  });
  it('liest TfL und übernimmt „nicht verfügbar"', () => {
    const place = (id: string, available: string) => ({ id, commonName: 'A1', lat: 51.5, lon: -0.1, additionalProperties: [
      { key: 'available', value: available }, { key: 'imageUrl', value: 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/1.jpg' }, { key: 'view', value: 'West' }] });
    const cams = parseTfl([place('JamCams_00001.1', 'true'), place('JamCams_00001.2', 'false')], NOW);
    expect(cams.map((c) => c.id)).toEqual(['tfl-00001.1', 'tfl-00001.2']);
    expect(statusOf(cams[0])).toBe('unknown');
    expect(statusOf(cams[1])).toBe('offline');
    expect(() => parseTfl([{ id: 'x' }], NOW)).toThrow();
  });
  it('trennt bei Windy Livevideo, Standbild und Zeitraffer', () => {
    const cam = (webcamId: number, p: object) => ({ webcamId, title: 't', status: 'active', location: { latitude: 1, longitude: 2 }, ...p });
    const cams = parseWindy({ webcams: [
      cam(1, { player: { live: 'https://webcams.windy.com/1/live' } }), cam(2, { images: { current: { preview: 'https://images-webcams.windy.com/2.jpg' } } }),
      cam(3, { player: { day: 'https://webcams.windy.com/3/day' } }), cam(4, {}),
    ] }, NOW);
    expect(cams.map((c) => c.kind)).toEqual(['live', 'still', 'timelapse']);
    expect(cams.every((c) => !c.analysisAllowed)).toBe(true);
  });
});

describe('Prüfung', () => {
  it('erkennt tote, gesperrte und nicht prüfbare YouTube-Videos', async () => {
    net(() => { throw http(404); });
    expect((await checkYoutube('aaaaaaaaaaa')).state).toBe('offline');
    net(() => { throw http(401); });
    expect((await checkYoutube('bbbbbbbbbbb')).state).toBe('external');
    net(() => { throw new CoreError({ code: 'network', message: 'kein Netz' }); });
    expect((await checkYoutube('ccccccccccc')).state).toBe('unknown');
    net(() => netResponse({ title: 'Hafen' }));
    expect((await checkYoutube('ddddddddddd')).state).toBe('ok');
    expect((await checkYoutube('kaputt')).state).toBe('offline');
  });
  it('klärt YouTube-Fehler 150 per oEmbed: gelöscht ist offline, gesperrt nur extern, und fragt danach nicht erneut', async () => {
    const yt = baseCameras().find((c) => c.youtubeId)!;
    let calls = 0;
    net(() => { calls++; throw http(404); });
    reportPlayback(yt.id, 'embed-denied');
    expect(useCatalog.getState().checks[yt.id].state).toBe('external');
    await refineEmbedDenied(yt.id);
    expect(useCatalog.getState().checks[yt.id]).toMatchObject({ state: 'offline', reason: { de: expect.stringContaining('gelöscht') } });
    const n = calls;
    reportPlayback(yt.id, 'embed-denied'); // der Player meldet weiter 150: das geklärte Ergebnis bleibt
    expect(useCatalog.getState().checks[yt.id].state).toBe('offline');
    expect(calls).toBe(n);
    net(() => { throw http(401); });
    await refineEmbedDenied(yt.id);
    expect(useCatalog.getState().checks[yt.id].state).toBe('external');
    net(() => netResponse({ title: 'Hafen' }));
    await refineEmbedDenied(yt.id);
    expect(useCatalog.getState().checks[yt.id]).toMatchObject({ state: 'external', reason: { de: expect.stringContaining('obwohl YouTube das Einbetten erlaubt') } });
  });
  it('SkylineWebcams: Last-Modified entsteht beim Abruf und gilt nicht als Aufnahmezeit', async () => {
    const sky = baseCameras().find((c) => c.sourceId === SKYLINE_SOURCE && c.embed === 'image')!;
    resetCore([sourceDef(SKYLINE_SOURCE)]);
    net(() => netResponse(btoa('\xff\xd8\xff'), { headers: { 'last-modified': 'Sat, 19 Dec 2026 16:05:00 GMT' } }));
    const check = await checkCamera(sky.id);
    expect(check).toMatchObject({ state: 'ok', imageAt: undefined });
    expect(statusOf(sky, check)).toBe('unknown');
  });
  it('BlickFix: prüft nur die Player-Seite; Seite mit Video = erreichbar, 404 = offline, sonst ungeprüft', async () => {
    const bf = baseCameras().find((c) => c.id === 'bf-2')!;
    resetCore([sourceDef('blickfix')]);
    const urls: string[] = [];
    net((r) => { urls.push(r.url); return netResponse('<html><body><video\n id="my-video" class="video-js"></video></body></html>'); });
    expect(await checkCamera(bf.id, { fresh: true })).toMatchObject({ state: 'ok' });
    expect(urls).toEqual(['https://tech.blickfix.eu/player/v1/index.php?c=2']);
    expect(statusOf(bf, useCatalog.getState().checks[bf.id])).toBe('live');
    net(() => { throw http(404); });
    expect((await checkCamera(bf.id, { fresh: true })).state).toBe('offline');
    net(() => netResponse('<html><body>Wartung</body></html>'));
    expect((await checkCamera(bf.id, { fresh: true })).state).toBe('unknown');
  });
  it('IPCamLive: Player-Seite mit „available = 1“ erreichbar, nicht gebuchtes Einbetten = nur extern, „available = 0“ = offline', async () => {
    const ipc = baseCameras().find((c) => c.sourceId === 'ipcamlive')!;
    resetCore([sourceDef('ipcamlive')]);
    net(() => netResponse("<script>var alias = '640f181265006';\n var available = 1;</script>"));
    expect((await checkCamera(ipc.id, { fresh: true })).state).toBe('ok');
    net(() => netResponse('<script>ipcamlivehelper.addErrorText("textdiv", "This camera cannot be embedded. Switch to Standard or Professional package.", 0);</script>'));
    expect((await checkCamera(ipc.id, { fresh: true })).state).toBe('external');
    net(() => netResponse('<script>var available = 0;</script>'));
    expect((await checkCamera(ipc.id, { fresh: true })).state).toBe('offline');
  });
  it('livespotting: prüft die HLS-Liste über den Kern', async () => {
    const ls = baseCameras().find((c) => c.sourceId === 'livespotting')!;
    resetCore([sourceDef('livespotting')]);
    const urls: string[] = [];
    net((r) => { urls.push(r.url); return netResponse('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2048000,RESOLUTION=1280x720\nx_720.m3u8'); });
    expect((await checkCamera(ls.id, { fresh: true })).state).toBe('ok');
    expect(urls).toEqual([ls.url]);
  });
  it('liest das Bildalter aus Last-Modified', async () => {
    net(() => netResponse(btoa('\xff\xd8\xff'), { headers: { 'last-modified': 'Thu, 17 Dec 2020 20:00:00 GMT' } }));
    expect((await checkCamera('s1')).imageAt).toBe(Date.UTC(2020, 11, 17, 20));
    expect(statusOf(cameraById('s1')!, useCatalog.getState().checks.s1)).toBe('delayed');
  });
  it('prüft beim Start alle YouTube-Kameras und lässt andere in Ruhe', async () => {
    const dead = baseCameras().find((c) => c.youtubeId)!;
    const urls: string[] = [];
    net((r) => { urls.push(r.url); if (r.url.includes(dead.youtubeId!)) throw http(404); return netResponse({ title: 'ok' }); });
    await checkYoutubeCameras();
    expect(urls).toHaveLength(170);
    const { checks } = useCatalog.getState();
    expect(statusOf(dead, checks[dead.id])).toBe('offline');
    expect(Object.values(checks).filter((c) => c.state === 'ok')).toHaveLength(169);
  });
  it('holt bei Windy Bild und Player erst beim Öffnen und setzt sie in den Katalog', async () => {
    // Katalogeintrag wie bei include=location,urls,categories: ohne Bild und Player
    const { images: _i, player: _p, ...raw } = JSON.parse(sample('cam2_windy_de_dedupe_cases.json')).webcams[0];
    expect(parseWindy({ webcams: [raw] }, NOW)).toEqual([]);
    const [entry] = parseWindy({ webcams: [raw] }, NOW, { catalog: true });
    expect(entry).toMatchObject({ id: 'windy-1575671540', embed: 'image', url: undefined, urlExpiresAt: undefined });
    useCatalog.setState({ groups: groups({ windy: [entry] }) });
    const full = JSON.parse(sample('cam2_windy_webcams_hamburg.json')).webcams[0];
    const urls: string[] = [];
    net((r) => { urls.push(r.url); return netResponse({ ...full, webcamId: 1575671540 }); });
    const check = await checkCamera(entry.id);
    expect(urls).toEqual(['https://api.windy.com/webcams/api/v3/webcams/1575671540?include=images,location,player,urls,categories&lang=de']);
    expect(check.state).toBe('ok');
    const now = cameraById(entry.id)!;
    expect(now.url?.startsWith('https://imgproxy.windy.com/')).toBe(true);
    expect(now.urlExpiresAt).toBeGreaterThan(Date.now());
    // eine zweite Prüfung innerhalb der Gültigkeit ruft nichts ab
    await checkCamera(entry.id);
    expect(urls).toHaveLength(1);
  });
});

describe('Laden nach Kartenausschnitt und Dubletten', () => {
  it('lädt nur Listen, deren Abdeckung den Ausschnitt berührt, und hält sie im Speicher', async () => {
    const urls: string[] = [];
    net((r) => { urls.push(r.url); return netResponse(sample('cam2_cita_cameras.kml')); });
    const lux: [number, number, number, number] = [5.8, 49.5, 6.5, 50.1];
    const cams = await loadProvidersIn(lux);
    expect(urls).toEqual(['https://www.cita.lu/kml/cameras.kml']);
    expect(cams.map((c) => c.id)).toEqual(['lu-3', expect.any(String), expect.any(String)]);
    await loadProvidersIn(lux);
    expect(urls).toHaveLength(1);
  });
  it('die Ebene „offene Daten“ kürzt nicht still: alle Kameras im Ausschnitt gehen an die Karte (FIX4)', async () => {
    // Die Obergrenze je Ebene setzt die Karten-Engine (`performance.maxMarkers`, Ausschnitt zuerst) und kennzeichnet sie
    resetCore(['caltrans-cctv', 'foto-webcam'].map((id) => sourceDef(id)));
    const many: Camera[] = Array.from({ length: 9_000 }, (_, i) => ({
      ...still, id: `ca-${i}`, sourceId: 'caltrans-cctv', lat: 33 + (i % 90) / 10, lon: -123 + Math.floor(i / 90) / 12,
    }));
    useCatalog.setState({ groups: groups({ base: baseCameras(), california: many }), loadedAt: { california: Date.now() } });
    const layer = (await import('@/layers/webcams.layers')).default.find((l) => l.id === 'webcams-open')!;
    const items = await layer.load!({ bbox: [-124.5, 32.5, -114, 42], zoom: 6, signal: new AbortController().signal } as never);
    expect(items.filter((i) => i.sourceId === 'caltrans-cctv')).toHaveLength(9_000);
  });
  describe('Norwegen-Befund (CAM4): geladene Listen bleiben sichtbar, eine langsame oder fehlschlagende verdrängt nichts', () => {
    const europe: [number, number, number, number] = [-10, 35, 32, 72];
    const norway: Camera[] = [
      { ...still, id: 'no-1', sourceId: 'vegvesen-cams', lat: 60.39, lon: 5.32 },
      { ...still, id: 'no-2', sourceId: 'vegvesen-cams', lat: 63.43, lon: 10.4 },
    ];
    /** Abruf, der erst auf Zuruf antwortet */
    const hanging = () => { let release!: () => void; const p = new Promise<never>((_, reject) => { release = () => reject(new CoreError({ code: 'network', message: 'kein Netz' })); }); return { p, release }; };
    const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<'zu langsam'>((r) => setTimeout(() => r('zu langsam'), ms))]);
    beforeEach(() => resetCore(['vegvesen-cams', 'dgt-cams'].map((id) => sourceDef(id))));

    it('eine noch nie geladene, langsame Liste (Spanien) hält das geladene Norwegen nicht auf', async () => {
      useCatalog.setState({ groups: groups({ base: baseCameras(), norway }), loadedAt: { norway: Date.now() } });
      const slow = hanging();
      net(() => slow.p);
      const cams = await within(loadProvidersIn(europe, { groups: ['norway', 'spain'], loadLarge: true, waitMs: 30 }), 2000);
      slow.release();
      expect(cams).not.toBe('zu langsam');
      expect((cams as Camera[]).filter((c) => c.sourceId === 'vegvesen-cams').map((c) => c.id)).toEqual(['no-1', 'no-2']);
    });
    it('eine abgelaufene Liste zeigt sofort ihren letzten Stand und wird im Hintergrund erneuert', async () => {
      useCatalog.setState({ groups: groups({ base: baseCameras(), norway }), loadedAt: { norway: Date.now() - 7 * 3_600_000 } });
      const slow = hanging();
      const urls: string[] = [];
      net((r) => { urls.push(r.url); return slow.p; });
      const cams = await within(loadProvidersIn(europe, { groups: ['norway'], loadLarge: true, waitMs: 30 }), 2000);
      await vi.waitFor(() => expect(urls).toHaveLength(1)); // die Erneuerung läuft im Hintergrund
      slow.release();
      expect(cams).not.toBe('zu langsam');
      expect((cams as Camera[]).map((c) => c.id)).toEqual(['no-1', 'no-2']);
    });
    it('eine fehlschlagende Liste wird nicht bei jeder Bewegung neu abgefragt und lässt Norwegen stehen', async () => {
      useCatalog.setState({ groups: groups({ base: baseCameras(), norway }), loadedAt: { norway: Date.now() } });
      const urls: string[] = [];
      net((r) => { urls.push(r.url); throw new CoreError({ code: 'network', message: 'kein Netz' }); });
      const first = await loadProvidersIn(europe, { groups: ['norway', 'spain'], loadLarge: true, waitMs: 500 });
      const second = await loadProvidersIn([0, 40, 30, 70], { groups: ['norway', 'spain'], loadLarge: true, waitMs: 500 });
      expect(urls.filter((u) => u.includes('dgt.es'))).toHaveLength(1);
      for (const cams of [first, second]) expect(cams.filter((c) => c.sourceId === 'vegvesen-cams')).toHaveLength(2);
      expect(useCatalog.getState().errors.spain?.kind).toBe('offline');
    });
    it('ein Ausschnittswechsel schneidet nur lokal aus geladenen Listen, ohne Abruf', async () => {
      useCatalog.setState({ groups: groups({ base: baseCameras(), norway }), loadedAt: { norway: Date.now() } });
      const urls: string[] = [];
      net((r) => { urls.push(r.url); throw new CoreError({ code: 'network', message: 'kein Netz' }); });
      expect((await loadProvidersIn([4, 59, 8, 62], { groups: ['norway'], loadLarge: true })).map((c) => c.id)).toEqual(['no-1']);
      expect((await loadProvidersIn([9, 62, 12, 65], { groups: ['norway'], loadLarge: true })).map((c) => c.id)).toEqual(['no-2']);
      expect(urls).toEqual([]);
    });
  });
  it('lädt weit herausgezoomt keine großen Listen neu', async () => {
    const urls: string[] = [];
    net((r) => { urls.push(r.url); throw new CoreError({ code: 'network', message: 'kein Netz' }); });
    const spain = await loadProvidersIn([-9, 36, 3, 43.5], { groups: ['spain'], loadLarge: false });
    expect(urls).toEqual([]);
    expect(spain.every((c) => c.sourceId === 'dgt-cams')).toBe(true); // Grundauswahl
  });
  it('blendet nach dem Laden eine Windy-Dublette aus und hängt sie an die gezeigte Kamera', async () => {
    net(() => netResponse(JSON.parse(sample('cam2_windy_webcams_hamburg.json'))));
    await loadGroup('windy', { bbox: [9.7, 53.4, 10.3, 53.7], zoom: 11 });
    const { hidden, alternatives, groups: g, checks } = useCatalog.getState();
    expect(hidden['windy-1575671430']).toBe('yt-GF1DYvxDq44');
    const shown = filterCameras(Object.values(g).flat(), checks, { bbox: [9.7, 53.4, 10.3, 53.7] }, NOW, { hidden, alternatives });
    expect(shown.some((c) => c.id === 'windy-1575671430')).toBe(false);
    expect(shown.find((c) => c.id === 'yt-GF1DYvxDq44')!.alternatives![0].id).toBe('windy-1575671430');
    // über die Kennung bleibt die verworfene Variante erreichbar
    expect(cameraById('windy-1575671430')?.sourceId).toBe('windy');
  });
});

describe('Windy-Länderkataloge (FIX3: auch weit herausgezoomt)', () => {
  const CENTER: Record<string, [number, number]> = {
    DE: [51, 10], AT: [47.5, 14], CH: [46.8, 8.2], NL: [52.2, 5.3], BE: [50.6, 4.6], LU: [49.7, 6.1], DK: [56, 10], PL: [52, 19], CZ: [49.8, 15.5], FR: [46.5, 2.5],
  };
  const EUROPE: [number, number, number, number] = [-6, 41, 25, 58];
  const INNER_DE: [number, number, number, number] = [9, 52, 11, 53.5]; // berührt kein Nachbarland
  let seen: string[] = [];
  let inflight = new Map<string, number>();
  let mostCountries = 0;
  /** Katalog: je Abfrage eine Kamera des Landes; Liste nach Beliebtheit (bbox) leer. `hold` hält die Antworten eines Landes an. */
  const windy = (o: { hold?: Promise<void>; holdCountry?: string; failCountry?: string } = {}) => net(async (r) => {
    const q = new URL(r.url).searchParams;
    const cc = q.get('countries') ?? q.get('regions')?.slice(0, 2) ?? 'bbox';
    seen.push(cc);
    if (cc !== 'bbox') { inflight.set(cc, (inflight.get(cc) ?? 0) + 1); mostCountries = Math.max(mostCountries, inflight.size); }
    try {
      if (cc === o.holdCountry) await o.hold;
      await new Promise((res) => setTimeout(res, 1));
      if (cc === o.failCountry) throw http(503);
      if (cc === 'bbox') return netResponse({ total: 0, webcams: [] });
      const [lat, lon] = CENTER[cc];
      const id = Number(`${Object.keys(CENTER).indexOf(cc) + 1}${(q.get('regions') ?? '.0').split('.')[1]}`);
      return netResponse({ total: 1, webcams: [{ webcamId: id, title: `Kamera ${cc} ${id}`, status: 'active', location: { latitude: lat, longitude: lon, country_code: cc }, urls: { detail: `https://www.windy.com/webcams/${id}` } }] });
    } finally {
      if (cc !== 'bbox') { const n = (inflight.get(cc) ?? 1) - 1; if (n) inflight.set(cc, n); else inflight.delete(cc); }
    }
  });
  const countriesOf = (cams: Camera[]) => [...new Set(cams.map((c) => c.country))].sort();
  beforeEach(() => { resetWindyCatalogs(); seen = []; inflight = new Map(); mostCountries = 0; });
  afterEach(() => vi.useRealTimers());

  it('weit herausgezoomt (Zoom 3): alle berührten Länderkataloge, nicht nur Deutschland', async () => {
    windy();
    const cams = await loadGroup('windy', { bbox: EUROPE, zoom: 3 });
    expect(countriesOf(cams)).toEqual(['AT', 'BE', 'CH', 'CZ', 'DE', 'DK', 'FR', 'LU', 'NL', 'PL']);
    // Deutschland zuerst
    expect(seen.find((c) => c !== 'bbox')).toBe('DE');
  });
  it('lädt die Länder nacheinander, damit Abrufe beim Öffnen einer Kamera nicht hinter hunderten Katalogseiten warten', async () => {
    windy();
    await loadGroup('windy', { bbox: EUROPE, zoom: 6 });
    expect(mostCountries).toBe(1);
  });
  it('wartet höchstens kurz auf neue Kataloge; was danach ankommt, liegt beim nächsten Laden ohne neuen Abruf bereit', async () => {
    vi.useFakeTimers({ now: NOW });
    let release!: () => void;
    windy({ holdCountry: 'DE', hold: new Promise<void>((r) => { release = r; }) });
    const first = loadGroup('windy', { bbox: INNER_DE, zoom: 6 });
    await vi.advanceTimersByTimeAsync(WINDY_CATALOG_WAIT_MS + 10);
    expect(await first).toEqual([]); // Liste nach Beliebtheit war leer, der Katalog noch unterwegs
    release();
    await vi.advanceTimersByTimeAsync(100);
    const before = seen.length;
    const pending = loadGroup('windy', { bbox: INNER_DE, zoom: 6 });
    await vi.advanceTimersByTimeAsync(10); // nur die Antwortzeit der Nachbildung, kein Warten auf Kataloge
    const again = await pending;
    expect(countriesOf(again)).toEqual(['DE']);
    expect(seen.slice(before)).toEqual(['bbox']);
  });
  it('ein gescheiterter Katalog wird nicht bei jedem Laden neu abgerufen, sondern nach einer Pause', async () => {
    vi.useFakeTimers({ now: NOW });
    windy({ failCountry: 'DE' });
    const load = async () => { const p = loadGroup('windy', { bbox: INNER_DE, zoom: 6 }).catch((e) => e); await vi.advanceTimersByTimeAsync(WINDY_CATALOG_WAIT_MS + 100); return p; };
    await load();
    const first = seen.filter((c) => c === 'DE').length;
    expect(first).toBeGreaterThan(0);
    await load();
    expect(seen.filter((c) => c === 'DE').length).toBe(first);
    await vi.advanceTimersByTimeAsync(WINDY_CATALOG_RETRY_MS);
    await load();
    expect(seen.filter((c) => c === 'DE').length).toBeGreaterThan(first);
  });
});

describe('Liste, Karte und Kamerawände', () => {
  it('filtert nach Ausschnitt, Land und Text ohne Umlaute', () => {
    const all = baseCameras();
    expect(filterCameras(all, {}, { text: 'munchen marienplatz' }).map((c) => c.id)).toEqual(['yt-VAS9A0LRGHA']);
    expect(filterCameras(all, {}, { country: 'DE', bbox: [9.8, 53.4, 10.1, 53.7] }).every((c) => c.city === 'Hamburg')).toBe(true);
  });
  it('gibt Status und Farbe an die Karte', () => {
    const item = cameraItem(still, 'webcams', { state: 'offline', at: NOW }, true);
    expect(item).toMatchObject({ id: 'webcam:s1', status: 'offline', color: '#69747e', props: { favorite: true, cameraId: 's1', farScale: 0.45 } });
  });
  it('passt Plätze an und tauscht beim Ziehen', () => {
    expect(fitSlots(['a', 'a', 5, 'b', 'c'], 4)).toEqual(['a', null, null, 'b']);
    expect(placeCamera(['a', 'b', null], 1, 'a')).toEqual(['b', 'a', null]);
    expect(placeCamera(['a', null], 1, 'c')).toEqual(['a', 'c']);
  });
  it('speichert Wände und lehnt ungültige Eingaben ab', async () => {
    let row: any;
    handlers.current = { 'repo.upsert': (a: any) => { row = a.row; return { id: 'w1', ...a.row }; } };
    const wall = await walls.save({ name: ' Küste ', layout: 4, slots: ['a', 'b'] });
    expect(row).toMatchObject({ name: 'Küste', layout: 4, slots_json: ['a', 'b', null, null] });
    expect(wall).toMatchObject({ id: 'w1', slots: ['a', 'b', null, null] });
    await expect(walls.save({ name: ' ', layout: 1, slots: [] })).rejects.toThrow();
    await expect(saveOwnCamera({ name: 'x', lat: 1, lon: 1, kind: 'still', embed: 'image', url: 'javascript:1' })).rejects.toThrow();
  });
});
