/**
 * Geprüfte Senderliste (Stand 17.12.2026, docs/research/tv.json).
 * Nur vom Sender veröffentlichte Streams und offizielle Player; alles andere öffnet die Seite des Senders im Browser.
 */
import type { Bi } from '@/core/types';
import { youtubeEmbedUrl, type YoutubeRef } from './youtube';

interface ChannelBase {
  id: string; name: string;
  lang: 'de' | 'en';
  group: 'de' | 'int';
  publisher: string;
  pageUrl: string;
  note?: Bi;
}
export type HlsChannel = ChannelBase & { playback: 'hls'; hlsUrl: string; youtube?: YoutubeRef };
export type YoutubeChannel = ChannelBase & { playback: 'youtube'; youtube: YoutubeRef };
export type ExternalChannel = ChannelBase & { playback: 'external'; note: Bi };
export type TvChannel = HlsChannel | YoutubeChannel | ExternalChannel;

export const CHANNELS: readonly TvChannel[] = [
  {
    id: 'ard-daserste', name: 'Das Erste', lang: 'de', group: 'de', publisher: 'ARD', playback: 'hls',
    hlsUrl: 'https://daserste-live.ard-mcdn.de/daserste/live/hls/int/master.m3u8',
    pageUrl: 'https://www.ardmediathek.de/live',
    note: { de: 'Einzelne Sendungen sind aus Rechtegründen ausgeblendet.', en: 'Some programmes are blanked for rights reasons.' },
  },
  {
    // Eigener Stream des ZDF (Akamai-Konto des Senders), am 18.12.2026 geprüft: bis 720p, unverschlüsselt, CORS für die App.
    // Am 17.12. lehnte derselbe Host noch ab; scheitert er wieder, zeigt der Player den Verweis auf die Seite des Senders.
    id: 'zdf', name: 'ZDF', lang: 'de', group: 'de', publisher: 'ZDF', playback: 'hls',
    hlsUrl: 'https://zdf-hls-15.akamaized.net/hls/live/2016498/de/high/master.m3u8',
    pageUrl: 'https://www.zdf.de/play/live-tv/sender/zdf-live-beitrag-100',
  },
  {
    id: 'tagesschau24', name: 'tagesschau24', lang: 'de', group: 'de', publisher: 'ARD', playback: 'hls',
    hlsUrl: 'https://tagesschau.akamaized.net/hls/live/2020115/tagesschau/tagesschau_1/master.m3u8',
    pageUrl: 'https://www.tagesschau.de/multimedia/livestreams/livestream-tagesschau24-100.html',
  },
  {
    id: 'phoenix', name: 'phoenix', lang: 'de', group: 'de', publisher: 'ARD/ZDF', playback: 'external',
    pageUrl: 'https://www.phoenix.de/livestream',
    note: { de: 'Der Stream lehnt andere Anwendungen ab; auf YouTube sendet phoenix nur zu Ereignissen.', en: 'The stream rejects other applications; phoenix is on YouTube only during events.' },
  },
  {
    id: 'welt', name: 'WELT', lang: 'de', group: 'de', publisher: 'WeltN24 GmbH', playback: 'youtube',
    youtube: { channelId: 'UCZMsvbAhhRblVGXmEXW8TSA' }, pageUrl: 'https://www.welt.de/tv-programm-live-stream/',
  },
  {
    id: 'ntv', name: 'ntv', lang: 'de', group: 'de', publisher: 'ntv Nachrichtenfernsehen GmbH', playback: 'external',
    pageUrl: 'https://www.n-tv.de/mediathek/livestream/',
    note: { de: 'Kein offizieller frei einbettbarer Stream gefunden.', en: 'No official embeddable stream found.' },
  },
  {
    id: 'dw-de', name: 'DW Deutsch', lang: 'de', group: 'de', publisher: 'Deutsche Welle', playback: 'external',
    pageUrl: 'https://www.dw.com/de/',
    note: { de: 'Derzeit kein funktionierender offizieller Stream gefunden.', en: 'No working official stream found at present.' },
  },
  {
    id: 'euronews-de', name: 'Euronews Deutsch', lang: 'de', group: 'de', publisher: 'Euronews', playback: 'youtube',
    youtube: { channelId: 'UCACdxU3VrJIJc7ujxtHWs1w' }, pageUrl: 'https://de.euronews.com/live',
  },
  {
    id: 'bbc-news', name: 'BBC News', lang: 'en', group: 'int', publisher: 'BBC', playback: 'external',
    pageUrl: 'https://www.bbc.co.uk/iplayer/live/bbcnews',
    note: { de: 'Nur über BBC iPlayer und nur im Vereinigten Königreich.', en: 'Only on BBC iPlayer and only in the United Kingdom.' },
  },
  {
    id: 'sky-news', name: 'Sky News', lang: 'en', group: 'int', publisher: 'Sky UK', playback: 'external',
    pageUrl: 'https://news.sky.com/watch-live',
    note: { de: 'Der YouTube-Kanal bietet keinen dauerhaft einbettbaren Livestream.', en: 'The YouTube channel offers no permanently embeddable live stream.' },
  },
  {
    id: 'france24-en', name: 'France 24', lang: 'en', group: 'int', publisher: 'France Médias Monde', playback: 'hls',
    hlsUrl: 'https://live.france24.com/hls/live/2037218-b/F24_EN_HI_HLS/master_5000.m3u8',
    youtube: { channelId: 'UCQfwfsi5VrQ8yKZ-UWmAEFg' }, pageUrl: 'https://www.france24.com/en/live',
  },
  {
    id: 'aljazeera-en', name: 'Al Jazeera English', lang: 'en', group: 'int', publisher: 'Al Jazeera Media Network', playback: 'hls',
    hlsUrl: 'https://live-hls-apps-aje-fa.getaj.net/AJE/index.m3u8',
    youtube: { channelId: 'UCNye-wNBqNL5ZzHSJj3l8Bg' }, pageUrl: 'https://www.aljazeera.com/live',
  },
  {
    id: 'bloomberg', name: 'Bloomberg Television', lang: 'en', group: 'int', publisher: 'Bloomberg L.P.', playback: 'youtube',
    youtube: { channelId: 'UCIALMKvObZNtJ6AmdCLP7Lg' }, pageUrl: 'https://www.bloomberg.com/live/us',
  },
  {
    id: 'euronews-en', name: 'Euronews', lang: 'en', group: 'int', publisher: 'Euronews', playback: 'youtube',
    youtube: { channelId: 'UCSrZ3UV4jOidv8ppoVuvW9Q' }, pageUrl: 'https://www.euronews.com/live',
  },
  {
    id: 'cnn', name: 'CNN Headlines', lang: 'en', group: 'int', publisher: 'CNN', playback: 'youtube',
    youtube: { videoId: 'GotlA1KKWoo' }, pageUrl: 'https://edition.cnn.com/videos',
    note: { de: 'Offizieller YouTube-Stream „CNN Headlines", nicht das Fernsehprogramm.', en: 'Official "CNN Headlines" YouTube stream, not the TV programme.' },
  },
  {
    id: 'cnbc', name: 'CNBC', lang: 'en', group: 'int', publisher: 'CNBC', playback: 'external',
    pageUrl: 'https://www.cnbc.com/live-tv/',
    note: { de: 'Kein offizieller frei einbettbarer Stream; das Live-Programm erfordert ein Abo.', en: 'No official embeddable stream; live TV requires a subscription.' },
  },
  {
    id: 'dw-en', name: 'DW News', lang: 'en', group: 'int', publisher: 'Deutsche Welle', playback: 'hls',
    hlsUrl: 'https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8',
    youtube: { channelId: 'UCknLrEdhRCp1aegoMqRaCZg' }, pageUrl: 'https://www.dw.com/en/live-tv/s-100825',
  },
  {
    id: 'nhk-world', name: 'NHK World Japan', lang: 'en', group: 'int', publisher: 'NHK', playback: 'hls',
    hlsUrl: 'https://masterpl.hls.nhkworld.jp/hls/w/live/smarttv.m3u8',
    pageUrl: 'https://www3.nhk.or.jp/nhkworld/en/live/',
  },
];

export const channelById = (id: string): TvChannel | undefined => CHANNELS.find((c) => c.id === id);

/** Gespeicherter Sender, sonst der erste in der App abspielbare */
export const initialChannel = (savedId: string, hidden: readonly string[] = []): TvChannel =>
  channelById(savedId) ?? CHANNELS.find((c) => c.playback !== 'external' && !hidden.includes(c.id)) ?? CHANNELS[0];

/** Favoriten zuerst, ausgeblendete Sender entfernt */
export function orderedChannels(favorites: readonly string[], hidden: readonly string[] = []): TvChannel[] {
  const shown = CHANNELS.filter((c) => !hidden.includes(c.id));
  return [...shown.filter((c) => favorites.includes(c.id)), ...shown.filter((c) => !favorites.includes(c.id))];
}

/** Adresse des offiziellen YouTube-Players oder null, wenn der Sender keinen geprüften hat */
export const channelEmbedUrl = (c: TvChannel, opts?: { muted?: boolean; autoplay?: boolean }): string | null =>
  'youtube' in c && c.youtube ? youtubeEmbedUrl(c.youtube, opts) : null;
