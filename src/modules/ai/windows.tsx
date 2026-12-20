/**
 * Fenster von GOTHAM AI.
 * `ai-passage`: Fundstelle eines Zitats im lokalen Dokument. Props siehe `PassageProps` in `actions.ts`; öffnen mit
 * `openPassage(ref)`, damit es je Fundstelle nur ein Fenster gibt. Andere Module (Berichte) öffnen es mit
 * `openWindow('ai-passage', { documentId, documentTitle, version, page, startChar, endChar, quote, verified: true, problem: null, origin: 'evidence' })`.
 */
import { lazy } from 'react';
import { MessageSquareQuote } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  {
    kind: 'ai-passage', width: 560, height: 520, icon: MessageSquareQuote,
    title: (p: { documentTitle?: string | null; page?: number | null }) => `${tr('Fundstelle', 'Source location')}${p?.documentTitle ? `: ${p.documentTitle}` : ''}${p?.page != null ? ` · ${tr('S.', 'p.')} ${p.page}` : ''}`,
    Component: lazy(() => import('./PassageWindow')),
  },
] satisfies WindowDef[];
