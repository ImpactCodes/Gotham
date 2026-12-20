/** Parser der offenen Kameralisten gegen echte, gekürzte Antworten vom 19.12.2026 (docs/research/samples/cam2_*). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compass, hostUrl, parseA22, parseCaltrans, parseCalgary, parseCita, parseDgt, parseDriveBc, parseFotoWebcam, parseIdot, parseSct, parseToronto,
  parseUsgs, parseVegagerdin, parseVegvesen, parseWsdot, slug, titleCase, usgsImageName,
} from './open-parsers';

const NOW = Date.UTC(2026, 11, 19, 1);
const text = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const json = (f: string) => JSON.parse(text(f));
const httpsOnly = (urls: (string | undefined)[]) => urls.every((u) => u == null || u.startsWith('https://'));

describe('Hilfen', () => {
  it('übernimmt nur https-Adressen auf dem Host des Betreibers', () => {
    expect(hostUrl('https://etraffic.dgt.es/camarasEtraffic/1.jpg', 'etraffic.dgt.es', '/camarasEtraffic/')).toBe('https://etraffic.dgt.es/camarasEtraffic/1.jpg');
    for (const bad of ['http://etraffic.dgt.es/camarasEtraffic/1.jpg', 'https://evil.example/camarasEtraffic/1.jpg', 'https://etraffic.dgt.es.evil.example/camarasEtraffic/1.jpg',
      'https://u:p@etraffic.dgt.es/camarasEtraffic/1.jpg', 'https://etraffic.dgt.es:8443/camarasEtraffic/1.jpg', 'https://etraffic.dgt.es/other/1.jpg', 'javascript:alert(1)', 42]) {
      expect(hostUrl(bad, 'etraffic.dgt.es', '/camarasEtraffic/'), String(bad)).toBeUndefined();
    }
    expect(hostUrl('http://mct.gencat.cat/mct2bo/RenderService?sctidcam=x.gif', 'mct.gencat.cat', '/mct2bo/', true)).toBe('https://mct.gencat.cat/mct2bo/RenderService?sctidcam=x.gif');
  });
  it('liest Himmelsrichtungen, Namen und USGS-Dateinamen', () => {
    expect([compass('N'), compass('south'), compass('SW'), compass('B'), compass(undefined)]).toEqual([0, 180, 225, undefined, undefined]);
    expect(titleCase('MONTCADA I REIXAC')).toBe('Montcada i Reixac');
    expect(slug('Hellisheiði / Þrengsli')).toBe('hellisheidi-threngsli');
    expect(usgsImageName('IL_Lick', '2026-12-19T00:15:01.000Z')).toBe('IL_Lick___2026-12-19T00-15-01Z.jpg');
    expect(usgsImageName('IL_Lick', 'gestern')).toBeNull();
  });
});

describe('foto-webcam.eu', () => {
  const cams = parseFotoWebcam(json('cam2_fotowebcam_metadata.json'), NOW);
  it('übernimmt nur eigene Kameras, keine Partner und keine versteckten', () => {
    const raw = json('cam2_fotowebcam_metadata.json').cams as { id: string; partner?: boolean; hidden?: boolean }[];
    expect(cams).toHaveLength(raw.filter((c) => !c.partner && !c.hidden).length);
    expect(cams.some((c) => c.id === `fw-${raw.find((r) => r.partner)!.id}`)).toBe(false);
  });
  it('liefert 16:9-Bilder mit Klickziel und Pflichtangabe, ohne Objekterkennung', () => {
    const fl = cams.find((c) => c.id === 'fw-flensburg')!;
    expect(fl).toMatchObject({
      city: 'Flensburg', country: 'DE', kind: 'still', embed: 'image', url: 'https://www.foto-webcam.eu/webcam/flensburg/current/720.jpg',
      pageUrl: 'https://www.foto-webcam.eu/webcam/flensburg/', analysisAllowed: false, width: 720, height: 405,
      display: { noCrop: true, clickTo: 'https://www.foto-webcam.eu/webcam/flensburg/', credit: 'www.foto-webcam.eu' },
    });
    expect(fl.imageAt).toBeGreaterThan(Date.UTC(2026, 11, 18));
    // Stadt aus den Schlagwörtern, auch wenn der Titel sie nicht nennt
    expect(cams.find((c) => c.id === 'fw-lmu-klinikum')!.city).toBe('München');
    expect(cams.find((c) => c.id === 'fw-feldberg-ts')!.city).toBe('Frankfurt');
    expect(cams.filter((c) => c.providerOffline).map((c) => c.id)).toEqual(['fw-muenchen', 'fw-ossiacherberg']);
  });
  it('wirft bei fremder Struktur', () => {
    expect(() => parseFotoWebcam({ webcams: [] }, NOW)).toThrow('Kameraliste fehlt');
  });
});

describe('Behördenlisten', () => {
  it('Statens vegvesen: Bildadresse, Richtung, Kameradefekt als offline', () => {
    const cams = parseVegvesen(json('cam2_vegvesen_cctv.json'), NOW);
    expect(cams).toHaveLength(5);
    expect(cams[0]).toMatchObject({ id: 'no-3000615_1', name: 'E10 Moskenes ferjekai → Moskenes', url: 'https://kamera.atlas.vegvesen.no/api/images/3000615_1', analysisAllowed: true, providerOffline: false });
    // zwei Blickrichtungen derselben Station bleiben zwei Kameras
    expect(cams.filter((c) => c.id.startsWith('no-0929005_'))).toHaveLength(2);
    expect(cams.filter((c) => c.providerOffline)).toHaveLength(1);
  });
  it('Vegagerðin: eine Kamera je Station, Blickrichtungen als Voreinstellungen', () => {
    const cams = parseVegagerdin(json('cam2_vegagerdin.json'), NOW);
    const hellis = cams.find((c) => c.id === 'is-7001-hellisheidi')!;
    expect(hellis.presets!.length).toBeGreaterThanOrEqual(3);
    expect(hellis.presets![0]).toMatchObject({ id: 'hellisheidi_1', url: 'https://www.vegagerdin.is/vgdata/vefmyndavelar/hellisheidi_1.jpg', label: 'Hellisheiði séð til vesturs' });
    expect(hellis).toMatchObject({ analysisAllowed: true, timeZone: 'Atlantic/Reykjavik', license: expect.stringContaining('CC BY 4.0') });
  });
  it('CITA: Bild aus der Kameranummer', () => {
    const cams = parseCita(text('cam2_cita_cameras.kml'), NOW);
    expect(cams).toHaveLength(3);
    expect(cams[0]).toMatchObject({ id: 'lu-3', name: 'A6 - Camera 3', url: 'https://www.cita.lu/info_trafic/cameras/images/cccam_3.jpg' });
    expect(cams[0].lat).toBeCloseTo(49.636941, 6);
    expect(cams[0].lon).toBeCloseTo(5.921276, 6);
    expect(() => parseCita('<html></html>', NOW)).toThrow('kein KML');
  });
  it('Servei Català de Trànsit: http-Bildadresse auf https gehoben, Gemeinde lesbar', () => {
    const cams = parseSct(text('cam2_sct_cameres.xml'), NOW);
    // vier Einträge; einer zeigt auf den Bildserver der Stadt Terrassa (anderer Host, nicht übernommen)
    expect(text('cam2_sct_cameres.xml').split('<gml:featureMember>').length - 1).toBe(4);
    expect(cams).toHaveLength(3);
    expect(cams[0]).toMatchObject({ id: 'sct-nc85', name: 'C-58 km 1.82 – Montcada i Reixac', url: 'https://mct.gencat.cat/mct2bo/RenderService?sctidcam=nc85.gif', analysisAllowed: false });
  });
  it('DGT: DATEX II mit beliebigen Präfixen', () => {
    const cams = parseDgt(text('cam2_dgt_camaras_datex2.xml'), NOW);
    expect(cams).toHaveLength(4);
    expect(cams[0]).toMatchObject({ id: 'es-176130', url: 'https://etraffic.dgt.es/camarasEtraffic/176130.jpg', lat: 42.2624, lon: -3.9403, city: 'Burgos', analysisAllowed: true });
    expect(cams[0].name).toMatch(/^A-62 km 25\.3 → Burgos$/);
    expect(parseDgt(text('cam2_dgt_camaras_datex2.xml').replace(/ns2:/g, 'x:').replace(/fse:/g, 'y:'), NOW)).toHaveLength(4);
  });
  it('A22: nur offen freigegebene Einträge', () => {
    const body = json('cam2_a22_webcaminfo.json');
    expect(parseA22(body, NOW)).toHaveLength(3);
    body.Items[0].LicenseInfo.ClosedData = true;
    expect(parseA22(body, NOW)).toHaveLength(2);
  });
  it('DriveBC: Aufnahmezeit aus dem Parameter t', () => {
    const cams = parseDriveBc(json('cam2_drivebc_webcams.json'), NOW);
    expect(cams[0]).toMatchObject({ id: 'bc-56', url: 'https://www.drivebc.ca/images/56.jpg', direction: 0, analysisAllowed: true, imageAt: 1_797_640_038_000 });
    expect(cams[1].direction).toBe(180);
  });
  it('Calgary, Toronto, WSDOT', () => {
    expect(parseCalgary(json('cam2_calgary_traffic_cameras.json'), NOW)[0]).toMatchObject({ id: 'yyc-0', url: 'https://trafficcam.calgary.ca/loc0.jpg', city: 'Calgary' });
    const tor = parseToronto(json('cam2_toronto_traffic_cameras.json'), NOW);
    expect(tor[0]).toMatchObject({ id: 'yyz-8001', name: 'York St / Bremner Blvd / Raptors Way', lat: 43.6431200069527, analysisAllowed: true });
    const wa = parseWsdot(json('cam2_wsdot_cameras.json'), NOW);
    expect(wa.length).toBe(4);
    expect(httpsOnly(wa.map((c) => c.url))).toBe(true);
  });
  it('Illinois: Bildalter aus AgeInMinutes, nur Bilder von IDOT', () => {
    const cams = parseIdot(json('cam2_idot_cameras.json'), NOW);
    expect(cams[0]).toMatchObject({ id: 'il-IL-IDOTD1-FS12B', imageAt: NOW - 3 * 60_000, license: expect.stringContaining('CC BY-SA 2.0') });
    const foreign = { features: [{ attributes: { SnapShot: 'https://www.lakecountypassage.com/snapshots/x.jpg', CameraLocation: 'x' }, geometry: { x: -87.9, y: 42.3 } }] };
    expect(parseIdot(foreign, NOW)).toEqual([]);
  });
  it('USGS: neuestes Bild aus newestImageDT, versteckte und bildlose Kameras fehlen', () => {
    const cams = parseUsgs(json('cam2_usgs_nims_cameras.json'), NOW);
    expect(cams).toHaveLength(3);
    expect(cams[0].url).toMatch(/^https:\/\/usgs-nims-images\.s3\.amazonaws\.com\/720\/[\w-]+\/[\w-]+___\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.jpg$/);
    expect(cams.every((c) => c.analysisAllowed && c.imageAt)).toBe(true);
  });
  it('Caltrans: Livevideo mit Standbild, Kennung wie in der Grundliste', () => {
    const cams = parseCaltrans(json('caltrans_cctv_d4.json'), NOW);
    expect(cams[0]).toMatchObject({ id: 'ct-W580_JWO_24_IC', kind: 'live', embed: 'hls', url: 'https://wzmedia.dot.ca.gov/D4/W580_JWO_24_IC.stream/playlist.m3u8', direction: 270 });
    expect(cams[0].stillUrl).toMatch(/^https:\/\/cwwp2\.dot\.ca\.gov\/data\/d4\/cctv\/image\//);
  });
});
