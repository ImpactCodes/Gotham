/** Hilfen für Tests von Adaptern und Ebenen. Wird nur aus *.test.ts importiert. */
import type { NetResponse, RpcArgs, RpcCommand, RpcResult } from './contracts';
import { clearQuota } from './quota';
import { clearRegistry, register } from './registry-store';
import { useSources } from './source';
import type { SourceDef } from './types';

export type RpcHandlers = { [K in RpcCommand]?: (args: RpcArgs<K>) => RpcResult<K> | Promise<RpcResult<K>> };

/** Antworten des Rust-Kerns; nicht genannte Befehle verhalten sich wie eine leere Datenbank ohne Schlüssel. */
export function rpcMock(handlers: RpcHandlers = {}) {
  const empty: RpcHandlers = {
    'repo.list': () => [], 'repo.get': () => null, 'secrets.status': () => [], 'settings.all': () => ({}), 'settings.set': () => null,
    'repo.upsert': ({ row }) => row, 'repo.upsert_many': ({ rows }) => ({ count: rows.length }),
    'events.upsert_many': ({ events }) => ({ inserted: events.length, updated: 0, skipped: 0 }), 'events.query': () => [],
    'events.mark_seen': () => ({ seen: 0, ended: 0, reopened: 0 }),
  };
  return async (cmd: RpcCommand, args: unknown): Promise<unknown> => {
    const fn = (handlers[cmd] ?? empty[cmd]) as ((a: unknown) => unknown) | undefined;
    if (!fn) throw new Error(`rpc ${cmd} im Test nicht vorgesehen`);
    return fn(args);
  };
}

export const netResponse = (body: unknown, p: Partial<NetResponse> = {}): NetResponse =>
  ({ status: 200, headers: {}, body, fromCache: false, stale: false, fetchedAt: Date.now(), durationMs: 5, finalUrl: '', redirected: false, ...p });

export const sourceDef = (id: string, p: Partial<SourceDef> = {}): SourceDef => ({
  id, name: id, publisher: id, purpose: { de: id, en: id }, homepage: 'https://example.org', license: 'CC0', attribution: id,
  access: 'free', category: 'geo', intervalSec: 60, test: async () => ({ ok: true, message: 'ok' }), ...p,
});

/** Leert Register, Quellenstatus und Kontingente und trägt die genannten Quellen ein. */
export function resetCore(sources: SourceDef[] = []) {
  clearRegistry();
  clearQuota();
  useSources.setState({ byId: {} });
  register('sources', sources);
}
