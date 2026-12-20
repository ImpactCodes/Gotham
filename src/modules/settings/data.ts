/** Lesende Abfragen der Einstellungsseiten an den Kern. Der Hook selbst liegt beim Quellenmanager, beide Module nutzen ihn. */
import { rpc } from '@/core/rpc';

export { errorText, useLoad, type Loaded } from '@/modules/datasources/load';

export const systemInfo = () => rpc('system.info', {});
export const tableStats = () => rpc('system.stats', {});
export const coreLogs = (limit = 400) => rpc('system.logs', { limit });
