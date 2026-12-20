/**
 * Zustand des Berichtsgenerators außerhalb der Komponenten: gewählter Fall, Optionen, aktuelles Berichtsmodell, ausgeblendete
 * Abschnitte. Aufbau, Ausgabe und Speicherung hält die Logik (`@/modules/reports/logic`).
 *
 * Ausgeblendete Abschnitte gelten für Vorschau und die Dokumentformate (PDF, HTML, Markdown). Datenformate (JSON, CSV,
 * GeoJSON, GraphML) bleiben vollständig; JSON muss alle 15 Abschnitte enthalten, damit es wieder einlesbar ist.
 * Titelblatt, Unsicherheiten und Quellenverzeichnis lassen sich nicht ausblenden: Ohne sie verlören Fußnoten ihr Ziel und
 * unbelegte Aussagen ihren Sammelort.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { toast, toastError } from '@/core/store';
import { buildReport, CaseNotFound, exportReport, loadReport, saveReport, type ReportFormat, type ReportModel, type SectionId } from './logic';

export const LOCKED: ReadonlySet<SectionId> = new Set<SectionId>(['title', 'uncertainties', 'bibliography']);
/** Formate, auf die das Ausblenden von Abschnitten wirkt */
export const DOCUMENT_FORMATS: ReadonlySet<ReportFormat> = new Set<ReportFormat>(['pdf', 'html', 'markdown']);

interface ReportsUi {
  caseId: string | null;
  includeProposed: boolean;
  includeAi: boolean;
  author: string | null;
  model: ReportModel | null;
  /** Stand der gespeicherten Fassung; null = seit dem Erzeugen nicht gespeichert */
  savedAt: number | null;
  hidden: SectionId[];
  status: 'idle' | 'building' | 'loading' | 'saving' | 'exporting';
  error: string | null;
  /** Abschnitt, zu dem die Vorschau springen soll */
  jump: { id: string; tick: number } | null;
}

export const useReportsUi = create<ReportsUi>(() => ({
  caseId: null, includeProposed: false, includeAi: false, author: null, model: null, savedAt: null, hidden: [], status: 'idle', error: null, jump: null,
}));

export const toggleSection = (id: SectionId) => {
  if (LOCKED.has(id)) return;
  useReportsUi.setState((s) => ({ hidden: s.hidden.includes(id) ? s.hidden.filter((x) => x !== id) : [...s.hidden, id] }));
};
export const jumpTo = (id: string) => useReportsUi.setState((s) => ({ jump: { id, tick: (s.jump?.tick ?? 0) + 1 } }));

export async function build(): Promise<void> {
  const { caseId, includeProposed, includeAi, author } = useReportsUi.getState();
  if (!caseId) return;
  useReportsUi.setState({ status: 'building', error: null });
  try {
    const model = await buildReport(caseId, { includeProposed, includeAi, author: (author ?? getSetting('reports.author')) || undefined });
    useReportsUi.setState({ model, savedAt: null, hidden: [], status: 'idle' });
  } catch (e) {
    const msg = e instanceof CaseNotFound ? tr('Der Fall existiert nicht mehr.', 'The case no longer exists.') : e instanceof Error ? e.message : String(e);
    useReportsUi.setState({ status: 'idle', error: msg });
  }
}

export async function open(id: string): Promise<void> {
  useReportsUi.setState({ status: 'loading', error: null });
  try {
    const model = await loadReport(id);
    if (!model) {
      useReportsUi.setState({ status: 'idle', error: tr('Der Bericht existiert nicht mehr.', 'The report no longer exists.') });
      return;
    }
    useReportsUi.setState({ model, caseId: model.caseId, savedAt: model.createdAt, hidden: [], status: 'idle', includeProposed: model.options.includeProposed, includeAi: model.options.includeAi });
  } catch (e) {
    useReportsUi.setState({ status: 'idle', error: tr(`Bericht nicht lesbar: ${e instanceof Error ? e.message : String(e)}`, `Report not readable: ${e instanceof Error ? e.message : String(e)}`) });
  }
}

export async function save(): Promise<void> {
  const { model } = useReportsUi.getState();
  if (!model) return;
  useReportsUi.setState({ status: 'saving' });
  try {
    const saved = await saveReport(model);
    useReportsUi.setState({ model: saved, savedAt: Date.now(), status: 'idle' });
    toast('ok', model.id ? tr('Neue Fassung des Berichts gespeichert.', 'New version of the report saved.') : tr('Bericht gespeichert und in der Akte abgelegt.', 'Report saved and filed in the case.'));
  } catch (e) {
    useReportsUi.setState({ status: 'idle' });
    toastError(tr('Bericht nicht gespeichert', 'Report not saved'), e);
  }
}

/** Modell für ein Format: Dokumentformate ohne ausgeblendete Abschnitte, Datenformate vollständig */
export function modelFor(model: ReportModel, format: ReportFormat, hidden: SectionId[]): ReportModel {
  if (!DOCUMENT_FORMATS.has(format) || !hidden.length) return model;
  return { ...model, sections: model.sections.filter((s) => LOCKED.has(s.id) || !hidden.includes(s.id)) };
}

export async function exportAs(format: ReportFormat): Promise<void> {
  const { model, hidden } = useReportsUi.getState();
  if (!model) return void toast('info', tr('Zuerst einen Bericht erzeugen oder öffnen.', 'Create or open a report first.'));
  useReportsUi.setState({ status: 'exporting' });
  try {
    await exportReport(modelFor(model, format, hidden), format);
  } catch (e) {
    toastError(tr('Export fehlgeschlagen', 'Export failed'), e);
  } finally {
    useReportsUi.setState({ status: 'idle' });
  }
}
