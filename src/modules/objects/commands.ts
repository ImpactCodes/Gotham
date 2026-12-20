/** Befehle des Object Explorer für die Palette. Die Funktionen werden erst beim Ausführen geladen. */
import { Boxes, Download, Merge, Plus } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Objekte', en: 'Objects' };

export default [
  { id: 'objects.open', de: 'Object Explorer öffnen', en: 'Open Object Explorer', icon: Boxes, group, keywords: 'objekte entitäten akte tabelle objects entities', run: () => openView('objects') },
  {
    id: 'objects.new', de: 'Neues Objekt anlegen', en: 'Create new object', icon: Plus, group, keywords: 'objekt organisation unternehmen person anlegen neu',
    run: async () => { openView('objects'); (await import('./state')).showObjectDialog({ kind: 'create' }); },
  },
  {
    id: 'objects.import.wikidata', de: 'Objekt aus Wikidata importieren', en: 'Import object from Wikidata', icon: Download, group, keywords: 'wikidata import register',
    run: async () => { openView('objects'); (await import('./state')).showObjectDialog({ kind: 'import', source: 'wikidata' }); },
  },
  {
    id: 'objects.import.gleif', de: 'Objekt aus GLEIF importieren (LEI)', en: 'Import object from GLEIF (LEI)', icon: Download, group, keywords: 'gleif lei import register unternehmen',
    run: async () => { openView('objects'); (await import('./state')).showObjectDialog({ kind: 'import', source: 'gleif' }); },
  },
  {
    id: 'objects.duplicates', de: 'Dublettenvorschläge anzeigen', en: 'Show duplicate suggestions', icon: Merge, group, keywords: 'dubletten duplikate verschmelzen merge',
    run: async () => { openView('objects'); (await import('./state')).useObjectsUi.setState({ tab: 'duplicates', duplicatesFor: null }); },
  },
] satisfies CommandDef[];
