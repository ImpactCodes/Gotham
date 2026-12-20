/**
 * Dubletten über Quellen hinweg, mit echten Paaren aus den Abrufen vom 19.12.2026: Windy-Verzeichnis gegen die YouTube-
 * Livestreams der Betreiber und gegen foto-webcam.eu. Dazu Gegenbeispiele: verschiedene Kameras am selben Wahrzeichen.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cameraKeys, findDuplicates, nameTokens, sameOperator } from './dedupe';
import { parseFotoWebcam } from './open-parsers';
import { baseCameras, fallbackOf, parseWindy } from './providers';
import { parseSkyline, SKYLINE_STILL_NOTE } from './skyline';
import type { Camera } from './types';

const NOW = Date.UTC(2026, 11, 19, 1);
const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const windyHh = parseWindy(sample('cam2_windy_webcams_hamburg.json'), NOW);
const windyDe = parseWindy(sample('cam2_windy_de_dedupe_cases.json'), NOW);
const fotos = [...fallbackOf('foto-webcam'), ...parseFotoWebcam(sample('cam2_fotowebcam_metadata.json'), NOW)];
const all = [...baseCameras(), ...fotos, ...windyHh, ...windyDe];

const cam = (p: Partial<Camera> & Pick<Camera, 'id'>): Camera => ({
  name: 'Kamera', lat: 54, lon: 10, operator: 'Betreiber', kind: 'still', embed: 'image', pageUrl: 'https://example.org/', refreshSec: 600,
  license: 'x', analysisAllowed: false, sourceId: 'a', ...p,
});

describe('echte Dubletten', () => {
  const { hidden, alternatives } = findDuplicates(all, {}, NOW);

  it('Windy gegen YouTube: dieselbe livespotting-Kamera, der Livestream des Betreibers bleibt', () => {
    expect(hidden.get('windy-1575671430')).toBe('yt-GF1DYvxDq44'); // Cruise Center Altona, 508 m auseinander
    // Schleuse Brunsbüttel: seit CAM4 läuft der livespotting-Strom direkt (HLS); YouTube und Windy sind weitere Quellen
    expect(hidden.get('windy-1575671540')).toBe('ls-proylddb');
    expect(hidden.get('yt-zGXXy1hclkA')).toBe('ls-proylddb');
    expect(alternatives.get('yt-GF1DYvxDq44')).toEqual([expect.objectContaining({
      id: 'windy-1575671430', sourceId: 'windy', reason: expect.objectContaining({ de: expect.stringMatching(/m entfernt, gleicher Name und Betreiber$/) }),
    })]);
  });

  it('Windy gegen foto-webcam.eu: gleiche Originaladresse', () => {
    expect(hidden.get('windy-1545427557')).toBe('fw-flensburg');
    expect(hidden.get('windy-1330251610')).toBe('fw-norderney');
    expect(alternatives.get('fw-flensburg')![0].reason.de).toBe('gleiche foto-webcam-Kamera');
    // fw-fuerstenfeld ist hier nicht geladen: ohne Gegenstück bleibt die Windy-Kamera sichtbar
    expect(hidden.has('windy-1184405183')).toBe(false);
  });

  it('verschiedene Kameras am selben Wahrzeichen bleiben getrennt', () => {
    for (const id of ['windy-1171306955', 'windy-1210608049', 'windy-1268565865', 'windy-1195330772']) expect(hidden.has(id), id).toBe(false);
    // Kölner Dom: WDR-Domcam (Windy) und DOMRADIO (YouTube) teilen Namen und Ort, nicht den Betreiber
    const wdr = windyDe.find((c) => c.id === 'windy-1171306955')!;
    const domradio = baseCameras().find((c) => c.id === 'yt-u3pwYYYeDKE')!;
    expect(sameOperator(wdr, domradio)).toBe(false);
  });

  it('legt zwei Kameras derselben Quelle nie zusammen', () => {
    // zwei Sender an derselben Kreuzung, zwei Betreiber am selben Strand
    for (const id of ['yt-dfVK7ld38Ys', 'yt-5B4LmH4JbnY', 'yt-jU4L9KwEaI0', 'yt-kiOefBj8Ju4']) expect(hidden.has(id), id).toBe(false);
    // fünf Blickrichtungen einer Allsky-Station bei Windy teilen sich eine Seite
    expect([...hidden.keys()].filter((id) => id.startsWith('windy-17518033'))).toEqual([]);
  });

  it('findet in diesen Daten genau diese Dubletten außerhalb von SkylineWebcams', () => {
    // vier aus CAM2 (Windy) und drei aus CAM4: YouTube-Ströme des livespotting-Kanals hinter dem direkten livespotting-Strom
    expect([...hidden.keys()].filter((id) => !id.startsWith('sky-')).sort()).toEqual([
      'windy-1330251610', 'windy-1545427557', 'windy-1575671430', 'windy-1575671540', 'yt-7AWAGFNept8', 'yt-EYdVPJ_wvHo', 'yt-zGXXy1hclkA',
    ]);
  });

  it('SkylineWebcams „Aus dem Web“: das YouTube-Original bleibt sichtbar, SkylineWebcams ist weitere Quelle mit Begründung', () => {
    const web = baseCameras().filter((c) => c.sourceId === 'skylinewebcams' && c.kind === 'external');
    expect(web).toHaveLength(62);
    // hinter dem YouTube-Original oder, wo dieses selbst einem direkten Strom weicht (Warnemünde, livespotting), hinter diesem
    for (const c of web) {
      const yt = `yt-${/v=([\w-]{11})/.exec(c.providerUrl!)![1]}`;
      expect(hidden.get(c.id), c.id).toBe(hidden.get(yt) ?? yt);
    }
    expect(alternatives.get('yt-KxWuwC7R5kY')).toEqual([expect.objectContaining({
      id: 'sky-4499', sourceId: 'skylinewebcams', kind: 'external', pageUrl: expect.stringContaining('skylinewebcams.com'),
      reason: expect.objectContaining({ de: expect.stringMatching(/^gleiches YouTube-Video; SkylineWebcams zeigt hier denselben YouTube-Strom/) }),
    })]);
    // eigene SkylineWebcams-Kameras haben kein Gegenstück und bleiben alle sichtbar
    expect(baseCameras().filter((c) => c.sourceId === 'skylinewebcams' && c.kind !== 'external').some((c) => hidden.has(c.id))).toBe(false);
  });
});

describe('Rangfolge', () => {
  const url = 'https://img.example/cam.jpg';
  it('erreichbar vor offline, Livevideo vor Standbild', () => {
    const live = cam({ id: 'l', sourceId: 'x', kind: 'live', embed: 'hls', url, providerOffline: true });
    const still = cam({ id: 's', sourceId: 'y', url });
    expect(findDuplicates([live, still]).hidden.get('l')).toBe('s');
    expect(findDuplicates([{ ...live, providerOffline: false }, still]).hidden.get('s')).toBe('l');
  });
  it('Betreiber vor Verzeichnis, dann offene Lizenz, dann Auflösung und frischeres Bild', () => {
    const windy = cam({ id: 'windy-1', sourceId: 'windy', providerUrl: url, url: 'https://imgproxy.windy.com/1.jpg', width: 1920 });
    const official = cam({ id: 'dgt-1', sourceId: 'dgt-cams', url, width: 400 });
    expect(findDuplicates([windy, official]).hidden.get('windy-1')).toBe('dgt-1');
    const open = cam({ id: 'o', sourceId: 'p', url, analysisAllowed: true });
    const closed = cam({ id: 'c', sourceId: 'q', url, width: 4000 });
    expect(findDuplicates([open, closed]).hidden.get('c')).toBe('o');
    const fresh = cam({ id: 'f', sourceId: 'p', url, imageAt: NOW });
    const old = cam({ id: 'g', sourceId: 'q', url, imageAt: NOW - 3_600_000 });
    expect(findDuplicates([old, fresh]).hidden.get('g')).toBe('f');
  });
  it('SkylineWebcams vor YouTube bei gleicher Art, Livevideo aber vor einem Foto von SkylineWebcams', () => {
    const yt = cam({ id: 'yt-aaaaaaaaaaa', sourceId: 'youtube', kind: 'live', embed: 'youtube', youtubeId: 'aaaaaaaaaaa' });
    const skyLive = cam({ id: 'sky-1', sourceId: 'skylinewebcams', kind: 'live', embed: 'iframe', url: 'https://www.skylinewebcams.com/embed/1', providerUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' });
    expect(findDuplicates([yt, skyLive]).hidden.get('yt-aaaaaaaaaaa')).toBe('sky-1');
    const skyPhoto = { ...skyLive, kind: 'external' as const, embed: 'none' as const, url: undefined };
    expect(findDuplicates([yt, skyPhoto]).hidden.get('sky-1')).toBe('yt-aaaaaaaaaaa');
  });
  it('SkylineWebcams-Standbild weicht dem YouTube-Livestream derselben Kamera (youtubeLive) und bleibt weitere Quelle mit Grund', () => {
    const e = { id: 9, country: 'DE', title: 'Test', description: '', path: '/de/webcam/deutschland/test.html', lat: 50, lon: 8 };
    const [still] = parseSkyline([{ ...e, youtubeLive: 'bbbbbbbbbbb' }]);
    expect(still).toMatchObject({ kind: 'still', embed: 'image', providerUrl: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', alternativeNote: SKYLINE_STILL_NOTE });
    const yt = cam({ id: 'yt-bbbbbbbbbbb', sourceId: 'youtube', kind: 'live', embed: 'youtube', youtubeId: 'bbbbbbbbbbb', lat: 50, lon: 8 });
    const r = findDuplicates([still, yt], {}, NOW);
    expect(r.hidden.get('sky-9')).toBe('yt-bbbbbbbbbbb');
    expect(r.alternatives.get('yt-bbbbbbbbbbb')).toEqual([expect.objectContaining({
      id: 'sky-9', sourceId: 'skylinewebcams', kind: 'still',
      reason: { de: 'gleiches YouTube-Video; SkylineWebcams liefert ohne Live-Einbett-Code nur ein Standbild', en: expect.stringMatching(/^same YouTube video; /) },
    })]);
    // YouTube meldet das Video als gelöscht oder sperrt das Einbetten: Dann erscheint wieder das Bild von SkylineWebcams in GOTHAM
    expect(findDuplicates([still, yt], { 'yt-bbbbbbbbbbb': { state: 'offline', at: NOW } }, NOW).hidden.get('yt-bbbbbbbbbbb')).toBe('sky-9');
    expect(findDuplicates([still, yt], { 'yt-bbbbbbbbbbb': { state: 'external', at: NOW } }, NOW).hidden.get('yt-bbbbbbbbbbb')).toBe('sky-9');
    // Mit Live-Einbett-Code läuft SkylineWebcams selbst live und hat wieder Vorrang, ohne Begründung als Standbild
    const [live] = parseSkyline([{ ...e, youtubeLive: 'bbbbbbbbbbb', liveEmbed: 'https://www.skylinewebcams.com/embed/9' }]);
    expect(live).toMatchObject({ kind: 'live', providerUrl: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' });
    expect(live.alternativeNote).toBeUndefined();
    expect(findDuplicates([live, yt], {}, NOW).hidden.get('yt-bbbbbbbbbbb')).toBe('sky-9');
    // ungültige Kennung: kein Verweis, die Kamera bleibt eigenständig
    expect(parseSkyline([{ ...e, youtubeLive: 'kurz' }])[0]).not.toHaveProperty('providerUrl');
  });
  it('Vorrang von SkylineWebcams gilt nur als Livevideo: zwischen zwei Standbildern entscheidet die übrige Rangfolge', () => {
    const sky = cam({ id: 'sky-2', sourceId: 'skylinewebcams', url, width: 450 });
    const other = cam({ id: 'o-2', sourceId: 'z', url, width: 1280 });
    expect(findDuplicates([sky, other]).hidden.get('sky-2')).toBe('o-2');
  });
  it('eigene Kameras sind nie Dubletten', () => {
    const own = cam({ id: 'own', sourceId: 'webcams-own', url });
    const other = cam({ id: 'x', sourceId: 'y', url });
    expect(findDuplicates([own, other]).hidden.size).toBe(0);
  });
});

describe('Bausteine', () => {
  it('Schlüssel aus YouTube-, foto-webcam- und Bildadressen, ohne Abfrageteil', () => {
    expect(cameraKeys(cam({ id: 'w', providerUrl: 'https://www.youtube.com/watch?v=GF1DYvxDq44', url: 'https://IMG.example/a.jpg?t=1' }))).toEqual(
      expect.arrayContaining(['yt:GF1DYvxDq44', 'url:img.example/a.jpg']));
    expect(cameraKeys(cam({ id: 'f', pageUrl: 'https://www.foto-webcam.eu/webcam/flensburg/' }))).toContain('fw:flensburg');
    // eine bloße Startseite kennzeichnet keine Kamera
    expect(cameraKeys(cam({ id: 'h', providerUrl: 'https://www.bl-gruppe.de/' }))).toEqual([]);
    // YouTube-Adressen nur über die Kennung: ohne Abfrageteil wären alle Watch-Adressen gleich
    expect(cameraKeys(cam({ id: 's', embed: 'none', providerUrl: 'https://www.youtube.com/watch?v=GF1DYvxDq44' }))).toEqual(['yt:GF1DYvxDq44']);
  });
  it('Player-iframes behalten den Abfrageteil im Schlüssel: verschiedene BlickFix-Kameras bleiben verschieden', () => {
    const a = cam({ id: 'bf-1', sourceId: 'blickfix', kind: 'live', embed: 'iframe', url: 'https://tech.blickfix.eu/player/v1/index.php?c=1' });
    expect(cameraKeys(a)).toEqual(['url:tech.blickfix.eu/player/v1/index.php?c=1']);
    // Windy-Eintrag, dessen Original nur die Player-Adresse ohne Nummer nennt: gehört zu keiner bestimmten Kamera
    const w = cam({ id: 'windy-9', sourceId: 'windy', providerUrl: 'https://tech.blickfix.eu/player/v1/index.php' });
    expect(findDuplicates([a, w]).hidden.size).toBe(0);
    // dieselbe Kameraseite als Original: dieselbe Kamera, das Livevideo des Betreibers bleibt sichtbar
    const page = 'https://www.blickfix.eu/live-streams/x/';
    expect(findDuplicates([{ ...a, providerUrl: page }, { ...w, providerUrl: page }]).hidden.get('windy-9')).toBe('bf-1');
    // in den echten Daten verdeckt keine BlickFix-Kamera eine andere und keine wird verdeckt
    const { hidden } = findDuplicates(all, {}, NOW);
    expect(baseCameras().filter((c) => c.sourceId === 'blickfix' || c.sourceId === 'mpifr-webcam').some((c) => hidden.has(c.id) || [...hidden.values()].includes(c.id))).toBe(false);
  });
  it('Namenswörter ohne Stadt und Allerweltswörter', () => {
    expect([...nameTokens({ name: 'Hamburg: Livespotting - Webcam am Cruise Center in Altona', city: 'Hamburg' })]).toEqual(['cruise', 'center', 'altona']);
  });
  it('bleibt bei vielen Kameras schnell', () => {
    // 12.000 Kameras über Deutschland verteilt, dazu 3.000 dicht in einer Stadt mit gleichen Namenswörtern
    const spread = Array.from({ length: 12_000 }, (_, i) => cam({
      id: `c${i}`, sourceId: `s${i % 7}`, operator: `Betreiber ${i % 40}`, name: `Kamera ${i} Straße Platz`,
      lat: 47.3 + ((i * 7919) % 7800) / 1000, lon: 5.9 + ((i * 104_729) % 9100) / 1000,
    }));
    const dense = Array.from({ length: 3000 }, (_, i) => cam({ id: `d${i}`, sourceId: `t${i % 5}`, name: `Kamera Straße ${i % 50} Platz`, lat: 53.55 + (i % 60) * 0.0005, lon: 9.99 + Math.floor(i / 60) * 0.0005 }));
    const t = performance.now();
    findDuplicates([...spread, ...dense]);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});
