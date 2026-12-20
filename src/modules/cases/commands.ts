/** Befehle der Fallverwaltung für Palette und Kürzel. Die Funktionen werden erst beim Ausführen geladen. */
import { FolderOpen, FolderPlus, Upload } from 'lucide-react';
import { bus } from '@/core/bus';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Fälle', en: 'Cases' };

export default [
  {
    // Strg+N: Ansicht öffnen und den Dialog „Neuer Fall“ zeigen
    id: 'case.new', de: 'Neuen Fall anlegen', en: 'Create new case', icon: FolderPlus, group, keywords: 'fall akte recherche case new neu', shortcut: 'case.new',
    run: async () => { openView('cases'); (await import('./state')).requestNewCase(); },
  },
  { id: 'case.list', de: 'Fälle öffnen', en: 'Open cases', icon: FolderOpen, group, keywords: 'fall akte liste archiv cases', run: () => openView('cases') },
  {
    id: 'case.restore', de: 'Fall aus Archivdatei wiederherstellen', en: 'Restore case from archive file', icon: Upload, group, keywords: 'sicherung backup import wiederherstellen restore',
    run: async () => { openView('cases'); (await import('./state')).showDialog({ kind: 'restore' }); },
  },
  {
    id: 'case.panel', de: 'Aktiven Fall im Dashboard zeigen', en: 'Show active case on the dashboard', icon: FolderOpen, group, keywords: 'panel fall aktiv dashboard',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'case' }); },
  },
] satisfies CommandDef[];
