/**
 * Schnellaktionen (Anforderung 23.3) nach den Beispielen aus 23.7. Fragen füllen nur die Eingabe; Dokumentaufgaben öffnen
 * den Umfangsdialog. Aktionen, die einen Fall oder Dokumente brauchen, sind ohne sie gesperrt und nennen den Grund.
 */
import { BookText, Camera, CloudRain, FileSearch, FileStack, FolderSearch, GitCompare, Globe2, ListTree, ScanText, ShieldQuestion } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { QuickAction } from './Composer';
import { useAiUi, type ContextChip, type TaskKind } from './state';

const task = (task: TaskKind, docs: ContextChip[]) => () =>
  useAiUi.setState({ scope: { kind: 'task', task, documents: docs.map((d) => ({ id: d.id, label: d.label })) } });

export function quickActions(chips: ContextChip[]): QuickAction[] {
  const docs = chips.filter((c) => c.kind === 'document');
  const hasCase = chips.some((c) => c.kind === 'case');
  const needCase = hasCase ? undefined : tr('Braucht einen aktiven Fall im Kontext.', 'Needs an active case in the context.');
  const needDoc = docs.length ? undefined : tr('Braucht mindestens ein ausgewähltes Dokument.', 'Needs at least one selected document.');
  const needTwo = docs.length >= 2 ? undefined : tr('Braucht zwei ausgewählte Dokumente.', 'Needs two selected documents.');
  return [
    { id: 'news', icon: Globe2, label: tr('Nachrichtenlage 6 h', 'News situation 6 h'), prompt: tr('Fasse die internationale Nachrichtenlage der vergangenen sechs Stunden zusammen.', 'Summarise the international news situation of the past six hours.') },
    { id: 'sh', icon: ListTree, label: tr('Ereignisse 24 h Schleswig-Holstein', 'Events 24 h Schleswig-Holstein'), prompt: tr('Zeige mir alle wichtigen Ereignisse der letzten 24 Stunden in Schleswig-Holstein.', 'Show me all important events of the last 24 hours in Schleswig-Holstein.') },
    { id: 'weather', icon: CloudRain, label: tr('Warnungen und Pegel Norddeutschland', 'Warnings and gauges northern Germany'), prompt: tr('Zeige mir die aktuellen Wetterwarnungen und Wasserstände in Norddeutschland.', 'Show me the current weather warnings and water levels in northern Germany.') },
    { id: 'cams', icon: Camera, label: tr('Webcams im Raum Hamburg', 'Webcams around Hamburg'), prompt: tr('Öffne öffentliche Webcams im Raum Hamburg.', 'Open public webcams around Hamburg.') },
    { id: 'unsourced', icon: ShieldQuestion, label: tr('Unbelegte Aussagen im Fall', 'Unsourced statements in the case'), prompt: tr('Welche Aussagen besitzen noch keinen ausreichenden Quellenbeleg?', 'Which statements do not yet have sufficient evidence?'), disabledReason: needCase },
    { id: 'orgs', icon: FolderSearch, label: tr('Gemeinsam erwähnte Organisationen', 'Organisations mentioned together'), prompt: tr('Welche Organisationen werden in diesen Dokumenten gemeinsam erwähnt?', 'Which organisations are mentioned together in these documents?'), disabledReason: needDoc },
    { id: 'compare', icon: GitCompare, label: tr('Zwei Berichte vergleichen', 'Compare two reports'), prompt: tr('Vergleiche diese beiden Rechercheberichte.', 'Compare these two research reports.'), disabledReason: needTwo },
    { id: 'report', icon: BookText, label: tr('PDF-Bericht aus dem Fall', 'PDF report from the case'), prompt: tr('Erstelle aus meiner aktuellen Rechercheakte einen PDF-Bericht.', 'Create a PDF report from my current case file.'), disabledReason: needCase },
    { id: 'extract', icon: ScanText, label: tr('Objekte und Fakten extrahieren', 'Extract objects and facts'), run: task('extract', docs), disabledReason: needDoc },
    { id: 'contradictions', icon: FileStack, label: tr('Widersprüche prüfen', 'Check contradictions'), run: task('contradictions', docs), disabledReason: needTwo },
    { id: 'summary', icon: FileSearch, label: tr('Dokument zusammenfassen', 'Summarise document'), run: task('summary', docs), disabledReason: needDoc },
  ];
}
