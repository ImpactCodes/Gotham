/** Nach dem Lauf: temporären Datenordner der Brücke entfernen (unter Windows kann er noch belegt sein; dann räumt der nächste Lauf auf). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default async function teardown(): Promise<void> {
  const dir = process.env.GOTHAM_E2E_DATA_DIR;
  if (!dir || !path.basename(dir).startsWith('gotham-e2e-') || path.dirname(dir) !== os.tmpdir()) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* belegt: der nächste Lauf räumt auf */ }
}
