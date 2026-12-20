/** Wählt genau ein führendes Fenster. Nur dort laufen Hintergrunddienste (Feeds, Watchlists, Sicherungen). */
import { create } from 'zustand';

type Start = () => () => void;
const tasks = new Map<Start, (() => void) | null>();

export const useLeader = create<{ leader: boolean }>(() => ({ leader: false }));
export const isLeader = () => useLeader.getState().leader;

let requested = false;

function startTask(task: Start) {
  try {
    tasks.set(task, task());
  } catch (e) {
    console.error('Hintergrunddienst nicht gestartet', e);
  }
}

function becomeLeader() {
  useLeader.setState({ leader: true });
  for (const [task, stop] of tasks) if (!stop) startTask(task);
}

function requestLeadership() {
  if (requested) return;
  requested = true;
  if (typeof navigator === 'undefined' || !navigator.locks) return becomeLeader();
  // Die Sperre bleibt bis zum Schließen des Fensters bestehen; danach rückt ein wartendes Fenster nach.
  navigator.locks
    .request('gotham-leader', () => { becomeLeader(); return new Promise<never>(() => {}); })
    .catch((e) => { requested = false; console.error('Führendes Fenster nicht bestimmbar', e); });
}

/** Startet `task`, sobald dieses Fenster führt. Rückgabe stoppt ihn wieder. */
export function whenLeader(task: Start): () => void {
  tasks.set(task, null);
  if (isLeader()) startTask(task);
  else requestLeadership();
  return () => {
    tasks.get(task)?.();
    tasks.delete(task);
  };
}
