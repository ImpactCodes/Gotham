/**
 * Eigene Konfiguration für Live-Tests gegen die echte Dev-Brücke (127.0.0.1:1421) und die echte Claude-API.
 * Läuft nie in normalen Testläufen: `vite.config.ts` nimmt nur `tests/unit/**` und `src/**` auf, und jeder Live-Test
 * prüft zusätzlich `GOTHAM_LIVE_AI` (`1` = alle Schritte, kostenpflichtig; `preflight` = ohne jede Anfrage an Anthropic).
 *
 *   GOTHAM_LIVE_AI=preflight npx vitest run --config tests/live/vitest.live.config.ts
 *   GOTHAM_LIVE_AI=1 GOTHAM_LIVE_OUT=<Datei.json> npx vitest run --config tests/live/vitest.live.config.ts
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root,
  resolve: { alias: { '@': fileURLToPath(new URL('../../src', import.meta.url)) } },
  test: {
    // Node statt jsdom: echtes `fetch` mit echtem `AbortSignal` (Abbruch über die Brücke), weniger Arbeitsspeicher
    environment: 'node',
    include: ['tests/live/**/*.live.test.ts'],
    fileParallelism: false,
    sequence: { concurrent: false, shuffle: false },
    testTimeout: 240_000,
    hookTimeout: 180_000,
    // keine Wiederholung: jeder Schritt kostet echtes Geld
    retry: 0,
    bail: 0,
  },
});
