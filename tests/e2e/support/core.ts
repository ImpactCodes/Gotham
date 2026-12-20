/** Zugang der Tests zur eigenen Dev-Brücke: direkt aus Node (ohne Browser) über `node:http`, unabhängig von Proxy-Variablen. */
import http from 'node:http';
import { CORE_URL } from './env.ts';

export interface CoreReply { status: number; body: string }

/** Reicht eine Anfrage unverändert an die Brücke weiter (Pfad und Körper bleiben gleich). */
export function forward(method: string, pathname: string, body: string | Buffer | null, contentType = 'application/json'): Promise<CoreReply> {
  const url = new URL(pathname, CORE_URL);
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method,
      headers: body == null ? {} : { 'content-type': contentType, 'content-length': Buffer.byteLength(body) },
      timeout: 120_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Brücke antwortet nicht: ${method} ${url.href}`)));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

export class CoreCallError extends Error {
  constructor(public code: string, message: string) { super(`${code}: ${message}`); }
}

/** Ein Befehl an den echten Kern, wie ihn die Oberfläche schickt. Wirft bei `{ ok: false }`. */
export async function core<T = any>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await forward('POST', '/rpc', JSON.stringify({ cmd, args }));
  const data = JSON.parse(res.body);
  if (!data.ok) throw new CoreCallError(data.error?.code ?? 'unknown', data.error?.message ?? res.body);
  return data.result as T;
}

/**
 * Setzt die Testdatenbank zwischen zwei Tests auf einen Erststart zurück: alle gespeicherten Einstellungen, Workspaces,
 * eigene Kartenausschnitte, Orte, Ebenen, Kamerawände und Favoriten sowie Testdaten der Recherche (Fälle, Objekte, Dokumente,
 * Berichte). Abgerufene Daten (Meldungen, Ereignisse, Quellenprotokoll) bleiben: Sie stammen aus denselben Proben und werden beim
 * nächsten Abruf ohnehin gleich wieder geschrieben.
 * Einstellungen unter `net.`, `secrets.` und `core.` gehören dem Kern und fehlen seit R2d in `settings.all`; selbst
 * freigegebene Hosts (eigene Feeds) entfernt `net.remove_host`.
 */
export async function resetCore(): Promise<void> {
  const settings = await core<Record<string, unknown>>('settings.all');
  for (const key of Object.keys(settings ?? {})) await core('settings.delete', { key });
  for (const table of ['workspaces', 'map_layouts', 'locations', 'map_layers', 'camera_walls', 'webcam_favorites', 'webcam_sources',
    'case_items', 'notes', 'evidence', 'claims', 'relationships', 'graph_layouts', 'cases', 'entity_properties', 'entities', 'reports',
    'annotations', 'documents'] as const) {
    const rows = await core<{ id: string }[]>('repo.list', { table, limit: 5000 });
    for (const r of rows) await core('repo.delete', { table, id: String(r.id), actor: 'system' });
  }
  const hosts = await core<{ host: string; builtin: boolean }[]>('net.allowed_hosts');
  for (const h of hosts.filter((x) => !x.builtin)) await core('net.remove_host', { host: h.host });
}
