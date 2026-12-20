/**
 * Ablauftests der Oberfläche (Paket T1). Start: `npm run test:e2e` (Windows und Linux gleich).
 *
 * Die Suite startet zwei eigene Server und beendet sie am Ende wieder:
 * - Dev-Brücke `gotham-dev` (echter Rust-Kern) auf `GOTHAM_E2E_CORE_PORT` (1521) mit leerer Datenbank in einem temporären Ordner.
 *   Startbefehl: `GOTHAM_E2E_CORE_CMD`, Standard `cargo run -p gotham-dev` (baut beim ersten Mal, das dauert). Unter Windows besser
 *   eine Kopie der fertigen `gotham-dev.exe` außerhalb von `target` angeben (siehe `tests/e2e/support/env.ts`).
 * - Vite auf `GOTHAM_E2E_VITE_PORT` (1520). Die Seite spricht fest 127.0.0.1:1421 an; die Tests leiten das auf die eigene Brücke um.
 * Projekte: 1366×768 und 1920×1080 für alle Abläufe; 2560×1440, 3840×2160 und 3840×2160 mit Skalierung 2 nur für die Abnahme
 * (`06-abnahme.spec.ts`). Nur eine Auflösung: `npx playwright test --project=1920x1080`.
 * Externe Abrufe beantworten die Tests aus `docs/research/samples` und `tests/e2e/fixtures` (siehe `tests/e2e/support`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, defineConfig } from '@playwright/test';
import { BASE_URL, CORE_CMD, CORE_PORT, CORE_URL, OUT, VITE_PORT } from './tests/e2e/support/env.ts';

/** Datenordner der Brücke: je Lauf neu. Worker erben ihn über die Umgebung, statt einen eigenen anzulegen. */
function dataDir(): string {
  const given = process.env.GOTHAM_E2E_DATA_DIR;
  if (given) return given;
  const base = os.tmpdir();
  // Reste früherer Läufe wegräumen (unter Windows hält die beendete Brücke die Datei manchmal noch bis zum nächsten Lauf)
  for (const name of safeList(base)) {
    if (!name.startsWith('gotham-e2e-')) continue;
    const dir = path.join(base, name);
    try {
      if (Date.now() - fs.statSync(dir).mtimeMs > 6 * 3600_000) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* belegt oder schon weg */ }
  }
  const dir = fs.mkdtempSync(path.join(base, 'gotham-e2e-'));
  process.env.GOTHAM_E2E_DATA_DIR = dir;
  return dir;
}
function safeList(dir: string): string[] {
  try { return fs.readdirSync(dir); } catch { return []; }
}

/**
 * Browser: der zu @playwright/test passende Chromium (`npx playwright install chromium`). Fehlt er, aber es gibt einen
 * vorinstallierten unter PLAYWRIGHT_BROWSERS_PATH (Cloud-Umgebung), wird dieser benutzt. `GOTHAM_E2E_CHROMIUM` setzt den Pfad fest.
 * Am Windows-PC ohne Playwright-Chromium läuft die Suite mit dem installierten Microsoft Edge (Kanal `msedge`, Chromium-Engine wie WebView2).
 */
function browser(): { executablePath?: string; channel?: string } {
  const fixed = process.env.GOTHAM_E2E_CHROMIUM?.trim();
  if (fixed) return fixed === 'msedge' ? { channel: 'msedge' } : { executablePath: fixed };
  try { if (fs.existsSync(chromium.executablePath())) return {}; } catch { /* nicht installiert */ }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (root) {
    for (const name of ['chromium_headless_shell', 'chromium']) {
      const file = path.join(root, name);
      try { if (fs.statSync(file).isFile()) return { executablePath: file }; } catch { /* nächster */ }
    }
  }
  return process.platform === 'win32' ? { channel: 'msedge' } : {};
}
const BROWSER = browser();

const DATA_DIR = dataDir();

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: path.join(OUT, 'results'),
  // Eine Brücke, eine Datenbank: Die Abläufe ändern Sitzung und Einstellungen und laufen deshalb nacheinander.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  globalTeardown: './tests/e2e/support/teardown.ts',
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(OUT, 'report.json') }],
    ['html', { outputFolder: path.join(OUT, 'report'), open: 'never' }],
  ],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    deviceScaleFactor: 1,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    ...(BROWSER.channel ? { channel: BROWSER.channel } : {}),
    launchOptions: {
      executablePath: BROWSER.executablePath,
      args: [
        // WebGL der Karte ohne Grafikkarte (NACHT-REGELN): Software-Rendering über SwiftShader
        '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
        // Kein Weg ins echte Netz, auch nicht für Vorab-Verbindungen des Browsers: Fremde Hosts beantworten die Tests selbst
        // (tests/e2e/support/fixtures.ts). Ein toter Proxy fängt alles ab, was an der Umleitung vorbeiginge. Direkt geht nur der
        // eigene Vite-Server; `<-loopback>` hebt die eingebaute Ausnahme für 127.0.0.1 auf. Sonst erreichten Anfragen, die beim
        // Neuladen an der Umleitung vorbeigehen (Speichern bei `pagehide`), die geteilte Dev-Brücke 1421 des Nutzers (am 19.12. so geschehen).
        '--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=<-loopback>;127.0.0.1:${VITE_PORT};localhost:${VITE_PORT}`,
      ],
    },
  },
  projects: [
    { name: '1366x768', use: { viewport: { width: 1366, height: 768 } } },
    { name: '1920x1080', use: { viewport: { width: 1920, height: 1080 } } },
    // Abschnitt 38 verlangt auch 2560×1440 und 3840×2160; dort läuft nur die Abnahme (06), mit Skalierung 1 wie ein Monitor bei 100 %.
    { name: '2560x1440', testMatch: /06-abnahme\.spec\.ts$/, use: { viewport: { width: 2560, height: 1440 } } },
    { name: '3840x2160', testMatch: /06-abnahme\.spec\.ts$/, use: { viewport: { width: 3840, height: 2160 } } },
    // 4K-Monitor mit 200 % Windows-Skalierung: 1920×1080 CSS-Pixel, Bild 3840×2160
    { name: '3840x2160@2', testMatch: /06-abnahme\.spec\.ts$/, use: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 } },
  ],
  webServer: [
    {
      name: 'gotham-dev',
      command: CORE_CMD,
      url: `${CORE_URL}/health`,
      env: { GOTHAM_DATA_DIR: DATA_DIR, GOTHAM_DEV_PORT: String(CORE_PORT) },
      // Nie eine fremde Brücke übernehmen: Die Suite braucht ihre leere Datenbank.
      reuseExistingServer: false,
      timeout: 15 * 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'vite',
      // ohne Dateiüberwachung und HMR (tests/e2e/support/vite-serve.mjs): gleichzeitige Arbeiten anderer laden nichts nach
      command: `node tests/e2e/support/vite-serve.mjs ${VITE_PORT}`,
      url: BASE_URL,
      // Ein schon laufender Vite auf diesem Port (z. B. von einem abgebrochenen Lauf) liefert dieselben Dateien aus.
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
