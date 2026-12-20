/** Zustand der TV-Oberfläche: gewählter Sender, Favoriten, Ton. Panel, Ansicht und Befehle teilen ihn. */
import { useMemo } from 'react';
import { create } from 'zustand';
import { getSetting, setSetting, useSetting } from '@/core/settings';
import { channelById, CHANNELS, initialChannel, orderedChannels, type TvChannel } from './logic';

interface TvSession {
  /** Bei jedem Programmstart stumm; wird bewusst nicht gespeichert */
  muted: boolean;
  /** Vom Nutzer angehalten */
  paused: boolean;
  /** Sender, die der Nutzer statt über den Stream über ihren YouTube-Kanal sieht */
  viaYoutube: Record<string, boolean>;
}
export const useTvSession = create<TvSession>(() => ({ muted: true, paused: false, viaYoutube: {} }));

/** Kurze Beschriftung für die Reiter; der volle Name steht im Tooltip und in der Senderliste. */
const SHORT: Record<string, string> = {
  'ard-daserste': 'Das Erste', tagesschau24: 'tagesschau24', 'dw-de': 'DW Deutsch', 'euronews-de': 'Euronews DE', 'bbc-news': 'BBC News',
  'france24-en': 'France 24', 'aljazeera-en': 'Al Jazeera', bloomberg: 'Bloomberg', 'euronews-en': 'Euronews', cnn: 'CNN', 'dw-en': 'DW News', 'nhk-world': 'NHK World',
};
export const shortName = (c: TvChannel) => SHORT[c.id] ?? c.name;

const visibleChannel = (saved: string, hidden: readonly string[]): TvChannel => {
  const c = channelById(saved);
  return c && !hidden.includes(c.id) ? c : initialChannel('', hidden);
};

/** Sender in Anzeigereihenfolge (Favoriten zuerst, ohne ausgeblendete) und der gewählte Sender. */
export function useChannels() {
  const favorites = useSetting('tv.favorites');
  const hidden = useSetting('tv.hiddenChannels');
  const saved = useSetting('tv.channel');
  const channels = useMemo(() => orderedChannels(favorites, hidden), [favorites, hidden]);
  const current = useMemo(() => visibleChannel(saved, hidden), [saved, hidden]);
  return { channels, current, favorites, hidden };
}

export const currentChannel = (): TvChannel => visibleChannel(getSetting('tv.channel'), getSetting('tv.hiddenChannels'));

export function selectChannel(id: string): void {
  if (!channelById(id)) return;
  setSetting('tv.channel', id);
  if (useTvSession.getState().paused) useTvSession.setState({ paused: false });
}

/** Nächster oder vorheriger Sender in Anzeigereihenfolge, am Ende wieder von vorn. */
export function stepChannel(dir: 1 | -1): void {
  const list = orderedChannels(getSetting('tv.favorites'), getSetting('tv.hiddenChannels'));
  if (!list.length) return;
  const at = list.findIndex((c) => c.id === currentChannel().id);
  selectChannel(list[(Math.max(0, at) + dir + list.length) % list.length].id);
}

export function toggleFavorite(id: string): void {
  const now = getSetting('tv.favorites');
  setSetting('tv.favorites', now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
}

/** Blendet einen Sender aus oder wieder ein. Der letzte sichtbare Sender bleibt stehen. */
export function setChannelHidden(id: string, hide: boolean): boolean {
  const now = getSetting('tv.hiddenChannels');
  if (hide === now.includes(id)) return true;
  if (hide && CHANNELS.length - now.length <= 1) return false;
  setSetting('tv.hiddenChannels', hide ? [...now, id] : now.filter((x) => x !== id));
  return true;
}

export const toggleMute = () => useTvSession.setState((s) => ({ muted: !s.muted }));
export const togglePause = () => useTvSession.setState((s) => ({ paused: !s.paused }));
