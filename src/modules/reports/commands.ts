/** Befehle der Berichte für die Palette. Die Oberfläche wird erst beim Ausführen geladen. */
import { BookText, FilePlus2 } from 'lucide-react';
import { tr } from '@/core/i18n';
import { openView, toast, useSelection } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Berichte', en: 'Reports' };

export default [
  {
    id: 'reports.open', de: 'Berichte öffnen', en: 'Open reports', icon: BookText, group, keywords: 'bericht report pdf export',
    run: () => openView('reports'),
  },
  {
    id: 'reports.build', de: 'Bericht aus dem aktiven Fall erzeugen', en: 'Create report from the active case', icon: FilePlus2, group, keywords: 'bericht erzeugen fall akte pdf',
    run: async () => {
      const caseId = useSelection.getState().activeCaseId;
      if (!caseId) return void toast('info', tr('Kein Fall aktiv. Bitte zuerst einen Fall öffnen.', 'No active case. Please open a case first.'));
      const s = await import('./state');
      s.useReportsUi.setState({ caseId });
      openView('reports');
      await s.build();
    },
  },
] satisfies CommandDef[];
