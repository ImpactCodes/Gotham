/**
 * Vite-Server der Ablauftests: dieselbe Konfiguration wie `npm run dev`, aber ohne Dateiüberwachung und ohne HMR.
 * Arbeiten andere gleichzeitig an Dateien, lädt der Server bereits ausgelieferte Module nicht neu (sonst entstehen
 * doppelte Registrierungen und Neuladen mitten im Test). Eigener Cache-Ordner unter `tests/e2e/.out`, damit der gemeinsame
 * Entwicklungsserver auf 1420 seinen Cache behält. Aufruf: `node tests/e2e/support/vite-serve.mjs <port>`.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const port = Number(process.argv[2] ?? 1520);
const server = await createServer({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  cacheDir: path.join(root, 'tests', 'e2e', '.out', 'vite-cache'),
  clearScreen: false,
  logLevel: 'warn',
  server: { port, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
});
await server.listen();
console.log(`vite ${port} bereit (ohne Dateiüberwachung)`);
const stop = async () => { await server.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
