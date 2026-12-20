import { runCompute, type Job, type JobResult } from './compute';
import type { Coords } from './layouts';

export type WorkerReply =
  | { type: 'progress'; done: number; total: number; at: Coords }
  | { type: 'result'; result: JobResult<Job> }
  | { type: 'error'; message: string };

const post = (m: WorkerReply) => self.postMessage(m);

self.onmessage = (e: MessageEvent<Job>) => {
  try {
    post({ type: 'result', result: runCompute(e.data, (done, total, at) => post({ type: 'progress', done, total, at })) });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
