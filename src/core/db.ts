import type { ListQuery, Row, TableName, Where } from './contracts';
import { bus } from './bus';
import { rpc } from './rpc';

type Actor = 'user' | 'ai' | 'system';
interface WriteOptions { actor?: Actor; group?: string }

/** Dünne Hülle um repo.*; meldet Änderungen auf dem Bus. */
export const db = {
  list: <T = Row>(table: TableName, q: Omit<ListQuery, 'table'> = {}) => rpc('repo.list', { table, ...q }) as Promise<T[]>,
  count: (table: TableName, where?: Where[]) => rpc('repo.count', { table, where }),
  get: <T = Row>(table: TableName, id: string) => rpc('repo.get', { table, id }) as Promise<T | null>,

  async save<T = Row>(table: TableName, row: Row, opts: WriteOptions = {}): Promise<T> {
    const saved = await rpc('repo.upsert', { table, row, ...opts });
    bus.emit('data:changed', { table, id: saved.id });
    return saved as T;
  },
  async saveMany(table: TableName, rows: Row[], opts: WriteOptions = {}): Promise<number> {
    const r = await rpc('repo.upsert_many', { table, rows, ...opts });
    bus.emit('data:changed', { table });
    return r.count;
  },
  async remove(table: TableName, id: string, group?: string): Promise<void> {
    await rpc('repo.delete', { table, id, group });
    bus.emit('data:changed', { table, id });
  },
};
