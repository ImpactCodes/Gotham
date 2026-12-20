#!/usr/bin/env node
/**
 * Erzeugt die Quellentabellen in `docs/DATENQUELLEN.md` aus dem Quellenregister (`src/sources/*.source.ts`, `SourceDef`).
 *
 * Aufruf:  npm run docs:sources            schreibt den generierten Teil neu
 *          npm run docs:sources -- --check  prüft nur, ob die Datei aktuell ist (Exit-Code 1, wenn nicht)
 *
 * Ersetzt wird nur der Bereich zwischen den Markierungen BEGIN/END (siehe unten). Der Text davor und danach ist von Hand
 * geschrieben und bleibt unverändert.
 *
 * Hosts je Quelle kommen aus drei Stellen, ohne einen einzigen Netzabruf:
 *  1. Verbindungstest jeder Quelle (`testSource`) gegen einen nachgebildeten Kern: Jede Anfrage `net.fetch` wird nur notiert
 *     und scheitert mit „keine Verbindung". Erfasst wird also der erste Host, den der Test anfragt.
 *  2. Freigabeliste des Kerns (`crates/gotham-core/hosts.json`): Einträge, deren Begründung „Quelle <id>" nennt.
 *  3. Schlüsselbindung (`crates/gotham-core/secrets.json`): Hosts der Schlüssel, die eine Quelle braucht.
 * `globalThis.fetch` ist während des Laufs ersetzt; außer der nachgebildeten Brücke erreicht keine Anfrage das Netz.
 * Die Vite-Instanz läuft im Middleware-Modus und öffnet keinen Port (die geteilten Server 1420/1421 bleiben unberührt).
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'docs', 'DATENQUELLEN.md');
const BEGIN = '<!-- BEGIN generiert von scripts/gen-datenquellen.mjs (npm run docs:sources); nicht von Hand ändern -->';
const END = '<!-- END generiert -->';
const BRIDGE = 'http://127.0.0.1:1421';
const TEST_TIMEOUT_MS = 4_000;
const CHECK = process.argv.includes('--check');

/* ── Netz sperren, Brücke nachbilden ──────────────────────────────────── */
/** Hosts, die Verbindungstests anfragen wollten, je Quelle */
const captured = new Map();
let currentTest = null;
const note = (sourceId, url) => {
  const id = sourceId || currentTest;
  if (!id) return;
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return; }
  if (!captured.has(id)) captured.set(id, new Set());
  captured.get(id).add(host);
};

let sourceIds = [];
let secretNames = [];
const answers = {
  'net.fetch': (a) => {
    note(a?.sourceId, a?.url);
    return { error: { code: 'network', message: 'Dokumentationslauf: kein Netz' } };
  },
  'secrets.status': () => ({ result: secretNames.map((name) => ({ name, present: true, hint: null, hosts: [] })) }),
  'repo.list': (a) => ({ result: a?.table === 'sources' ? sourceIds.map((id) => ({ id, enabled: 1 })) : [] }),
  'repo.get': () => ({ result: null }),
  'repo.count': () => ({ result: 0 }),
  'repo.upsert': (a) => ({ result: a?.row ?? null }),
  'repo.upsert_many': (a) => ({ result: { count: a?.rows?.length ?? 0 } }),
  'repo.delete': () => ({ result: null }),
  'settings.all': () => ({ result: {} }),
  'settings.set': () => ({ result: null }),
  'events.upsert_many': (a) => ({ result: { inserted: a?.events?.length ?? 0, updated: 0 } }),
  'events.query': () => ({ result: [] }),
  'events.histogram': () => ({ result: [] }),
  'news.upsert_many': () => ({ result: { inserted: 0, insertedIds: [] } }),
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (url !== `${BRIDGE}/rpc`) throw new TypeError(`Dokumentationslauf: kein Netz (${url})`);
  let call;
  try { call = JSON.parse(init.body); } catch { return json({ ok: false, error: { code: 'invalid', message: 'kein JSON' } }); }
  const answer = answers[call.cmd];
  if (!answer) return json({ ok: false, error: { code: 'internal', message: `Dokumentationslauf: ${call.cmd} ist nicht nachgebildet` } });
  const r = answer(call.args);
  return json(r.error ? { ok: false, error: r.error } : { ok: true, result: r.result });
};

/* ── Browser-Umgebung für Module, die beim Import DOM-Objekte lesen ───── */
const { JSDOM } = await import('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:1420/', pretendToBeVisual: true });
globalThis.window = dom.window;
for (const key of ['localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history']) {
  if (!(key in globalThis)) { try { globalThis[key] = dom.window[key]; } catch { /* schreibgeschützt */ } }
}
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis) && /^[A-Z]/.test(key)) { try { globalThis[key] = dom.window[key]; } catch { /* schreibgeschützt */ } }
}
globalThis.document = dom.window.document;
globalThis.matchMedia ??= (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
// fetch im Fenster ebenfalls sperren (manche Module greifen über window zu); andere Netzwege von jsdom und Node ganz abschalten
dom.window.fetch = globalThis.fetch;
const blocked = (name) => class { constructor() { throw new TypeError(`Dokumentationslauf: ${name} ist gesperrt`); } };
for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
  const Fake = blocked(name);
  globalThis[name] = Fake;
  try { dom.window[name] = Fake; } catch { /* schreibgeschützt */ }
}
dom.window.navigator.sendBeacon = () => false;

/* ── Register laden ───────────────────────────────────────────────────── */
// Konsolenausgaben der Module (Fehlerprotokolle der Testläufe ohne Netz) unterdrücken, eigene Meldungen über `log`
const log = console.log.bind(console);
const logError = console.error.bind(console);
for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = () => {};

const { createServer } = await import('vite');
const vite = await createServer({
  root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'silent', appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

let defs;
try {
  const load = (p) => vite.ssrLoadModule(p);
  const { register, registry } = await load('/src/core/registry-store.ts');
  const files = readdirSync(path.join(ROOT, 'src', 'sources')).filter((n) => n.endsWith('.source.ts')).sort();
  const fileById = new Map();
  for (const f of files) {
    const mod = await load(`/src/sources/${f}`);
    register('sources', mod.default, `/src/sources/${f}`);
    for (const d of Array.isArray(mod.default) ? mod.default : []) if (d?.id && !fileById.has(d.id)) fileById.set(d.id, `src/sources/${f}`);
  }
  if (registry.problems.length) {
    logError(`Probleme im Register:\n${registry.problems.join('\n')}`);
    await vite.close().catch(() => {});
    process.exit(2);
  }
  defs = [...registry.sources.values()].map((d) => ({ ...snapshot(d), file: fileById.get(d.id) ?? '' }));
  sourceIds = defs.map((d) => d.id);
  secretNames = [...new Set(defs.flatMap((d) => [...d.secrets, ...d.optionalSecrets]))];

  const { loadSources, testSource } = await load('/src/core/source.ts');
  await loadSources();
  for (const d of defs) {
    if (d.access === 'unavailable') continue; // wird vor jedem Abruf abgelehnt
    currentTest = d.id;
    await Promise.race([testSource(d.id).catch(() => null), new Promise((r) => setTimeout(r, TEST_TIMEOUT_MS))]);
    currentTest = null;
  }
} catch (e) {
  logError(`Register nicht geladen: ${e?.stack ?? e}`);
  await vite.close().catch(() => {});
  process.exit(2);
}
await vite.close().catch(() => {});

/** Werte einmal auslesen (Getter wie `dailyQuota` lesen Einstellungen). */
function snapshot(d) {
  const read = (k) => { try { return d[k]; } catch { return undefined; } };
  return {
    id: d.id, name: read('name') ?? d.id, publisher: read('publisher') ?? '', category: read('category') ?? '',
    access: read('access') ?? '', accessNote: read('accessNote') ?? null,
    license: read('license') ?? '', attribution: read('attribution') ?? '', termsUrl: read('termsUrl') ?? '',
    homepage: read('homepage') ?? '', docsUrl: read('docsUrl') ?? '',
    secrets: read('secrets') ?? [], optionalSecrets: read('optionalSecrets') ?? [],
    intervalSec: read('intervalSec'), dailyQuota: read('dailyQuota'), defaultEnabled: read('defaultEnabled'),
  };
}

/* ── Hosts zusammenführen ─────────────────────────────────────────────── */
const hostRules = JSON.parse(readFileSync(path.join(ROOT, 'crates', 'gotham-core', 'hosts.json'), 'utf8'));
const secretRules = JSON.parse(readFileSync(path.join(ROOT, 'crates', 'gotham-core', 'secrets.json'), 'utf8'));
const known = new Set(sourceIds);
const fromRules = new Map();
for (const rule of hostRules) {
  // „Quelle id", „Quellen id1, id2", „(Quelle id)", „Quellen a und b"
  for (const m of String(rule.reason ?? '').matchAll(/Quellen? ((?:[a-z0-9][a-z0-9-]*)(?:(?:, | und )[a-z0-9][a-z0-9-]*)*)/g)) {
    for (const id of m[1].split(/, | und /)) {
      if (!known.has(id)) continue;
      if (!fromRules.has(id)) fromRules.set(id, new Set());
      fromRules.get(id).add(rule.host + (rule.pathPrefix ? ` (${[].concat(rule.pathPrefix).join(', ')})` : ''));
    }
  }
}
const secretHosts = new Map(secretRules.map((s) => [s.name, s.hosts ?? []]));
/** Freigabe wie im Kern: exakter Host oder Platzhalter `*.domain` */
const ruleFor = (host) => hostRules.find((r) => r.host === host || (r.host.startsWith('*.') && host.endsWith(r.host.slice(1))));
const show = (rule) => rule.host + (rule.pathPrefix ? ` (${[].concat(rule.pathPrefix).join(', ')})` : '');
function hostsOf(d) {
  const set = new Map(); // Host der Freigabe → Anzeige (mit Pfadgrenze)
  for (const h of fromRules.get(d.id) ?? []) set.set(h.split(' ')[0], h);
  // Vom Verbindungstest angefragt: unter der passenden Freigabe zeigen; ohne Freigabe würde der Kern den Abruf ablehnen
  for (const h of captured.get(d.id) ?? []) {
    const rule = ruleFor(h);
    if (rule) { if (!set.has(rule.host)) set.set(rule.host, show(rule)); }
    else set.set(h, `${h} (nicht freigegeben)`);
  }
  // An den Schlüssel gebundene Hosts nur, wenn der Kern sie auch freigibt
  for (const s of [...d.secrets, ...d.optionalSecrets]) {
    for (const h of secretHosts.get(s) ?? []) {
      const rule = ruleFor(h);
      if (rule && !set.has(rule.host)) set.set(rule.host, show(rule));
    }
  }
  return [...set.values()].sort();
}

/* ── Darstellung ──────────────────────────────────────────────────────── */
const CATEGORY = {
  news: 'Nachrichten', events: 'Ereignisse und Lage', conflict: 'Konflikte', nature: 'Natur und Umwelt', weather: 'Wetter',
  aviation: 'Luftfahrt', maritime: 'Schifffahrt', webcam: 'Webcams', tv: 'Live-TV und Radio', economy: 'Wirtschaft',
  infrastructure: 'Infrastruktur und Verkehr', registry: 'Register und Verzeichnisse', geo: 'Karten und Geodaten', ai: 'KI',
};
const CATEGORY_ORDER = Object.keys(CATEGORY);
const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim() || '–';
const code = (s) => `\`${String(s).replace(/`/g, '')}\``;
const num = (n) => new Intl.NumberFormat('de-DE').format(n);
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
function interval(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '–';
  if (sec <= 0) return 'nur auf Abruf';
  if (sec < 60) return `${num(sec)} s`;
  if (sec < 3600) return `${num(Math.round(sec / 60 * 10) / 10)} min`;
  if (sec < 86_400) return `${num(Math.round(sec / 3600 * 10) / 10)} h`;
  const days = Math.round(sec / 86_400 * 10) / 10;
  if (days % 7 === 0) return plural(days / 7, 'Woche', 'Wochen');
  return plural(days, 'Tag', 'Tage');
}
function access(d) {
  const on = d.access !== 'unavailable' && (d.defaultEnabled ?? d.access === 'free');
  const keys = d.secrets.length ? ` (${d.secrets.map(code).join(', ')})` : '';
  const opt = d.optionalSecrets.length ? `; optional ${d.optionalSecrets.map(code).join(', ')}` : '';
  const base = {
    free: 'frei', key: `Schlüssel${keys}`, paid: `kostenpflichtig${keys}`, unavailable: 'nicht nutzbar',
  }[d.access] ?? d.access;
  const state = d.access === 'unavailable' ? '' : on ? '' : ', Standard aus';
  return `${base}${opt}${state}`;
}
const byName = (a, b) => a.name.localeCompare(b.name, 'de') || a.id.localeCompare(b.id);

const counts = { free: 0, key: 0, paid: 0, unavailable: 0 };
for (const d of defs) counts[d.access] = (counts[d.access] ?? 0) + 1;

const out = [];
out.push(BEGIN, '');
out.push(`**Register:** ${num(defs.length)} Quellen in ${num(new Set(defs.map((d) => d.file).filter(Boolean)).size)} Dateien. ` +
  `Frei: ${num(counts.free)} · mit Schlüssel: ${num(counts.key)} · kostenpflichtig: ${num(counts.paid ?? 0)} · ` +
  `nicht nutzbar (mit Grund): ${num(counts.unavailable)}.`, '');
out.push('Spalten: **Zugang** „frei" heißt ohne Konto und ohne Schlüssel; „Standard aus" heißt, die Quelle ist nach der Installation ' +
  'ausgeschaltet und wird im Quellenmanager eingeschaltet. **Intervall** ist der Standardabstand der Abrufe (im Quellenmanager einstellbar); ' +
  '„nur auf Abruf" heißt, die Quelle wird nur bei einer Aktion abgefragt (z. B. beim Öffnen eines Objekts). **Namensnennung** ist der Text, ' +
  'den die App bei den Daten anzeigt. **Hosts** sind die Adressen, die der Rust-Kern für diese Quelle freigibt; in Klammern die erlaubten Pfade.', '');

for (const cat of [...CATEGORY_ORDER, ...new Set(defs.map((d) => d.category).filter((c) => !CATEGORY[c]))]) {
  const list = defs.filter((d) => d.category === cat && d.access !== 'unavailable').sort(byName);
  if (!list.length) continue;
  out.push(`### ${CATEGORY[cat] ?? cat} (${num(list.length)})`, '');
  out.push('| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |');
  out.push('|---|---|---|---|---|---|---|---|');
  for (const d of list) {
    const name = d.homepage ? `[${cell(d.name)}](${d.homepage})` : cell(d.name);
    const lic = d.termsUrl ? `${cell(d.license)} ([Bedingungen](${d.termsUrl}))` : cell(d.license);
    const quota = typeof d.dailyQuota === 'number' && Number.isFinite(d.dailyQuota) ? `; höchstens ${num(d.dailyQuota)} Abrufe/Tag` : '';
    const hosts = hostsOf(d);
    out.push(`| ${name} | ${cell(d.publisher)} | ${access(d)} | ${lic} | ${cell(d.attribution)} | ${interval(d.intervalSec)}${quota} | ` +
      `${hosts.length ? hosts.map(code).join('<br>') : '–'} | ${code(d.id)} |`);
  }
  out.push('');
}

const keyed = defs.filter((d) => (d.access === 'key' || d.access === 'paid') && d.accessNote).sort(byName);
if (keyed.length) {
  out.push('### Einrichtung der Quellen mit Schlüssel', '');
  out.push('Schlüssel trägt man nur in der App ein (Einstellungen oder Quellenmanager). Sie liegen im Windows-Anmeldespeicher und ' +
    'werden nur an die Hosts der Tabelle gesendet.', '');
  out.push('| Quelle | Schlüssel | Hinweis aus dem Register |');
  out.push('|---|---|---|');
  for (const d of keyed) out.push(`| ${cell(d.name)} | ${[...d.secrets, ...d.optionalSecrets].map(code).join(', ') || '–'} | ${cell(d.accessNote?.de)} |`);
  out.push('');
}

const noted = defs.filter((d) => d.access === 'free' && d.accessNote?.de).sort((a, b) =>
  (CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)) || byName(a, b));
if (noted.length) {
  out.push('### Hinweise zu freien Quellen', '');
  out.push('Einschränkungen, die das Register bei frei zugänglichen Quellen vermerkt (z. B. Sperren des Anbieters, Abdeckung, Standard aus).', '');
  out.push('| Quelle | Bereich | Hinweis aus dem Register | Kennung |');
  out.push('|---|---|---|---|');
  for (const d of noted) out.push(`| ${cell(d.name)} | ${CATEGORY[d.category] ?? cell(d.category)} | ${cell(d.accessNote.de)} | ${code(d.id)} |`);
  out.push('');
}

const unavailable = defs.filter((d) => d.access === 'unavailable').sort((a, b) =>
  (CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)) || byName(a, b));
out.push(`### Im Register, aber nicht nutzbar (${num(unavailable.length)})`, '');
out.push('Diese Quellen stehen mit Grund im Quellenmanager, damit sichtbar ist, warum sie fehlen. Die App ruft sie nie ab.', '');
out.push('| Quelle | Anbieter | Bereich | Grund (aus dem Register) | Kennung |');
out.push('|---|---|---|---|---|');
for (const d of unavailable) {
  out.push(`| ${d.homepage ? `[${cell(d.name)}](${d.homepage})` : cell(d.name)} | ${cell(d.publisher)} | ${CATEGORY[d.category] ?? cell(d.category)} | ` +
    `${cell(d.accessNote?.de)} | ${code(d.id)} |`);
}
out.push('', END);

/* ── Schreiben ────────────────────────────────────────────────────────── */
let doc;
try { doc = readFileSync(TARGET, 'utf8'); } catch (e) {
  logError(`${TARGET} fehlt: ${e.message}`);
  process.exit(2);
}
const a = doc.indexOf(BEGIN);
const b = doc.indexOf(END);
if (a < 0 || b < a) {
  logError(`Markierungen fehlen in ${path.relative(ROOT, TARGET)}. Erwartet:\n${BEGIN}\n…\n${END}`);
  process.exit(2);
}
const next = doc.slice(0, a) + out.join('\n') + doc.slice(b + END.length);
const missingHosts = defs.filter((d) => d.access !== 'unavailable' && !hostsOf(d).length).map((d) => d.id);
if (CHECK) {
  if (next !== doc) {
    logError(`${path.relative(ROOT, TARGET)} ist nicht aktuell. Bitte \`npm run docs:sources\` ausführen.`);
    process.exit(1);
  }
  log(`${path.relative(ROOT, TARGET)} ist aktuell (${defs.length} Quellen).`);
} else {
  writeFileSync(TARGET, next);
  log(`${path.relative(ROOT, TARGET)}: ${defs.length} Quellen geschrieben (frei ${counts.free}, Schlüssel ${counts.key}, ` +
    `kostenpflichtig ${counts.paid ?? 0}, nicht nutzbar ${counts.unavailable}).`);
}
if (missingHosts.length) log(`Ohne erkannten Host: ${missingHosts.join(', ')}`);
process.exit(0);
