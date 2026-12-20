/**
 * Wiederverwendung unveränderter Ergebnisse (Anforderung 23.8) in `ai_cache` (Primärschlüssel `key`). Der Schlüssel enthält
 * Aufgabe, Fassung der Aufgabe und einen Hash des gesendeten Inhalts; ändert sich das Dokument, passt er nicht mehr.
 */
import type { Row } from '@/core/contracts';
import { rpc } from '@/core/rpc';

export interface CacheEntry<T> { key: string; kind: string; model: string; value: T; createdAt: number }

export async function cacheGet<T>(key: string): Promise<CacheEntry<T> | null> {
  const row: Row | null = await rpc('repo.get', { table: 'ai_cache', id: key });
  if (!row || row.result_json == null || typeof row.result_json !== 'object') return null;
  return { key, kind: String(row.kind), model: String(row.model), value: row.result_json as T, createdAt: Number(row.created_at) || 0 };
}

export const cacheHas = async (key: string): Promise<boolean> => (await cacheGet(key)) != null;

export async function cachePut<T>(key: string, kind: string, model: string, value: T): Promise<void> {
  await rpc('repo.upsert', { table: 'ai_cache', actor: 'system', row: { key, kind, model, result_json: value as unknown, created_at: Date.now() } });
}

export async function cacheDelete(key: string): Promise<void> {
  await rpc('repo.delete', { table: 'ai_cache', id: key, actor: 'system' });
}
