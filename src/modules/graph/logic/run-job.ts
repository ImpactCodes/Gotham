import type { Job, JobResult, Progress } from './compute';
import type { WorkerReply } from './compute.worker';

export interface RunOptions { signal?: AbortSignal; onProgress?: Progress }

const abortError = () => new DOMException('Berechnung abgebrochen', 'AbortError');

/** Rechnet in einem eigenen Worker; Abbruch beendet ihn sofort. Ohne Worker (Tests) läuft derselbe Code direkt. */
export async function runJob<J extends Job>(job: J, { signal, onProgress }: RunOptions = {}): Promise<JobResult<J>> {
  if (signal?.aborted) throw abortError();
  if (typeof Worker === 'undefined') {
    const { runCompute } = await import('./compute');
    if (signal?.aborted) throw abortError();
    return runCompute(job, onProgress);
  }
  const worker = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module', name: 'graph-compute' });
  const onAbort = new AbortController();
  try {
    return await new Promise<JobResult<J>>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(abortError()), { signal: onAbort.signal });
      worker.onerror = (e) => reject(new Error(`Graph-Worker: ${e.message || 'konnte nicht geladen werden'}`));
      worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        if (data.type === 'progress') onProgress?.(data.done, data.total, data.at);
        else if (data.type === 'error') reject(new Error(data.message));
        else resolve(data.result as JobResult<J>);
      };
      worker.postMessage(job);
    });
  } finally {
    onAbort.abort();
    worker.terminate();
  }
}
