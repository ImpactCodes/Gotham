/** Befehle des Dokumentmoduls für Palette und Kürzel. Strg+I öffnet den Dateidialog direkt im Tastendruck. */
import { FileSearch, FileText, FileUp, GitCompareArrows } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { pickFiles } from './pick';

const group = { de: 'Dokumente', en: 'Documents' };

export default [
  { id: 'documents.import', de: 'Dokumente importieren', en: 'Import documents', icon: FileUp, group, shortcut: 'data.import', keywords: 'import datei pdf docx xlsx csv json hochladen upload', run: () => pickFiles() },
  { id: 'documents.open', de: 'Dokumente öffnen', en: 'Open documents', icon: FileText, group, keywords: 'dokumente documents ablage', run: () => openView('documents') },
  {
    id: 'documents.fulltext', de: 'Volltextsuche in Dokumenten', en: 'Full-text search in documents', icon: FileSearch, group, keywords: 'volltext suche text fundstelle',
    run: async () => { openView('documents'); (await import('./state')).useDocsUi.setState((s) => ({ focusTick: s.focusTick + 1 })); },
  },
  {
    id: 'documents.compare', de: 'Dokumente oder Versionen vergleichen', en: 'Compare documents or versions', icon: GitCompareArrows, group, keywords: 'vergleich diff version unterschied',
    run: async () => { openView('documents'); (await import('./state')).useDocsUi.setState({ tab: 'compare' }); },
  },
] satisfies CommandDef[];
