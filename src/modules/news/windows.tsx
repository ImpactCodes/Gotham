/**
 * Fenster der Nachrichten.
 * `article`: alle Berichte zu einer Meldung. Props `{ id }` mit der Kennung einer Meldung oder Gruppe; die Kartenebenen
 * `news-*` können stattdessen ihr Kartenobjekt als `{ item }` übergeben.
 */
import { lazy } from 'react';
import { Newspaper, Sparkles } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  { kind: 'article', width: 540, height: 580, icon: Newspaper, title: () => tr('Meldung', 'Report'), Component: lazy(() => import('./ReportDetail')) },
  {
    kind: 'news-ai-setup', width: 460, icon: Sparkles, title: () => tr('GOTHAM AI einrichten', 'Set up GOTHAM AI'),
    Component: lazy(() => import('./ReportDetail').then((m) => ({ default: m.AiSetupWindow }))),
  },
] satisfies WindowDef[];
