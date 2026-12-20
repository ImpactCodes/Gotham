/**
 * Dateiauswahl für den Import (Strg+I, Knopf „Importieren“). Öffnet den Dialog synchron im Tastendruck bzw. Klick, sonst
 * lehnt der Browser ihn ab. Die Liste der Endungen entspricht `ACCEPTED_EXTENSIONS` der Logik; sie steht hier fest, damit
 * der Befehl beim Start nicht die ganze Importlogik laden muss. Unbekannte Endungen weist der Import ohnehin mit Grund ab.
 */
import { openView, useSelection } from '@/core/store';

export const ACCEPT = '.pdf,.docx,.xlsx,.txt,.text,.log,.md,.markdown,.csv,.tsv,.json,.jsonl,.ndjson,.geojson,.png,.jpg,.jpeg,.gif,.webp,.bmp';

/** Öffnet den Dateidialog; ausgewählte Dateien gehen in die Importliste der Ansicht DOCUMENTS. */
export function pickFiles(o: { intoCase?: boolean } = {}) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = ACCEPT;
  input.style.display = 'none';
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.remove();
    if (!files.length) return;
    openView('documents');
    void Promise.all([import('./importer'), import('./state')]).then(([imp, st]) => {
      imp.importFiles(files, { caseId: o.intoCase ? useSelection.getState().activeCaseId : null });
      st.useDocsUi.setState({ queueOpen: true });
    });
  }, { once: true });
  input.addEventListener('cancel', () => input.remove(), { once: true });
  document.body.append(input);
  input.click();
}
