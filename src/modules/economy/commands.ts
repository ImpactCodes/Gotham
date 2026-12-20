/** Befehle der Wirtschaftsansicht für die Palette. Die Ansicht selbst lädt erst beim Öffnen. */
import { ChartLine, Globe2, Newspaper, Ship, Zap } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Wirtschaft', en: 'Economy' };

export default [
  {
    id: 'economy.open', de: 'Wirtschaft öffnen (Kennzahlen, Diagramme, Stand der Quellen)', en: 'Open economy (indicators, charts, source status)', icon: ChartLine, group,
    keywords: 'wirtschaft economy märkte markets börse aktien index dax s&p nasdaq gold silber öl gas strom inflation wechselkurs devisen',
    run: () => openView('economy'),
  },
  {
    id: 'economy.series', de: 'Wirtschaft: Reihen und Diagramme', en: 'Economy: series and charts', icon: ChartLine, group, keywords: 'reihe diagramm chart zeitraum katalog',
    run: async () => (await import('./state')).openTab('series'),
  },
  {
    id: 'economy.energy', de: 'Wirtschaft: Energie (Strompreis, Stromversorgung, Gas)', en: 'Economy: energy (power price, supply, gas)', icon: Zap, group, keywords: 'energie strom smard energy-charts day-ahead gas',
    run: async () => (await import('./state')).openTab('energy'),
  },
  {
    id: 'economy.trade', de: 'Wirtschaft: Handel (Ausfuhr, Partner, Engpässe)', en: 'Economy: trade (exports, partners, chokepoints)', icon: Ship, group, keywords: 'handel export import comtrade suez panama engpass portwatch',
    run: async () => (await import('./state')).openTab('trade'),
  },
  {
    id: 'economy.internet', de: 'Wirtschaft: Internetstörungen', en: 'Economy: internet outages', icon: Globe2, group, keywords: 'internet ausfall störung ioda cloudflare outage',
    run: async () => (await import('./state')).openTab('internet'),
  },
  {
    id: 'economy.news', de: 'Wirtschaft: Wirtschaftsnachrichten', en: 'Economy: economy news', icon: Newspaper, group, keywords: 'nachrichten meldungen wirtschaft news',
    run: async () => (await import('./state')).openTab('news'),
  },
  {
    id: 'economy.inflation', de: 'Wirtschaft: Inflation Deutschland (HICP)', en: 'Economy: inflation Germany (HICP)', icon: ChartLine, group, keywords: 'inflation hicp verbraucherpreise teuerung eurostat',
    run: async () => (await import('./state')).openSeries('hicp-de'),
  },
] satisfies CommandDef[];
