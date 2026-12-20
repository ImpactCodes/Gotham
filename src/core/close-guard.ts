/**
 * Speichern vor dem Schließen des Desktop-Fensters (FIX5).
 *
 * Die Hülle (`src-tauri/src/close.rs`) hält das Schließen eines App-Fensters zurück und schickt der Seite das Ereignis
 * `gotham:before-close`. Die Seite führt alle angemeldeten Speicheraufgaben aus (Einstellungen in jedem Fenster, die Sitzung
 * nur im Hauptfenster) und antwortet mit `close_window`; erst dann schließt die Hülle. Antwortet die Seite nicht, schließt die
 * Hülle nach 1,5 s trotzdem. Schließt das Hauptfenster, fragt die Hülle alle App-Fenster, weil mit ihm die App endet.
 *
 * Bewusst nicht über `getCurrentWindow().onCloseRequested`: Das bräuchte `core:event:allow-listen` und
 * `core:window:allow-destroy`; fehlte nur das zweite Recht, ließe sich das Fenster gar nicht mehr schließen.
 */
import { IN_TAURI, shellCall } from './rpc';

/** Ereignis, das die Hülle vor dem Schließen in der Seite auslöst */
export const BEFORE_CLOSE = 'gotham:before-close';
/** Länger wartet die Seite nicht auf ihre Aufgaben; die Hülle gibt ihr insgesamt 1,5 s. */
export const SAVE_BUDGET_MS = 1200;

type Task = () => Promise<unknown> | unknown;
const tasks = new Set<Task>();

/** Meldet eine Aufgabe an, die vor dem Schließen dieses Fensters laufen muss. Rückgabe meldet ab. */
export function beforeClose(task: Task): () => void {
  tasks.add(task);
  return () => { tasks.delete(task); };
}

/**
 * Führt alle angemeldeten Aufgaben aus, höchstens `budgetMs` lang. Fehler einer Aufgabe halten die anderen nicht auf.
 * Liefert, ob alle rechtzeitig fertig wurden.
 */
export async function saveBeforeClose(budgetMs = SAVE_BUDGET_MS): Promise<boolean> {
  const all = Promise.allSettled([...tasks].map(async (task) => task())).then((results) => {
    for (const r of results) if (r.status === 'rejected') console.error('Speichern vor dem Schließen fehlgeschlagen', r.reason);
    return true;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), budgetMs); });
  try {
    return await Promise.race([all, late]);
  } finally {
    clearTimeout(timer);
  }
}

let closing: Promise<void> | null = null;
/** Antwort auf `gotham:before-close`: speichern, dann der Hülle das Schließen erlauben. Mehrfache Anfragen teilen sich einen Lauf. */
export function onBeforeClose(): Promise<void> {
  closing ??= (async () => {
    try {
      const done = await saveBeforeClose();
      if (!done) console.error(`Speichern vor dem Schließen nicht in ${SAVE_BUDGET_MS} ms fertig`);
    } finally {
      try {
        if (IN_TAURI) await shellCall('close_window');
      } catch (e) {
        console.error('Fenster nicht geschlossen', e); // die Hülle schließt nach ihrer Wartezeit selbst
      }
      closing = null;
    }
  })();
  return closing;
}

if (typeof window !== 'undefined') window.addEventListener(BEFORE_CLOSE, () => { void onBeforeClose(); });
