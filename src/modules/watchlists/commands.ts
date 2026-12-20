/** Befehle der Watchlists für die Palette. */
import { Bell, ListChecks, Plus } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Watchlists', en: 'Watchlists' };

export default [
  {
    id: 'watchlists.open', de: 'Watchlists öffnen', en: 'Open watchlists', icon: ListChecks, group,
    keywords: 'watchlist beobachtung themen stichwörter alarm benachrichtigung änderung monitoring',
    run: () => openView('watchlists'),
  },
  {
    id: 'watchlists.alerts', de: 'Watchlists: alle Alarme', en: 'Watchlists: all alerts', icon: Bell, group, keywords: 'alarm alarme treffer ungelesen alerts',
    run: async () => { (await import('./state')).select('all'); openView('watchlists'); },
  },
  {
    id: 'watchlists.new', de: 'Neue Watchlist anlegen', en: 'Create new watchlist', icon: Plus, group, keywords: 'watchlist neu anlegen vorlage',
    run: async () => (await import('./state')).startNew(),
  },
] satisfies CommandDef[];
