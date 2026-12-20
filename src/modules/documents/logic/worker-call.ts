import { abortError } from './errors';

/** Lässt höchstens `limit` Aufgaben gleichzeitig laufen; Wartende können abgebrochen werden. */
export function createQueue(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw abortError();
    if (running >= limit) {
      await new Promise<void>((resolve, reject) => {
        const start = () => { signal?.removeEventListener('abort', cancel); resolve(); };
        const cancel = () => { waiting.splice(waiting.indexOf(start), 1); reject(abortError()); };
        waiting.push(start);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    } else running++;
    try { return await task(); } finally {
      const next = waiting.shift();
      if (next) next(); else running--; // der Platz geht direkt an den Nächsten über
    }
  };
}

/** Führt einen Auftrag in einem eigenen Worker aus und beendet ihn danach, bei Fehler und bei Abbruch. */
export function callWorker<Out>(worker: Worker, message: unknown, transfer: Transferable[], signal: AbortSignal | undefined,
  onMessage: (data: Out, finish: { resolve(value: any): void; reject(e: unknown): void }) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const end = () => { signal?.removeEventListener('abort', cancel); worker.terminate(); };
    const finish = { resolve: (value: unknown) => { end(); resolve(value); }, reject: (e: unknown) => { end(); reject(e); } };
    const cancel = () => finish.reject(abortError());
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (e: MessageEvent<Out>) => onMessage(e.data, finish);
    worker.onerror = (e) => finish.reject(new Error(e.message || 'Worker konnte nicht gestartet werden'));
    worker.onmessageerror = () => finish.reject(new Error('Nachricht des Workers nicht lesbar'));
    worker.postMessage(message, transfer);
  });
}
