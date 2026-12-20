/** Befehle des Quellenmanagers für die Palette. Die Logik wird erst beim Ausführen geladen. */
import { ListChecks, PlugZap, ScrollText, TriangleAlert } from 'lucide-react';
import type { CommandDef } from '@/core/types';

const group = { de: 'Datenquellen', en: 'Data sources' };
const state = () => import('./state');

export default [
  {
    id: 'sources.open', de: 'Quellenmanager öffnen', en: 'Open source manager', icon: PlugZap, group, keywords: 'quellen datenquellen register sources api',
    run: async () => (await state()).openSources({ tab: 'sources' }),
  },
  {
    id: 'sources.problems', de: 'Gestörte Datenquellen zeigen', en: 'Show failing data sources', icon: TriangleAlert, group, keywords: 'quellen fehler gestört störung schlüssel fehlt kontingent',
    run: async () => (await state()).openSources({ tab: 'sources', problemsOnly: true }),
  },
  {
    id: 'sources.checkAll', de: 'Alle aktiven Datenquellen prüfen', en: 'Check all active data sources', icon: ListChecks, group, keywords: 'verbindungstest prüfen test quellen',
    run: async () => { const s = await state(); s.openSources({ tab: 'sources' }); void s.runCheckAll('enabled'); },
  },
  {
    id: 'sources.log', de: 'Fehlerprotokoll der Datenquellen', en: 'Error log of the data sources', icon: ScrollText, group, keywords: 'protokoll log fehler abruf',
    run: async () => (await state()).openSources({ tab: 'log' }),
  },
] satisfies CommandDef[];
