import { diffPages, type DiffUnit, type TextDiff } from './diff-core';

export interface DiffRequest { before: string[]; after: string[]; unit: DiffUnit }
export type DiffReply = { diff: TextDiff } | { error: string };

addEventListener('message', ({ data }: MessageEvent<DiffRequest>) => {
  let reply: DiffReply;
  try { reply = { diff: diffPages(data.before, data.after, data.unit) }; } catch (e) { reply = { error: String(e) }; }
  postMessage(reply);
});
