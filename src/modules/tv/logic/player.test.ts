import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNELS, channelEmbedUrl, initialChannel, orderedChannels } from './channels';
import { createPlayer, parseQuality, pickLevel, reconnectDelay, type TvPlayer } from './player';
import { YOUTUBE_IFRAME, youtubeEmbedUrl } from './youtube';

const { FakeHls } = vi.hoisted(() => {
  class FakeHls {
    static instances: FakeHls[] = [];
    static isSupported = () => true;
    static Events = { MANIFEST_PARSED: 'parsed', LEVEL_SWITCHED: 'switched', ERROR: 'error' };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' };
    handlers: Record<string, (e: string, d: any) => void> = {};
    levels = [{ height: 360, bitrate: 1 }, { height: 720, bitrate: 2 }, { height: 1080, bitrate: 3 }];
    config: Record<string, unknown> = {};
    nextLevel = -1; autoLevelCapping = -1; capLevelToPlayerSize = true;
    destroyed = false; source = ''; recovered = 0;
    constructor() { FakeHls.instances.push(this); }
    on(name: string, fn: (e: string, d: any) => void) { this.handlers[name] = fn; }
    emit(name: string, d: unknown = {}) { this.handlers[name]?.(name, d); }
    loadSource(url: string) { this.source = url; }
    attachMedia() {}
    recoverMediaError() { this.recovered += 1; }
    destroy() { this.destroyed = true; }
  }
  return { FakeHls };
});
vi.mock('hls.js', () => ({ default: FakeHls }));

const latest = () => FakeHls.instances[FakeHls.instances.length - 1];
const flush = () => vi.advanceTimersByTimeAsync(0);
let video: HTMLVideoElement;
let player: TvPlayer | undefined;

beforeEach(async () => {
  await import('hls.js');
  vi.useFakeTimers();
  FakeHls.instances = [];
  video = document.createElement('video');
  video.play = vi.fn(async () => undefined);
  video.pause = vi.fn();
  video.load = vi.fn();
});
afterEach(() => { player?.destroy(); player = undefined; vi.useRealTimers(); });

const start = async (opts = {}) => {
  player = createPlayer(video, { hlsUrl: 'https://example.org/live.m3u8' }, opts);
  await flush();
  return player;
};

describe('Senderliste', () => {
  it('hält die Entscheidung des Nutzers zu nicht veröffentlichten Streams ein', () => {
    const playback = Object.fromEntries(CHANNELS.map((c) => [c.id, c.playback]));
    expect(playback).toMatchObject({ cnbc: 'external', 'sky-news': 'external', cnn: 'youtube', bloomberg: 'youtube' });
    const urls = CHANNELS.map((c) => (c.playback === 'hls' ? c.hlsUrl : '')).join(' ');
    expect(urls).not.toMatch(/redge|cloudfront|amagi|bloomberg/);
  });
  it('spielt das ZDF über den eigenen Stream des Senders (Wunsch des Nutzers vom 18.12.), nicht über ein fremdes CDN', () => {
    const zdf = CHANNELS.find((c) => c.id === 'zdf')!;
    expect(zdf.playback).toBe('hls');
    expect(zdf.playback === 'hls' && new URL(zdf.hlsUrl).hostname).toBe('zdf-hls-15.akamaized.net');
    expect(zdf.pageUrl).toBe('https://www.zdf.de/play/live-tv/sender/zdf-live-beitrag-100');
  });
  it('hat eindeutige Kennungen und für jeden Sender eine Seite', () => {
    expect(new Set(CHANNELS.map((c) => c.id)).size).toBe(18);
    expect(CHANNELS.every((c) => c.pageUrl.startsWith('https://'))).toBe(true);
  });
  it('baut YouTube-Adressen stumm und mit zulässigem Referer', () => {
    const url = new URL(channelEmbedUrl(CHANNELS.find((c) => c.id === 'welt')!)!);
    expect(url.pathname).toBe('/embed/live_stream');
    expect(url.searchParams.get('channel')).toBe('UCZMsvbAhhRblVGXmEXW8TSA');
    expect(url.searchParams.get('mute')).toBe('1');
    expect(youtubeEmbedUrl({ videoId: 'GotlA1KKWoo' }, { muted: false })).toContain('mute=0');
    expect(YOUTUBE_IFRAME.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(channelEmbedUrl(CHANNELS.find((c) => c.id === 'zdf')!)).toBeNull();
  });
  it('sortiert Favoriten nach vorn und wählt einen abspielbaren Startsender', () => {
    expect(orderedChannels(['welt'], ['zdf'])[0].id).toBe('welt');
    expect(orderedChannels([], ['zdf']).some((c) => c.id === 'zdf')).toBe(false);
    expect(initialChannel('', ['ard-daserste']).id).toBe('zdf');
    expect(initialChannel('', ['ard-daserste', 'zdf']).id).toBe('tagesschau24');
    expect(initialChannel('welt').id).toBe('welt');
  });
});

describe('Hilfen', () => {
  it('vergrößert den Abstand bis höchstens 60 Sekunden', () => {
    expect([1, 2, 3, 20].map((n) => reconnectDelay(n, false, 0.5))).toEqual([2000, 4000, 8000, 60_000]);
    expect(reconnectDelay(1, true, 0.5)).toBe(60_000);
  });
  it('liest die Qualität und wählt die passende Stufe', () => {
    expect(parseQuality('auto')).toBe('auto');
    expect(parseQuality('720')).toBe(720);
    const levels = [{ height: 360, bitrate: 1 }, { height: 720, bitrate: 2 }];
    expect(pickLevel(levels, 'auto')).toBe(-1);
    expect(pickLevel(levels, 1080)).toBe(1);
    expect(pickLevel(levels, 240)).toBe(0);
  });
});

describe('createPlayer', () => {
  it('startet stumm und meldet Qualitäten', async () => {
    const p = await start();
    expect(video.muted).toBe(true);
    latest().emit('parsed');
    video.dispatchEvent(new Event('playing'));
    expect(p.getState()).toMatchObject({ status: 'playing', muted: true, qualities: [1080, 720, 360] });
    p.setQuality(720);
    expect(latest().nextLevel).toBe(1);
    expect(latest().capLevelToPlayerSize).toBe(false);
    p.setQuality('auto');
    expect(latest().nextLevel).toBe(-1);
  });
  it('verbindet nach einem Netzfehler mit wachsendem Abstand neu', async () => {
    const p = await start();
    const first = latest();
    first.emit('error', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    expect(first.destroyed).toBe(true);
    expect(p.getState()).toMatchObject({ status: 'reconnecting', attempt: 1, error: { kind: 'network' } });
    await vi.advanceTimersByTimeAsync(2400);
    expect(FakeHls.instances).toHaveLength(2);
    latest().emit('error', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    expect(p.getState().attempt).toBe(2);
    await vi.advanceTimersByTimeAsync(2400);
    expect(FakeHls.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2400);
    expect(FakeHls.instances).toHaveLength(3);
    video.dispatchEvent(new Event('playing'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(p.getState()).toMatchObject({ status: 'playing', attempt: 0, error: null });
  });
  it('unterscheidet abgelehnte Streams und ignoriert nicht fatale Fehler', async () => {
    const p = await start();
    latest().emit('error', { fatal: false, type: 'networkError', details: 'fragLoadError' });
    expect(p.getState().status).toBe('loading');
    latest().emit('error', { fatal: true, type: 'networkError', details: 'manifestLoadError', response: { code: 403 } });
    expect(p.getState().error).toEqual({ kind: 'refused', detail: 'manifestLoadError (HTTP 403)' });
  });
  it('versucht bei Medienfehlern zuerst die Wiederherstellung', async () => {
    const p = await start();
    const h = latest();
    h.emit('error', { fatal: true, type: 'mediaError', details: 'bufferStalledError' });
    expect(h.recovered).toBe(1);
    expect(p.getState().status).toBe('loading');
    h.emit('error', { fatal: true, type: 'mediaError', details: 'bufferStalledError' });
    expect(p.getState()).toMatchObject({ status: 'reconnecting', error: { kind: 'media' } });
  });
  it('erkennt ein hängendes Bild', async () => {
    const p = await start();
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('waiting'));
    expect(p.getState().status).toBe('buffering');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(p.getState()).toMatchObject({ status: 'reconnecting', error: { kind: 'stalled' } });
  });
  it('lädt pausiert nichts und verbindet beim Abspielen neu', async () => {
    const p = await start();
    p.pause();
    expect(latest().destroyed).toBe(true);
    expect(p.getState().status).toBe('paused');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeHls.instances).toHaveLength(1);
    p.play();
    await flush();
    expect(FakeHls.instances).toHaveLength(2);
  });
  it('räumt beim Beenden auf', async () => {
    const p = await start();
    latest().emit('error', { fatal: true, type: 'networkError', details: 'x' });
    p.destroy();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeHls.instances).toHaveLength(1);
    expect(p.getState().status).toBe('destroyed');
  });
  it('schaltet stumm, wenn der Browser Ton ohne Klick verbietet', async () => {
    video.play = vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotAllowedError' })).mockResolvedValue(undefined);
    const p = await start({ muted: false });
    latest().emit('parsed');
    await flush();
    expect(p.getState().muted).toBe(true);
    expect(video.play).toHaveBeenCalledTimes(2);
  });
});
