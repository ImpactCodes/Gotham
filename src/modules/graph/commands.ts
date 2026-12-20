/** Befehle des Graphen für die Palette. Funktionen werden erst beim Ausführen geladen. */
import { FolderOpen, Layers, Plus, Waypoints } from 'lucide-react';
import { tr } from '@/core/i18n';
import { openView, toast, useSelection } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Graph', en: 'Graph' };

export default [
  { id: 'graph.open', de: 'Graph öffnen', en: 'Open graph', icon: Waypoints, group, keywords: 'graph beziehungen netzwerk relationship', run: () => openView('graph') },
  {
    id: 'graph.add', de: 'Graph: Objekte hinzufügen', en: 'Graph: add objects', icon: Plus, group, keywords: 'graph objekt hinzufügen suchen',
    run: async () => { openView('graph'); (await import('./state')).useGraphUi.setState({ dialog: { kind: 'add' } }); },
  },
  {
    id: 'graph.case', de: 'Graph: aktiven Fall laden', en: 'Graph: load active case', icon: Layers, group, keywords: 'graph fall case',
    run: async () => {
      const caseId = useSelection.getState().activeCaseId;
      if (!caseId) return void toast('info', tr('Kein Fall aktiv.', 'No case active.'));
      openView('graph');
      await (await import('./actions')).loadCase(caseId);
    },
  },
  {
    id: 'graph.views', de: 'Graph: gespeicherte Ansichten', en: 'Graph: saved views', icon: FolderOpen, group, keywords: 'graph ansicht gespeichert layout',
    run: async () => { openView('graph'); (await import('./state')).useGraphUi.setState({ dialog: { kind: 'open' } }); },
  },
] satisfies CommandDef[];
