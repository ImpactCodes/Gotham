/**
 * Fenster des Dokumentmoduls.
 * `evidence`: Fundstelle mit Dokument, Version, Seite und markiertem Zeichenbereich. Props
 * `{ documentId, version?, page?, startChar?, endChar? }`; öffnen mit `openWindow('evidence', props)`.
 */
import { lazy } from 'react';
import { FileSearch } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  { kind: 'evidence', width: 620, height: 640, icon: FileSearch, title: () => tr('Fundstelle', 'Passage'), Component: lazy(() => import('./EvidenceWindow')) },
] satisfies WindowDef[];
