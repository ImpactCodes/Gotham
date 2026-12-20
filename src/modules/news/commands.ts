/** Befehle der Nachrichten für die Palette. Die Funktionen werden erst beim Ausführen geladen. */
import { Archive, Flag, Globe2, ListChecks, Newspaper, Pause, RefreshCw, Rss } from 'lucide-react';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { getSetting, setSetting } from '@/core/settings';
import { openView, toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Nachrichten', en: 'News' };
const onOff = (on: boolean) => (on ? tr('eingeblendet', 'shown') : tr('ausgeblendet', 'hidden'));

export default [
  {
    id: 'news.open', de: 'Newsroom öffnen', en: 'Open newsroom', icon: Newspaper, group, keywords: 'nachrichten news spalten feeds',
    run: async () => (await import('./actions')).openNewsroom('live'),
  },
  {
    id: 'news.archive', de: 'Nachrichtenarchiv durchsuchen', en: 'Search news archive', icon: Archive, group, keywords: 'archiv suche artikel archive search',
    run: async () => (await import('./actions')).openNewsroom('archive'),
  },
  {
    id: 'news.feeds', de: 'Feedzustände anzeigen', en: 'Show feed status', icon: ListChecks, group, keywords: 'feeds rss fehler status quellen',
    run: async () => (await import('./actions')).openNewsroom('feeds'),
  },
  {
    id: 'news.reload', de: 'Feeds neu laden', en: 'Reload feeds', icon: RefreshCw, group, keywords: 'aktualisieren abrufen refresh rss',
    run: async () => (await import('./actions')).reloadFeeds(),
  },
  {
    id: 'news.ticker.pause', de: 'Laufbänder anhalten oder fortsetzen', en: 'Pause or resume tickers', icon: Pause, group, keywords: 'ticker pause stop weiter laufband',
    run: async () => {
      const paused = (await import('./state')).toggleTickers();
      toast('info', paused ? tr('Beide Laufbänder angehalten', 'Both tickers paused') : tr('Beide Laufbänder laufen', 'Both tickers running'));
    },
  },
  {
    id: 'news.ticker.de', de: 'Deutschland-Laufband ein- oder ausblenden', en: 'Show or hide the Germany ticker', icon: Flag, group, keywords: 'ticker deutschland',
    run: () => {
      const on = !getSetting('news.tickerEnabledDe');
      setSetting('news.tickerEnabledDe', on);
      toast('info', tr(`Deutschland-Laufband ${onOff(on)}`, `Germany ticker ${onOff(on)}`));
    },
  },
  {
    id: 'news.ticker.world', de: 'Welt-Laufband ein- oder ausblenden', en: 'Show or hide the world ticker', icon: Globe2, group, keywords: 'ticker welt world',
    run: () => {
      const on = !getSetting('news.tickerEnabledWorld');
      setSetting('news.tickerEnabledWorld', on);
      toast('info', tr(`Welt-Laufband ${onOff(on)}`, `World ticker ${onOff(on)}`));
    },
  },
  {
    id: 'news.feed.focus', de: 'Intelligence Feed zeigen', en: 'Show intelligence feed', icon: Rss, group, keywords: 'feed meldungen panel',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'news-feed' }); },
  },
] satisfies CommandDef[];
