/**
 * Feste Werte der Ablauftests. Gilt für `playwright.config.ts` und die Tests selbst (auch in den Worker-Prozessen).
 * Alles ist über Umgebungsvariablen änderbar, damit die Suite unter Windows (`npm run test:e2e`) und in der Linux-Cloud
 * ohne Sonderwege läuft.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Projektwurzel (zwei Ebenen über `tests/e2e/support`). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const E2E_DIR = path.join(ROOT, 'tests', 'e2e');
export const FIXTURES = path.join(E2E_DIR, 'fixtures');
export const SAMPLES = path.join(ROOT, 'docs', 'research', 'samples');
/** Belegbilder für das Testprotokoll (`T1-<motiv>-<breite>.png`). */
export const SHOTS = path.join(ROOT, 'docs', 'screenshots', 'nacht');
/** Ausgaben des Laufs (Fehlerbilder, Bericht); steht in `tests/e2e/.gitignore`. */
export const OUT = path.join(E2E_DIR, '.out');

const port = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 && v < 65536 ? v : fallback;
};

/** Eigener Vite-Server der Suite (1420 gehört dem gemeinsamen Entwicklungsserver; 1520 ist der Testport der Abnahme). */
export const VITE_PORT = port('GOTHAM_E2E_VITE_PORT', 1520);
/** Eigene Dev-Brücke der Suite (1421 gehört der gemeinsamen Brücke mit `.devdata`). */
export const CORE_PORT = port('GOTHAM_E2E_CORE_PORT', 1521);
export const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;
export const CORE_URL = `http://127.0.0.1:${CORE_PORT}`;
/** Adresse, die die Oberfläche im Browser fest anspricht (`src/core/rpc.ts`, `DEV_BRIDGE`). Die Tests leiten sie auf `CORE_URL` um. */
export const APP_CORE = 'http://127.0.0.1:1421';

/**
 * Startbefehl der Brücke. Standard baut und startet sie mit Cargo; in der Cloud zeigt die Variable auf die fertige Binärdatei.
 * Unter Windows besser eine Kopie von `target\debug\gotham-dev.exe` außerhalb von `target` starten: Die laufende EXE ist gesperrt,
 * und ein gleichzeitiger `cargo build` könnte sie sonst nicht ersetzen.
 */
export const CORE_CMD = process.env.GOTHAM_E2E_CORE_CMD?.trim() || 'cargo run -p gotham-dev';
