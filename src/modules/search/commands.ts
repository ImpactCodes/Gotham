/** Befehle der globalen Suche für Palette und Kürzel. Die Funktionen werden erst beim Ausführen geladen. */
import { Download, Search } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Suche', en: 'Search' };

export default [
  {
    // Strg+Umschalt+F: Ansicht öffnen und in das Suchfeld springen (die offene Ansicht übernimmt das Kürzel selbst)
    id: 'search.global', de: 'Globale Suche öffnen', en: 'Open global search', icon: Search, group, keywords: 'suchen finden volltext search find', shortcut: 'search.global',
    run: async () => { openView('search'); (await import('./state')).requestFocus(); },
  },
  {
    id: 'search.export', de: 'Suchtreffer als CSV exportieren', en: 'Export search hits as CSV', icon: Download, group, keywords: 'export csv treffer',
    run: async () => (await import('./actions')).exportHits(),
  },
] satisfies CommandDef[];
