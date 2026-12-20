/** Panels der Nachrichten: zwei Laufbänder unter jeder Ansicht und der Intelligence Feed im Dashboard. */
import { lazy } from 'react';
import { Flag, Globe2, Rss } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'ticker-de', de: 'Deutschland', en: 'Germany', icon: Flag, Component: lazy(() => import('./Ticker').then((m) => ({ default: m.TickerDe }))) },
  { id: 'ticker-world', de: 'Welt', en: 'World', icon: Globe2, Component: lazy(() => import('./Ticker').then((m) => ({ default: m.TickerWorld }))) },
  { id: 'news-feed', de: 'Intelligence Feed', en: 'Intelligence Feed', icon: Rss, Component: lazy(() => import('./FeedPanel')), minHeight: 120 },
] satisfies PanelDef[];
