/** Weltradio: Wiedergabe über den Kern in eine MediaSource; Senderwechsel, Pause, Fehlerarten, Wiederverbinden, Lautstärke. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreError } from '@/core/rpc';
import type { RadioChunk, RadioCore, RadioOpened } from './core';
import { classifyRadio, createRadioPlayer, radioSupported, reconnectDelay, type RadioPlayer } from './player';
import type { RadioStation } from './types';

/* ── Nachbildungen ────────────────────────────────────────────────────── */
class FakeSourceBuffer extends EventTarget {
  updating = false;
  mode = 'segments';
  appended: Uint8Array[] = [];
  removed: [number, number][] = [];
  appendBuffer(d: Uint8Array) {
    this.updating = true;
    queueMicrotask(() => { this.appended.push(d); this.updating = false; this.dispatchEvent(new Event('updateend')); });
  }
  remove(a: number, b: number) {
    this.removed.push([a, b]);
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
}
class FakeMediaSource extends EventTarget {
  static types = ['audio/mpeg', 'audio/aac'];
  static isTypeSupported = (t: string) => FakeMediaSource.types.includes(t);
  static last: FakeMediaSource | null = null;
  readyState = 'closed';
  sb: FakeSourceBuffer | null = null;
  constructor() {
    super();
    FakeMediaSource.last = this;
    queueMicrotask(() => { this.readyState = 'open'; this.dispatchEvent(new Event('sourceopen')); });
  }
  addSourceBuffer() { this.sb = new FakeSourceBuffer(); return this.sb; }
}
class FakeAudio extends EventTarget {
  src = '';
  volume = 1;
  muted = false;
  currentTime = 0;
  error: { code: number; message: string } | null = null;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  playResult: Promise<void> = Promise.resolve();
  plays = 0;
  play() { this.plays++; return this.playResult; }
  pause() { this.dispatchEvent(new Event('pause')); }
  load() {}
  hasAttribute(n: string) { return n === 'src' && !!this.src; }
  removeAttribute(n: string) { if (n === 'src') this.src = ''; }
}

/** Kern, dessen Antworten der Test nachschiebt */
function fakeCore() {
  const queue: RadioChunk[] = [];
  let wake: (() => void) | null = null;
  const opened = (uuid: string, n: number): RadioOpened => ({
    session: `s${n}`, uuid, name: uuid, homepage: null, codec: 'MP3', bitrate: 128, countryCode: 'DE', format: 'mp3', mime: 'audio/mpeg',
    streamHost: 'd131.rndfnk.com', icyName: 'Deutschlandfunk', limits: { maxRuntimeSec: 21_600, bytesPerSec: 65_536, idleSec: 30 },
  });
  let n = 0;
  const core = {
    open: vi.fn(async (uuid: string) => opened(uuid, ++n)),
    read: vi.fn(async () => {
      while (!queue.length) await new Promise<void>((r) => { wake = r; });
      return queue.shift()!;
    }),
    close: vi.fn(async () => ({ closed: true })),
  } satisfies RadioCore;
  const push = (c: Partial<RadioChunk>) => {
    queue.push({ dataBase64: '', bytes: 0, title: null, titleSeq: 0, ended: null, totalBytes: 0, bufferedBytes: 0, ...c });
    wake?.();
    wake = null;
  };
  return { core, push };
}

const station = (uuid: string, name = uuid): RadioStation => ({
  uuid, name, lat: 52.48, lon: 13.33, codec: 'MP3', bitrate: 128, homepage: 'https://www.deutschlandfunk.de/', country: 'Germany', countryCode: 'DE',
  state: 'Berlin', tags: ['news'], languages: ['german'], clicks: 1200, votes: 0, lastCheckOkAt: null, categories: ['news'],
});
const DLF = station('1c3e8be2-5b14-4933-bad3-87cbc227cba4', 'Deutschlandfunk');
const NOVA = station('21ab678c-ff19-4314-9969-165e15b4210d', 'Deutschlandfunk Nova');
const AUDIO = btoa(String.fromCharCode(0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4));
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

let audio: FakeAudio;
let player: RadioPlayer;
let k: ReturnType<typeof fakeCore>;
let storage: Map<string, string>;
let isOnline = true;

function make() {
  player = createRadioPlayer({
    audio: audio as unknown as HTMLAudioElement, core: k.core, MediaSource: FakeMediaSource as unknown as typeof MediaSource,
    createObjectURL: () => `blob:http://tauri.localhost/${Math.random()}`, revokeObjectURL: () => {}, online: () => isOnline,
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, v) => void storage.set(key, v) },
  });
}

beforeEach(() => {
  audio = new FakeAudio();
  k = fakeCore();
  storage = new Map();
  isOnline = true;
  make();
});
afterEach(() => { player.destroy(); vi.useRealTimers(); });

describe('Wiedergabe', () => {
  it('nichts ist hörbar, bevor play aufgerufen wird', () => {
    expect(player.getState()).toMatchObject({ status: 'idle', station: null });
    expect(k.core.open).not.toHaveBeenCalled();
    expect(audio.plays).toBe(0);
  });

  it('spielt über den Kern: UUID statt Adresse, MediaSource mit MP3, Titel laut Sender', async () => {
    await player.play(DLF);
    expect(k.core.open).toHaveBeenCalledWith(DLF.uuid);
    expect(audio.src).toMatch(/^blob:/);
    expect(audio.plays).toBe(1);
    expect(player.getState()).toMatchObject({ status: 'buffering', streamHost: 'd131.rndfnk.com', format: 'mp3', icyName: 'Deutschlandfunk' });
    k.push({ dataBase64: AUDIO, bytes: 8, title: 'Nachrichten' });
    await flush();
    expect(FakeMediaSource.last!.sb!.appended[0]).toEqual(new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]));
    expect(player.getState()).toMatchObject({ title: 'Nachrichten', receivedBytes: 8 });
    audio.dispatchEvent(new Event('playing'));
    expect(player.getState().status).toBe('playing');
    expect(k.core.read).toHaveBeenCalledWith('s1', { minBytes: 16_384, maxBytes: 524_288, waitMs: 1500 });
  });

  it('Senderwechsel schließt die alte Verbindung', async () => {
    await player.play(DLF);
    await player.play(NOVA);
    expect(k.core.close).toHaveBeenCalledWith('s1');
    expect(player.getState()).toMatchObject({ station: { uuid: NOVA.uuid }, title: null });
    // eine verspätete Antwort des alten Stroms ändert nichts mehr
    k.push({ dataBase64: AUDIO, bytes: 8, title: 'alt' });
    await flush();
    expect(player.getState().station?.uuid).toBe(NOVA.uuid);
  });

  it('ein Wechsel während des Verbindens schließt die überholte Sitzung sofort', async () => {
    let release!: () => void;
    k.core.open.mockImplementationOnce(async (uuid: string) => {
      await new Promise<void>((r) => { release = r; });
      return { ...(await fakeCore().core.open(uuid)), session: 'late' };
    });
    const first = player.play(DLF);
    await flush();
    const second = player.play(NOVA);
    release();
    await Promise.all([first, second]);
    expect(k.core.close).toHaveBeenCalledWith('late');
    expect(player.getState().station?.uuid).toBe(NOVA.uuid);
  });

  it('Pause trennt, Fortsetzen verbindet neu (live)', async () => {
    await player.play(DLF);
    player.pause();
    expect(k.core.close).toHaveBeenCalledWith('s1');
    expect(player.getState()).toMatchObject({ status: 'paused', station: { uuid: DLF.uuid } });
    expect(audio.src).toBe('');
    player.toggle();
    await flush();
    expect(k.core.open).toHaveBeenCalledTimes(2);
    player.stop();
    expect(player.getState().status).toBe('idle');
  });

  it('Lautstärke und Stumm bleiben gemerkt', () => {
    player.setVolume(0.3);
    player.setMuted(true);
    expect(audio.volume).toBe(0.3);
    expect(JSON.parse(storage.get('gotham.radio.audio')!)).toEqual({ volume: 0.3, muted: true });
    player.destroy();
    make();
    expect(player.getState()).toMatchObject({ volume: 0.3, muted: true });
    player.setVolume(7);
    expect(player.getState().volume).toBe(1);
  });

  it('ohne Klick verweigerter Start: Verbindung wird getrennt, Hinweis zum Klicken', async () => {
    audio.playResult = Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    await player.play(DLF);
    await flush();
    expect(player.getState()).toMatchObject({ status: 'error', error: { kind: 'autoplay' } });
  });
});

describe('Fehler', () => {
  const err = (code: string, detail?: object) => new CoreError({ code, message: code, detail });

  it('„Sender antwortet nicht" ist etwas anderes als „gesperrt"', () => {
    expect(classifyRadio(err('timeout', { stage: 'stream', reason: 'timeout' })).kind).toBe('unreachable');
    expect(classifyRadio(err('network', { stage: 'stream', reason: 'connect' })).kind).toBe('unreachable');
    expect(classifyRadio(err('http_status', { stage: 'stream', status: 403 })).kind).toBe('blocked');
    expect(classifyRadio(err('http_status', { stage: 'stream', status: 451 })).kind).toBe('blocked');
    expect(classifyRadio(err('blocked', { stage: 'stream' })).kind).toBe('blocked');
    expect(classifyRadio(err('forbidden_host', { stage: 'stream', reason: 'private' })).kind).toBe('forbidden');
    expect(classifyRadio(err('forbidden_host', { stage: 'stream', reason: 'insecure' })).kind).toBe('forbidden');
    expect(classifyRadio(err('http_status', { stage: 'stream', status: 404 })).kind).toBe('refused');
  });

  it('Verzeichnis, Format, Kern und Ende getrennt', () => {
    expect(classifyRadio(err('timeout', { stage: 'directory' })).kind).toBe('directory');
    expect(classifyRadio(err('forbidden_host', { stage: 'directory', host: 'x' })).kind).toBe('directory');
    expect(classifyRadio(err('not_found', { stage: 'directory', reason: 'unknown_station' })).kind).toBe('unknown_station');
    expect(classifyRadio(err('unsupported', { stage: 'directory', reason: 'broken' })).kind).toBe('broken');
    expect(classifyRadio(err('unsupported', { stage: 'stream', reason: 'playlist' })).kind).toBe('unsupported');
    expect(classifyRadio(err('invalid', { stage: 'stream', reason: 'not_audio' })).kind).toBe('not_audio');
    expect(classifyRadio(err('network')).kind).toBe('core');
    expect(classifyRadio(new TypeError('Failed to fetch')).kind).toBe('core');
    expect(classifyRadio({ code: 'cancelled', message: 'x', detail: { reason: 'replaced' } }).kind).toBe('replaced');
    expect(classifyRadio({ code: 'time_limit', message: 'x' }).kind).toBe('time_limit');
    expect(classifyRadio({ code: 'ended', message: 'x' }).kind).toBe('ended');
    expect(classifyRadio({ code: 'timeout', message: 'x', detail: { stage: 'stream', reason: 'stalled' } }).kind).toBe('ended');
    expect(classifyRadio(err('timeout', { stage: 'stream' })).message).toBe('Sender antwortet nicht.');
  });

  it('Fehler beim Öffnen: Zustand error, keine Wiederholung von selbst', async () => {
    k.core.open.mockRejectedValueOnce(err('forbidden_host', { stage: 'stream', reason: 'private' }));
    await player.play(DLF);
    expect(player.getState()).toMatchObject({ status: 'error', error: { kind: 'forbidden' }, station: { uuid: DLF.uuid } });
    expect(audio.src).toBe('');
    expect(k.core.open).toHaveBeenCalledTimes(1);
  });

  it('offline und ohne MediaSource gar nicht erst verbinden', async () => {
    isOnline = false;
    await player.play(DLF);
    expect(player.getState().error?.kind).toBe('offline');
    FakeMediaSource.types = [];
    isOnline = true;
    await player.play(DLF);
    expect(player.getState().error?.kind).toBe('unsupported');
    expect(k.core.open).not.toHaveBeenCalled();
    expect(radioSupported(undefined)).toBe(false);
    FakeMediaSource.types = ['audio/mpeg', 'audio/aac'];
  });

  it('bricht ein laufender Strom ab, verbindet er bis zu dreimal neu', async () => {
    vi.useFakeTimers();
    await player.play(DLF);
    k.push({ ended: { code: 'ended', message: 'closed', detail: { stage: 'stream', reason: 'ended' } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(player.getState()).toMatchObject({ status: 'reconnecting', attempt: 1, error: { kind: 'ended' } });
    expect(reconnectDelay(1)).toBe(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(k.core.open).toHaveBeenCalledTimes(2);
    for (let i = 2; i <= 3; i++) {
      k.push({ ended: { code: 'ended', message: 'closed' } });
      await vi.advanceTimersByTimeAsync(reconnectDelay(i));
    }
    expect(k.core.open).toHaveBeenCalledTimes(4);
    k.push({ ended: { code: 'ended', message: 'closed' } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(player.getState()).toMatchObject({ status: 'error', error: { kind: 'ended' } });
    expect(k.core.open).toHaveBeenCalledTimes(4);
  });

  it('übernimmt ein anderes Fenster, ist hier Ruhe statt Fehler', async () => {
    await player.play(DLF);
    k.push({ ended: { code: 'cancelled', message: 'another station', detail: { stage: 'stream', reason: 'replaced' } } });
    await flush();
    expect(player.getState()).toMatchObject({ status: 'idle', error: { kind: 'replaced' } });
    expect(k.core.open).toHaveBeenCalledTimes(1);
  });
});
