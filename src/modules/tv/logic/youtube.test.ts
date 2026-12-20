import { describe, expect, it } from 'vitest';
import { CHANNELS, channelEmbedUrl } from './channels';
import { youtubeEmbedUrl } from './youtube';

const VIDEO = 'GotlA1KKWoo';
const CHANNEL = 'UCZMsvbAhhRblVGXmEXW8TSA';

describe('youtubeEmbedUrl', () => {
  it('liefert ohne Option dieselbe Adresse wie bisher (Live-TV)', () => {
    expect(youtubeEmbedUrl({ videoId: VIDEO })).toBe(`https://www.youtube.com/embed/${VIDEO}?autoplay=1&mute=1&playsinline=1&rel=0`);
    expect(youtubeEmbedUrl({ videoId: VIDEO }, { muted: true })).toBe(`https://www.youtube.com/embed/${VIDEO}?autoplay=1&mute=1&playsinline=1&rel=0`);
    expect(youtubeEmbedUrl({ channelId: CHANNEL }, { muted: true })).toBe(`https://www.youtube.com/embed/live_stream?autoplay=1&mute=1&playsinline=1&rel=0&channel=${CHANNEL}`);
    expect(youtubeEmbedUrl({ videoId: VIDEO }, { muted: true, chromeless: false })).toBe(youtubeEmbedUrl({ videoId: VIDEO }, { muted: true }));
  });

  it('ändert die Adressen der TV-Sender nicht', () => {
    const welt = CHANNELS.find((c) => c.id === 'welt')!;
    expect(channelEmbedUrl(welt, { muted: true })).toBe(`https://www.youtube.com/embed/live_stream?autoplay=1&mute=1&playsinline=1&rel=0&channel=${CHANNEL}`);
    const url = new URL(channelEmbedUrl(welt)!);
    for (const key of ['controls', 'disablekb', 'fs', 'iv_load_policy', 'enablejsapi']) expect(url.searchParams.has(key)).toBe(false);
  });

  it('baut für Webcams den Player ohne eigene Bedienelemente, nur mit offiziellen Parametern', () => {
    const url = new URL(youtubeEmbedUrl({ videoId: VIDEO }, { muted: true, chromeless: true }));
    expect(url.origin + url.pathname).toBe(`https://www.youtube.com/embed/${VIDEO}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      autoplay: '1', mute: '1', playsinline: '1', rel: '0', controls: '0', disablekb: '1', fs: '0', iv_load_policy: '3', enablejsapi: '1',
    });
    // Kein Parameter, der Logo oder Kennzeichnung des Players verändern soll
    expect(url.searchParams.has('modestbranding')).toBe(false);
    expect(url.searchParams.has('showinfo')).toBe(false);
  });

  it('behält bei der Kanalübertragung Kanal und Stummschaltung', () => {
    const url = new URL(youtubeEmbedUrl({ channelId: CHANNEL }, { muted: false, chromeless: true }));
    expect(url.pathname).toBe('/embed/live_stream');
    expect(url.searchParams.get('channel')).toBe(CHANNEL);
    expect(url.searchParams.get('mute')).toBe('0');
    expect(url.searchParams.get('controls')).toBe('0');
    expect(url.searchParams.get('fs')).toBe('0');
  });
});
