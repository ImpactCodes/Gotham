/**
 * Gemeinsame Testumgebung der Ablauftests: Umleitungen, Protokolle und Hilfen für die echte Oberfläche.
 *
 * - Anfragen der Seite an 127.0.0.1:1421 (fest in `src/core/rpc.ts`) gehen über Node an die eigene Brücke der Suite.
 *   `net.fetch` beantwortet die Umleitung aus Proben (`net-samples.ts`), alle anderen Befehle erreichen unverändert den echten Kern.
 * - Fremde Hosts lädt der Browser nie: Streams, Bilder und YouTube kommen aus `tests/e2e/fixtures`, alles andere scheitert
 *   wie ohne Netz (`connectionfailed`). So verhält sich die Suite in der Cloud und am PC gleich.
 * - Vor jedem Test wird die Testdatenbank auf einen Erststart zurückgesetzt (`resetCore`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect, type BrowserContext, type ConsoleMessage, type Page, type Route } from '@playwright/test';
import { core, forward, resetCore } from './core.ts';
import { APP_CORE, BASE_URL, FIXTURES, OUT, SHOTS, VITE_PORT } from './env.ts';
import { answerNetFetch, networkError, sampleFor, type RpcAnswer } from './net-samples.ts';

export interface NetCall { url: string; sourceId?: string; sample: string | null; at: number }
export interface PageError { page: string; text: string }

/** Steuerung und Protokoll je Test. */
export interface Harness {
  /** Alle `net.fetch`-Aufrufe der Oberfläche mit der Probe, aus der sie beantwortet wurden (null = Netzfehler). */
  net: NetCall[];
  /** Alle übrigen RPC-Befehle (nur Name), in Reihenfolge. */
  rpc: string[];
  /** Adressen, die der Browser als neue Seite öffnen wollte (`openExternal` → `window.open`). */
  navigations: string[];
  /** Fremde Hosts, die der Browser direkt laden wollte, mit der Antwort der Umleitung. */
  external: { url: string; method: string; type: string; answer: string }[];
  /** Konsolenfehler und Seitenfehler aller Seiten des Kontexts. */
  errors: PageError[];
  /** Schalter, die ein Test während des Ablaufs umlegen kann. */
  switches: {
    /** Kern nicht erreichbar: Anfragen an 1421 scheitern wie bei beendeter Brücke. */
    coreDown: boolean;
    /** Streams (HLS) brechen ab. */
    hlsDown: boolean;
    /** Kamerabilder scheitern. */
    imagesDown: boolean;
    /** Verzögerung je Antwort des Kerns in ms (macht den Splash beobachtbar). */
    delayMs: number;
  };
  /** Dateien, die die Oberfläche über `export.save` speichern wollte. Sie landen im Test nicht im Download-Ordner des Nutzers. */
  exports: { fileName: string; bytes: Buffer; path: string }[];
  /** Bild je Adressbestandteil (für gezielte Testbilder); sonst das Standard-Testbild. */
  images: Map<string, Buffer>;
  /** Eigene Antwort auf einen RPC-Befehl vor dem Kern (undefined = normal weiter). */
  intercept?: (cmd: string, args: any) => RpcAnswer | undefined | Promise<RpcAnswer | undefined>;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const isAppCore = (u: URL) => u.origin === APP_CORE;

const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name));
const TEST_IMAGE = fixture('testbild-800x600.jpg');
const YT_STUB = fixture('youtube-stub.html');

function cors(): Record<string, string> {
  return {
    'access-control-allow-origin': BASE_URL,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-expose-headers': '*',
    // Keine zwischengespeicherte Freigabe: Ginge eine Anfrage an der Umleitung vorbei, bräuchte sie eine neue Vorab-Anfrage,
    // und die echte Brücke 1421 lehnt den Ursprung der Suite ab (zweite Sicherung neben dem toten Proxy in playwright.config.ts).
    'access-control-max-age': '0',
  };
}

/** Eine Route beantworten, ohne dass ein inzwischen geschlossener Tab den Test abbricht. */
async function settle(p: Promise<unknown>) {
  try { await p; } catch (e) { if (!/closed|disposed|Target|has been/i.test(String(e))) throw e; }
}

async function routeCore(context: BrowserContext, h: Harness) {
  await context.route(isAppCore, async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return settle(route.fulfill({ status: 204, headers: cors() }));
    if (h.switches.coreDown) return settle(route.abort('connectionrefused'));
    if (h.switches.delayMs > 0) await new Promise((r) => setTimeout(r, h.switches.delayMs));
    const url = new URL(req.url());
    const body = req.postData() ?? '';
    const reply = (answer: RpcAnswer) => settle(route.fulfill({ status: 200, headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify(answer) }));
    // Die Brücke der Suite liest den echten Windows-Anmeldespeicher (dieselben Schlüssel wie die App des Nutzers).
    // Deshalb erreicht kein Test Anthropic (`/stream` trägt die Anfragen von GOTHAM AI) und kein Test ändert einen Schlüssel.
    if (url.pathname === '/stream') {
      h.rpc.push('stream');
      return settle(route.fulfill({ status: 500, headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify({ ok: false, error: { code: 'internal', message: 'E2E: keine Anfrage an Anthropic' } }) }));
    }
    if (url.pathname === '/rpc' && req.method() === 'POST') {
      let msg: { cmd?: string; args?: any } | null = null;
      try { msg = JSON.parse(body); } catch { /* der Kern meldet den Fehler selbst */ }
      if (msg?.cmd && /^secrets\.(set|delete|bind_hosts)$/.test(msg.cmd)) {
        h.rpc.push(msg.cmd);
        return reply({ ok: false, error: { code: 'forbidden', message: 'E2E: Schlüssel im Anmeldespeicher werden im Test nicht geändert' } });
      }
      if (msg?.cmd) {
        if (msg.cmd === 'net.fetch') {
          const args = msg.args ?? {};
          const rule = sampleFor(String(args.url ?? ''));
          h.net.push({ url: String(args.url), sourceId: args.sourceId, sample: rule?.file ?? null, at: Date.now() });
          const own = h.intercept ? await h.intercept(msg.cmd, args) : undefined;
          return reply(own ?? answerNetFetch(args, rule));
        }
        h.rpc.push(msg.cmd);
        if (msg.cmd === 'export.save') return reply(saveExport(h, msg.args ?? {}));
        if (h.intercept) {
          const own = await h.intercept(msg.cmd, msg.args ?? {});
          if (own) return reply(own);
        }
        // Radiostreams holt der Kern selbst aus dem Netz: im Test wie ohne Netz
        if (msg.cmd === 'radio.open') return reply(networkError(String(msg.args?.url ?? 'radio')));
      }
    }
    try {
      const res = await forward(req.method(), url.pathname + url.search, req.method() === 'GET' ? null : body, req.headers()['content-type'] ?? 'application/json');
      return settle(route.fulfill({ status: res.status, headers: { ...cors(), 'content-type': 'application/json' }, body: res.body }));
    } catch {
      return settle(route.abort('connectionrefused'));
    }
  });
}

/**
 * `export.save` schreibt der Kern in den Download-Ordner des Nutzers. Im Test bleibt die Datei im Ausgabeordner der Suite;
 * die Antwort hat dieselbe Form wie die des Kerns.
 */
function saveExport(h: Harness, args: { fileName?: string; dataBase64?: string; text?: string }): RpcAnswer {
  if (!args.fileName || (args.dataBase64 == null && args.text == null)) return { ok: false, error: { code: 'invalid', message: 'export.save needs dataBase64 or text' } };
  const bytes = args.dataBase64 != null ? Buffer.from(args.dataBase64, 'base64') : Buffer.from(args.text ?? '', 'utf8');
  const dir = path.join(OUT, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${args.fileName.replace(/[^\w.\-]+/g, '_')}`);
  fs.writeFileSync(file, bytes);
  h.exports.push({ fileName: args.fileName, bytes, path: file });
  return { ok: true, result: { path: file } };
}

/** Testvideo in `fixtures/hls`: Segmente heißen `.seg`, damit `tsc` sie nicht für TypeScript hält; ausgeliefert als MPEG-TS. */
const HLS_TYPES: Record<string, string> = { '.m3u8': 'application/vnd.apple.mpegurl', '.seg': 'video/mp2t', '.ts': 'video/mp2t' };

async function routeExternal(context: BrowserContext, h: Harness) {
  await context.route((u) => !LOCAL_HOSTS.has(u.hostname) && !isAppCore(u), async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const type = req.resourceType();
    const name = u.pathname.split('/').pop() ?? '';
    const ext = path.extname(name).toLowerCase();
    const note = (answer: string) => h.external.push({ url: u.href, method: req.method(), type, answer });
    let topLevel = false;
    try { topLevel = req.isNavigationRequest() && req.frame().parentFrame() === null; } catch { /* Worker */ }
    if (topLevel) h.navigations.push(u.href);
    // Streams: lokales Testvideo (Master mit 240p und 360p, je 30 s)
    if (ext === '.m3u8' || ext === '.seg' || (ext === '.ts' && type !== 'script')) {
      if (h.switches.hlsDown) { note('abgebrochen'); return settle(route.abort('connectionfailed')); }
      const local = /^t(240|360)(_\d+\.seg|\.m3u8)$/.test(name) ? name : 'master.m3u8';
      note(`hls/${local}`);
      return settle(route.fulfill({ status: 200, headers: { 'content-type': HLS_TYPES[path.extname(local)], 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: fixture(path.join('hls', local)) }));
    }
    // Offizieller YouTube-Player: Platzhalter, der das IFrame-API nachbildet
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname) && u.pathname.startsWith('/embed/')) {
      note('youtube-stub');
      return settle(route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: YT_STUB }));
    }
    // Kamerabilder (<img>): Testbild, das als solches beschriftet ist
    if (type === 'image' && !topLevel) {
      if (h.switches.imagesDown) { note('abgebrochen'); return settle(route.abort('connectionfailed')); }
      const key = [...h.images.keys()].find((k) => u.href.includes(k));
      note(key ? `bild:${key}` : 'testbild');
      return settle(route.fulfill({ status: 200, headers: { 'content-type': 'image/jpeg', 'access-control-allow-origin': '*', 'last-modified': new Date().toUTCString(), 'cache-control': 'no-store' }, body: key ? h.images.get(key)! : TEST_IMAGE }));
    }
    // Alles andere (Kartenkacheln, Schriften, fremde Seiten): wie ohne Netz
    note('kein Netz');
    return settle(route.abort('connectionfailed'));
  });
}

function watch(page: Page, h: Harness) {
  const where = () => { try { return new URL(page.url()).search || '/'; } catch { return '?'; } };
  page.on('console', (m: ConsoleMessage) => { if (m.type() === 'error') h.errors.push({ page: where(), text: m.text() }); });
  page.on('pageerror', (e) => h.errors.push({ page: where(), text: `PAGEERROR ${e.message}` }));
}

/** Konsolenmeldungen, die aus den Umleitungen selbst stammen (abgewiesene Hosts, Netzfehler der Proben) und kein Produktfehler sind. */
export const EXPECTED_NOISE = /net::ERR_|Failed to load resource|ERR_CONNECTION|ERR_FAILED/;

export class GothamApp {
  constructor(readonly page: Page, readonly context: BrowserContext, readonly h: Harness) {}

  /** Öffnet die Oberfläche und wartet, bis der Splash fertig und die Hülle bedienbar ist. */
  async open(url = '/'): Promise<void> {
    await this.page.goto(url);
    await this.ready();
  }

  async ready(): Promise<void> {
    await expect(this.page.locator('.sh-root'), 'Hülle erscheint').toBeVisible({ timeout: 60_000 });
    await expect(this.page.locator('.sh-splash'), 'Splash verschwindet').toHaveCount(0, { timeout: 60_000 });
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.ready();
  }

  /** Eintrag der Hauptnavigation (Name wie in 05.2, z. B. „WORLD MAP“). */
  navItem(label: string) {
    return this.page.locator('.sh-nav-list').getByRole('button', { name: label, exact: true });
  }

  async nav(label: string): Promise<void> {
    await this.navItem(label).click();
    await expect(this.navItem(label), `Navigation markiert ${label}`).toHaveAttribute('aria-current', 'page');
  }

  /** Tabs der Arbeitsfläche (Beschriftung). */
  tabs() {
    return this.page.locator('.sh-tabs [role=tab]');
  }

  /** Bereich des Dashboards (`map`, `live-tv`, `webcams`, `news-feed`). */
  area(id: string) {
    return this.page.locator(`[data-area="${id}"]`);
  }

  async areaIds(): Promise<string[]> {
    return this.page.locator('[data-area]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.area!));
  }

  /** Befehl über die Palette ausführen. */
  async palette(query: string, opts: { newTab?: boolean } = {}): Promise<void> {
    await this.page.keyboard.press('Control+k');
    const input = this.page.getByRole('combobox', { name: /Befehl, Ansicht oder Layout suchen/ });
    await expect(input).toBeFocused();
    await input.fill(query);
    await expect(this.page.locator('.sh-palette-row').first()).toBeVisible();
    await this.page.keyboard.press(opts.newTab ? 'Control+Enter' : 'Enter');
    await expect(this.page.locator('.sh-palette')).toHaveCount(0);
  }

  /** Modul der laufenden App (dieselbe Instanz, die Vite ausgeliefert hat). Nur für Werte, die es im DOM nicht gibt (Karte). */
  async evalApp<T, A = null>(fn: (mods: { store: any; settings: any; runtime: any; mapui: any; engine: any }, arg: A) => T | Promise<T>, arg?: A): Promise<T> {
    return this.page.evaluate(`(async (arg) => {
      const [store, settings, runtime, mapui] = await Promise.all(['/src/core/store.ts', '/src/core/settings.ts', '/src/core/layer-runtime.ts', '/src/modules/map/state.ts'].map((p) => import(p)));
      const engine = mapui.useMapUi.getState().engine;
      return (${fn.toString()})({ store, settings, runtime, mapui, engine }, arg);
    })(${JSON.stringify(arg ?? null)})`) as Promise<T>;
  }

  /** Konsolen- und Seitenfehler ohne die erwarteten Meldungen der Umleitung. */
  unexpectedErrors(extra?: RegExp): PageError[] {
    return this.h.errors.filter((e) => !EXPECTED_NOISE.test(e.text) && !(extra && extra.test(e.text)));
  }

  /** Belegbild für das Testprotokoll: `docs/screenshots/nacht/T1-<motiv>-<breite>.png`. */
  async evidence(motif: string): Promise<string> {
    const width = this.page.viewportSize()?.width ?? 0;
    const file = path.join(SHOTS, `T1-${motif}-${width}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await this.page.screenshot({ path: file });
    return file;
  }

  /** Adressen, die die Seite mit window.open öffnen wollte (`openExternal`). */
  opened(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened ?? []);
  }

  /** Zeiger auf eine neutrale Stelle (freie Fläche der Tableiste: keine Kurzinfo, kein Hover-Zustand im Bild). */
  async mouseAway(): Promise<void> {
    const size = this.page.viewportSize() ?? { width: 1366, height: 768 };
    await this.page.mouse.move(Math.round(size.width * 0.5), 60);
  }

  core = core;
}

export const test = base.extend<{ harness: Harness; app: GothamApp }>({
  harness: async ({}, use) => {
    await resetCore();
    const h: Harness = {
      net: [], rpc: [], navigations: [], external: [], errors: [], exports: [],
      switches: { coreDown: false, hlsDown: false, imagesDown: false, delayMs: 0 }, images: new Map(),
    };
    await use(h);
  },
  context: async ({ context, harness }, use) => {
    // Kein Neuladen durch den Entwicklungsserver: Andere Pakete ändern gleichzeitig Dateien.
    await context.routeWebSocket(new RegExp(`127\\.0\\.0\\.1:${VITE_PORT}`), () => {});
    await routeCore(context, harness);
    await routeExternal(context, harness);
    context.on('page', (p) => watch(p, harness));
    // `openExternal` öffnet Links im Browser mit window.open(url, '_blank', 'noopener'). Der Aufruf wird mitgeschrieben und
    // unverändert ausgeführt; die fremde Seite selbst lädt nie (siehe routeExternal).
    await context.addInitScript(() => {
      const w = window as unknown as { __opened: string[] };
      w.__opened = [];
      const original = window.open.bind(window);
      window.open = (url?: string | URL, target?: string, features?: string) => { w.__opened.push(String(url)); return original(url, target, features); };
    });
    await use(context);
  },
  app: async ({ page, context, harness }, use) => {
    await use(new GothamApp(page, context, harness));
  },
});

export { expect };
