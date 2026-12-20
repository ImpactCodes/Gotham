#!/usr/bin/env node
/**
 * Live-Prüfung aller registrierten Quellen und Kartenebenen über genau den Weg der App:
 * `testSource(id)` je Quelle, `load()` bzw. `raster()` je Ebene, Abrufe über `rpc('net.fetch')` an die laufende Dev-Brücke
 * (echter Rust-Kern mit Host-Freigabeliste, Mindestabständen und Cache). Die TypeScript-Module lädt Vite im SSR-Modus, ohne
 * einen Port zu öffnen.
 *
 * Aufruf:  node scripts/live-check.mjs [--only id,id] [--sources-only] [--layers-only] [--dump <ordner>] [--out <ordner>]
 *   --only      nur diese Quellen-/Ebenenkennungen prüfen und in vorhandene Ergebnisse einfügen
 *   --dump      Rohantworten (gekürzt) je Prüfung in diesen Ordner schreiben (für neue Proben)
 *   --out       Zielordner für live-check.md und live-check.json (Standard docs/review)
 *
 * Höflichkeit: Prüfungen laufen nacheinander, je Host gelten die Mindestabstände des Kerns. Für empfindliche Hosts gelten
 * Obergrenzen über alle Läufe eines UTC-Tages (Zähler in GOTHAM_LIVE_STATE, Standard im Temp-Ordner); ist eine Grenze
 * erreicht, wird nicht mehr abgerufen und die Prüfung als „übersprungen (Kontingentschutz)" vermerkt.
 * Nur lesend gegenüber den Anbietern; in die Datenbank der Brücke schreibt nur, was die App selbst schreibt (Quellenprotokoll).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = 'http://127.0.0.1:1421';
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const ONLY = opt('--only') ? new Set(opt('--only').split(',').map((s) => s.trim()).filter(Boolean)) : null;
const DUMP = opt('--dump') ? path.resolve(opt('--dump')) : null;
const OUT = path.resolve(ROOT, opt('--out') ?? 'docs/review');
const SOURCES_ONLY = args.includes('--sources-only');
const LAYERS_ONLY = args.includes('--layers-only');
const CHECK_TIMEOUT_MS = 180_000;

/* ── Obergrenzen je Host über alle Läufe eines Tages ──────────────────── */
const CAPS = {
  'api.adsb.lol': 20,                 // 500/Tag je IP; die Oberflächen brauchen den Rest
  'nominatim.openstreetmap.org': 4,   // Nutzungsrichtlinie: höchstens 1/s, keine Massenabfragen
  'overpass-api.de': 5,
  'api.gdeltproject.org': 3,          // DOC 2.0 stark gedrosselt, nicht in Schleife
};
const DEFAULT_CAP = 400;              // Schutz gegen Schleifen; die Autobahn-Ebenen brauchen rund 200 Abrufe
const STATE_FILE = process.env.GOTHAM_LIVE_STATE || path.join(tmpdir(), 'gotham-live-check-state.json');
const today = new Date().toISOString().slice(0, 10);
let state = { day: today, hosts: {} };
try {
  const s = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  if (s.day === today) state = s;
} catch { /* erster Lauf des Tages */ }
const saveState = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
const capOf = (host) => CAPS[host] ?? DEFAULT_CAP;

/* ── Abfangen der Brückenaufrufe ──────────────────────────────────────── */
const realFetch = globalThis.fetch;
/** laufende Prüfung: sammelt Abrufe, Rohantworten und abgelehnte Hosts */
let current = null;
/** letzte Rohantworten je Quelle über alle Prüfungen */
const lastRaw = {};
const bypass = [];

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return '?'; } };
const bodyText = (body) => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body));

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (!url.startsWith(`${BRIDGE}/rpc`)) {
    bypass.push(`${current?.id ?? '-'}: ${url}`);
    return realFetch(input, init);
  }
  let call;
  try { call = JSON.parse(init.body); } catch { return realFetch(input, init); }
  if (call.cmd !== 'net.fetch') return realFetch(input, init);
  const req = call.args ?? {};
  const host = hostOf(req.url);
  const used = state.hosts[host] ?? 0;
  if (used >= capOf(host)) {
    current?.requests.push({ url: req.url, host, skipped: true });
    if (current) current.capped = host;
    return new Response(JSON.stringify({ ok: false, error: { code: 'network', message: `Prüfskript: Obergrenze für ${host} erreicht (${capOf(host)} Abrufe heute), nicht abgerufen` } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const t0 = performance.now();
  const res = await realFetch(input, init);
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  const rec = { url: req.url, host, method: req.method ?? 'GET', ms };
  if (json?.ok) {
    const r = json.result;
    Object.assign(rec, { status: r.status, fromCache: r.fromCache, stale: r.stale, fetchedAt: r.fetchedAt, finalUrl: r.finalUrl, redirected: r.redirected, contentType: r.headers?.['content-type'], staleReason: r.staleReason });
    const upstream = !r.fromCache || r.stale;
    if (upstream) state.hosts[host] = used + 1;
    const raw = req.responseType === 'base64' ? null : bodyText(r.body);
    rec.bytes = raw?.length ?? String(r.body ?? '').length;
    if (current) {
      if (raw) current.raw.push({ url: req.url, text: raw });
      // Ebenen, die einen schon geladenen Bestand wiederverwenden (gemeinsamer Abruf), prüfen gegen die letzte Rohantwort der Quelle
      if (raw && req.sourceId) { const l = (lastRaw[req.sourceId] ??= []); l.push({ url: req.url, text: raw }); if (l.length > 40) l.shift(); }
      current.headers.push({ url: req.url, headers: r.headers });
    }
  } else if (json) {
    const e = json.error ?? {};
    Object.assign(rec, { error: e.code, message: e.message, status: e.detail?.status, excerpt: (e.detail?.excerpt ?? e.detail?.body ?? '').slice(0, 300) });
    if (!['forbidden_host', 'missing_secret'].includes(e.code)) state.hosts[host] = used + 1;
    if (e.code === 'forbidden_host' && current) current.forbidden.add(req.url);
  }
  saveState();
  current?.requests.push(rec);
  return new Response(text, { status: res.status, headers: { 'content-type': 'application/json' } });
};

/* ── Bridge erreichbar? ───────────────────────────────────────────────── */
try {
  const h = await (await realFetch(`${BRIDGE}/health`)).json();
  if (!h.ok) throw new Error('health nicht ok');
} catch (e) {
  console.error(`Dev-Brücke auf ${BRIDGE} nicht erreichbar: ${e.message}`);
  process.exit(2);
}

/* ── Module über Vite laden ───────────────────────────────────────────── */
// Einige Logikmodule lesen beim Import Browser-Objekte (localStorage, matchMedia). Eine leere DOM-Umgebung genügt.
const { JSDOM } = await import('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:1420/', pretendToBeVisual: true });
globalThis.window = dom.window;
for (const key of ['localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history']) {
  if (!(key in globalThis)) { try { globalThis[key] = dom.window[key]; } catch { /* schreibgeschützt */ } }
}
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis) && /^[A-Z]/.test(key)) { try { globalThis[key] = dom.window[key]; } catch { /* */ } }
}
globalThis.document = dom.window.document;
globalThis.matchMedia ??= (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
globalThis.navigator ??= dom.window.navigator;

const { createServer } = await import('vite');
const vite = await createServer({
  root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const load = (p) => vite.ssrLoadModule(p);

const { register, registry } = await load('/src/core/registry-store.ts');
const sourceMod = await load('/src/core/source.ts');
const { useMap } = await load('/src/core/store.ts');
const { useSettings } = await load('/src/core/settings.ts');
const problems = [];
for (const [dir, kind, suffix] of [['src/sources', 'sources', '.source.ts'], ['src/layers', 'layers', '.layers.ts']]) {
  for (const f of readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith(suffix)).sort()) {
    try {
      const mod = await load(`/${dir}/${f}`);
      register(kind, mod.default, `/${dir}/${f}`);
    } catch (e) {
      problems.push(`${dir}/${f}: ${e.message}`);
      console.error(`Nicht geladen: ${dir}/${f}: ${e.stack ?? e.message}`);
    }
  }
}
try { await useSettings.getState().load?.(); } catch (e) { problems.push(`Einstellungen nicht geladen: ${e.message}`); }
await sourceMod.loadSources();
console.log(`${registry.sources.size} Quellen, ${registry.layers.size} Ebenen registriert${problems.length ? `, ${problems.length} Probleme` : ''}`);

/* ── Ausschnitte ──────────────────────────────────────────────────────── */
const VIEWS = {
  nord: { name: 'Norddeutschland', bbox: [7.8, 53.2, 11.8, 55.1], zoom: 7 },
  kiel: { name: 'Kiel (Innenstadt)', bbox: [10.125, 54.315, 10.145, 54.327], zoom: 15 },
  helsinki: { name: 'Helsinki', bbox: [24.6, 59.95, 25.3, 60.3], zoom: 10 },
  welt: { name: 'Welt', bbox: [-180, -85, 180, 85], zoom: 2 },
};
const DE_BOX = [5.5, 47.2, 15.6, 55.2];
const FI_BOX = [17, 57.5, 33, 66];
const SHIP_LAYERS = /^maritime-(live|cargo|container|tanker|passenger|cruise|ferries|fishing|sailing|density)$/;

function viewFor(def) {
  if (SHIP_LAYERS.test(def.id)) return VIEWS.helsinki;
  if ((def.minZoom ?? 0) >= 12) return { ...VIEWS.kiel, zoom: Math.max(VIEWS.kiel.zoom, def.minZoom) };
  if (def.bboxDependent) return { ...VIEWS.nord, zoom: Math.max(VIEWS.nord.zoom, def.minZoom ?? 0) };
  const cov = `${def.coverage?.de ?? ''}`.toLowerCase();
  if (/deutschland|schleswig|berlin|norddeutsch/.test(cov) || def.category === 'germany') return { ...VIEWS.nord, zoom: Math.max(VIEWS.nord.zoom, def.minZoom ?? 0) };
  if ((def.minZoom ?? 0) > 2) return { ...VIEWS.nord, zoom: Math.max(VIEWS.nord.zoom, def.minZoom) };
  return VIEWS.welt;
}

/* ── Hilfen ───────────────────────────────────────────────────────────── */
const inBox = ([w, s, e, n], lat, lon) => lat >= s && lat <= n && (e >= w ? lon >= w && lon <= e : lon >= w || lon <= e);
const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString().replace('.000Z', 'Z') : null);
const ageText = (ms) => {
  if (!Number.isFinite(ms)) return null;
  const m = Math.round(ms / 60_000);
  if (Math.abs(m) < 90) return `${m} min`;
  const h = Math.round(m / 60);
  if (Math.abs(h) < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
};
const short = (s, n = 140) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`Prüfskript: ${what} nach ${ms / 1000} s abgebrochen`), { kind: 'timeout' })), ms))]);

function begin(kind, id) {
  current = { kind, id, requests: [], raw: [], headers: [], forbidden: new Set(), capped: null };
  return current;
}
let dumpCount = 0;
function dump(rec) {
  if (!DUMP) return;
  mkdirSync(DUMP, { recursive: true });
  rec.raw.forEach((r, n) => {
    const ext = /^\s*[{[]/.test(r.text) ? 'json' : /^\s*</.test(r.text) ? 'xml' : 'txt';
    writeFileSync(path.join(DUMP, `${rec.kind}-${rec.id}-${n}.${ext}`), r.text.slice(0, 600_000));
    dumpCount++;
  });
  writeFileSync(path.join(DUMP, `${rec.kind}-${rec.id}.requests.json`), JSON.stringify({ requests: rec.requests, headers: rec.headers }, null, 1));
}
const netSummary = (rec) => {
  const reqs = rec.requests;
  const upstream = reqs.filter((r) => !r.skipped && (r.error || !r.fromCache || r.stale)).length;
  const cached = reqs.filter((r) => r.fromCache && !r.stale).length;
  const failed = reqs.filter((r) => r.error);
  return {
    requests: reqs.length, upstream, cached,
    hosts: [...new Set(reqs.map((r) => r.host))],
    failures: failed.slice(0, 5).map((r) => ({ url: r.url, code: r.error, status: r.status ?? null, message: short(r.message, 200), excerpt: short(r.excerpt, 160) })),
    forbidden: [...rec.forbidden],
    capped: rec.capped,
    redirects: reqs.filter((r) => r.redirected).map((r) => `${r.url} → ${r.finalUrl}`).slice(0, 3),
    oldestFetchedAt: reqs.filter((r) => r.fetchedAt).reduce((t, r) => Math.min(t, r.fetchedAt), Infinity),
  };
};

/* ── Quellen ──────────────────────────────────────────────────────────── */
const KIND_STATE = {
  missing_secret: 'key', missing_key: 'key', blocked: 'blocked', disabled: 'disabled', http: 'failed', timeout: 'failed', offline: 'failed',
  bad_payload: 'failed', rate_limited: 'failed', quota: 'failed',
};

async function checkSource(def) {
  const rec = begin('source', def.id);
  const t0 = Date.now();
  let result;
  try {
    result = await withTimeout(sourceMod.testSource(def.id), CHECK_TIMEOUT_MS, 'Verbindungstest');
  } catch (e) {
    result = { ok: false, kind: 'timeout', message: e.message };
  }
  const ms = Date.now() - t0;
  const net = netSummary(rec);
  dump(rec);
  current = null;
  let st;
  if (def.access === 'unavailable') st = 'unusable';
  else if (result.ok) st = (result.count ?? 1) > 0 ? 'ok' : 'empty';
  else if (net.forbidden.length) st = 'forbidden';
  else if (net.capped) st = 'skipped';
  // Quellen, die den fehlenden Schlüssel selbst melden (ohne Fehlerart), zählen ebenfalls als „Schlüssel fehlt"
  else if (!result.kind && (def.access === 'key' || def.access === 'paid') && (sourceMod.useSources.getState().byId[def.id]?.missingSecrets?.length ?? 0) > 0) st = 'key';
  else st = KIND_STATE[result.kind] ?? 'failed';
  const statusList = rec.requests.filter((r) => r.status != null).map((r) => r.status);
  return {
    type: 'source', id: def.id, name: def.name, category: def.category, access: def.access,
    state: st, count: result.count ?? null, message: short(result.message, 400), kind: result.kind ?? null,
    httpStatus: statusList.at(-1) ?? null, ms,
    fetchedAt: Number.isFinite(net.oldestFetchedAt) ? net.oldestFetchedAt : null,
    reason: def.access === 'unavailable' ? short(def.accessNote?.de ?? result.message, 400) : null,
    net,
  };
}

/* ── Ebenen ───────────────────────────────────────────────────────────── */
const NUM = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function plausibility(def, items, view, now) {
  const out = { invalidCoords: 0, inView: null, inGermany: null, inFinland: null, swappedHint: 0, secondsTimes: 0, futureTimes: 0, oldTimes: 0, eventEqualsFetch: 0, noTime: 0, htmlTitles: 0, emptyTitles: 0, severity: {}, examples: {} };
  const note = (k, i) => { const l = (out.examples[k] ??= []); if (l.length < 3) l.push(short(`${i.title} @${i.lat},${i.lon}${i.eventTime ?? i.publishedAt ? ` ${iso(i.eventTime ?? i.publishedAt)}` : ''}`, 140)); };
  let inView = 0; let inDe = 0; let inFi = 0;
  for (const i of items) {
    const lat = NUM(i.lat); const lon = NUM(i.lon);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) { out.invalidCoords++; continue; }
    if (inBox(view.bbox, lat, lon)) inView++;
    if (inBox(DE_BOX, lat, lon)) inDe++;
    else if (Math.abs(lon) <= 90 && inBox(DE_BOX, lon, lat)) { out.swappedHint++; note('swappedHint', i); }
    if (inBox(FI_BOX, lat, lon)) inFi++;
    const t = i.eventTime ?? i.publishedAt;
    if (t == null) out.noTime++;
    else {
      if (t < 1e11) { out.secondsTimes++; note('secondsTimes', i); }
      if (t > now + 3 * 86_400_000) { out.futureTimes++; note('futureTimes', i); }
      if (t < Date.UTC(1990, 0, 1)) { out.oldTimes++; note('oldTimes', i); }
    }
    if (i.eventTime != null && i.eventTime === i.fetchedAt) { out.eventEqualsFetch++; note('eventEqualsFetch', i); }
    const title = String(i.title ?? '');
    if (!title.trim()) out.emptyTitles++;
    if (/<[a-z/!][^>]*>|&(?:amp|lt|gt|quot|#\d+);|access denied|just a moment|captcha/i.test(title)) { out.htmlTitles++; note('htmlTitles', i); }
    const sev = i.severity ?? 'none';
    out.severity[sev] = (out.severity[sev] ?? 0) + 1;
  }
  const n = items.length || 1;
  out.inView = Math.round((inView / n) * 100);
  out.inGermany = Math.round((inDe / n) * 100);
  out.inFinland = Math.round((inFi / n) * 100);
  return out;
}

/** Prüft, ob Kennung, Titel oder Koordinaten des Beispiels in einer Rohantwort derselben Prüfung stehen. */
function rawMatch(item, raws) {
  if (!item || !raws.length) return null;
  const native = String(item.id ?? '').split(':').slice(1).join(':');
  const trunc = (v) => { const s = String(v); const [a, b = ''] = s.split('.'); return b.length >= 2 ? `${a}.${b.slice(0, 2)}` : s; };
  const title = String(item.title ?? '').slice(0, 24);
  const found = { id: false, title: false, lat: false, lon: false, in: null };
  for (const r of raws) {
    const t = r.text;
    const hit = {
      id: native.length >= 3 && t.includes(native),
      title: title.length >= 6 && (t.includes(title) || t.includes(JSON.stringify(title).slice(1, -1))),
      lat: Number.isFinite(item.lat) && t.includes(trunc(item.lat)),
      lon: Number.isFinite(item.lon) && t.includes(trunc(item.lon)),
    };
    if ((hit.id || hit.title) && (hit.lat || hit.lon) || (hit.lat && hit.lon && !found.in)) {
      Object.assign(found, hit, { in: r.url });
      if ((hit.id || hit.title) && hit.lat && hit.lon) break;
    } else if (!found.in && (hit.id || hit.title)) Object.assign(found, hit, { in: r.url });
  }
  return found;
}

const sampleOf = (i, now) => i && {
  id: i.id, title: short(i.title, 90), lat: NUM(i.lat) != null ? +i.lat.toFixed(5) : i.lat, lon: NUM(i.lon) != null ? +i.lon.toFixed(5) : i.lon,
  value: i.value ?? null, unit: i.unit ?? null, severity: i.severity ?? null, category: i.category ?? null,
  eventTime: iso(i.eventTime), publishedAt: iso(i.publishedAt), fetchedAt: iso(i.fetchedAt),
  age: ageText(now - (i.eventTime ?? i.publishedAt ?? NaN)), country: i.country ?? null, status: i.status ?? null,
};

/** Ein Rasterbeispiel holt der Webview direkt beim Anbieter; hier eine Kachel zur Probe, ohne Kern. */
async function probeTile(spec) {
  const tpl = spec.tiles?.[0];
  if (!tpl) return { ok: false, message: 'keine Kachel-Adresse' };
  const z = Math.max(spec.minzoom ?? 0, Math.min(spec.maxzoom ?? 6, 6));
  const lon = 10, lat = 54;
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  const size = spec.tileSize ?? 256;
  const bboxOf = () => {
    const merc = (xx, yy) => [((xx / n) * 2 - 1) * 20037508.34, (1 - (yy / n) * 2) * 20037508.34];
    const [minx, maxy] = merc(x, y); const [maxx, miny] = merc(x + 1, y + 1);
    return `${minx},${miny},${maxx},${maxy}`;
  };
  const url = tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{-y}', n - 1 - y).replace('{bbox-epsg-3857}', bboxOf()).replace('{s}', 'a').replace('{width}', size).replace('{height}', size);
  const t0 = Date.now();
  try {
    const res = await realFetch(url, { headers: { 'user-agent': 'GothamWorkspace/1.0 (private desktop client; live-check)' }, signal: AbortSignal.timeout(20_000) });
    const buf = new Uint8Array(await res.arrayBuffer());
    const type = res.headers.get('content-type') ?? '';
    const image = /^image\//.test(type) || (buf[0] === 0x89 && buf[1] === 0x50) || (buf[0] === 0xff && buf[1] === 0xd8);
    const mvt = /protobuf|mvt|octet/.test(type);
    return { ok: res.ok && (image || mvt), status: res.status, type, bytes: buf.length, url, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, message: e.message, url, ms: Date.now() - t0 };
  }
}

async function checkLayer(def) {
  const now = Date.now();
  const view = viewFor(def);
  useMap.getState().setMap({ bbox: view.bbox, zoom: view.zoom, center: [(view.bbox[0] + view.bbox[2]) / 2, (view.bbox[1] + view.bbox[3]) / 2], ready: true });
  useMap.getState().setTime({ preset: '24h', playhead: null });
  const base = { type: 'layer', id: def.id, name: def.de, category: def.category, render: def.render, sourceIds: def.sourceIds, view: view.name, zoom: view.zoom };
  let reason = null;
  try { reason = def.blocked?.() ?? null; } catch (e) { reason = { de: `Prüfung fehlgeschlagen: ${e.message}` }; }
  if (reason) {
    const keyMissing = def.sourceIds.some((id) => (sourceMod.useSources.getState().byId[id]?.missingSecrets?.length ?? 0) > 0 && registry.sources.get(id)?.access === 'key');
    return { ...base, state: keyMissing ? 'key' : 'unusable', reason: short(reason.de, 400), ms: 0 };
  }
  const rec = begin('layer', def.id);
  const t0 = Date.now();
  const ac = new AbortController();
  try {
    if (def.render === 'raster' || (!def.load && def.raster)) {
      const spec = await withTimeout(Promise.resolve(def.raster({ live: true, to: now })), CHECK_TIMEOUT_MS, 'Rasterangabe');
      const tile = await probeTile(spec);
      const net = netSummary(rec);
      dump(rec);
      return {
        ...base, state: tile.ok ? 'ok' : 'failed', count: null, ms: Date.now() - t0,
        message: tile.ok ? `Kachel ${tile.status}, ${tile.type}, ${tile.bytes} Bytes` : `Kachel: ${tile.status ?? ''} ${tile.message ?? tile.type ?? ''}`.trim(),
        sample: { tiles: spec.tiles?.[0], attribution: short(spec.attribution, 120), minzoom: spec.minzoom ?? null, maxzoom: spec.maxzoom ?? null, probe: tile.url },
        net,
      };
    }
    if (!def.load) return { ...base, state: 'unusable', reason: 'Ebene ohne Ladefunktion', ms: 0 };
    const trace = sourceMod.traceFetches(ac.signal);
    const timer = setTimeout(() => ac.abort(), CHECK_TIMEOUT_MS);
    let items;
    try {
      items = await def.load({ bbox: view.bbox, zoom: view.zoom, from: now - 24 * 3_600_000, to: now, live: true, signal: ac.signal });
    } finally { clearTimeout(timer); }
    const ms = Date.now() - t0;
    const valid = items.filter((i) => i?.id && Number.isFinite(i.lat) && Number.isFinite(i.lon) && Math.abs(i.lat) <= 90 && Math.abs(i.lon) <= 180);
    const net = netSummary(rec);
    dump(rec);
    const stale = trace.some((t) => t.stale);
    const times = valid.map((i) => i.eventTime ?? i.publishedAt).filter(Number.isFinite);
    const newest = times.length ? Math.max(...times) : null;
    const pick = valid.find((i) => Number.isFinite(i.eventTime ?? i.publishedAt)) ?? valid[0];
    const fetchedAt = trace.length ? Math.min(...trace.map((t) => t.fetchedAt)) : (valid[0]?.fetchedAt ?? null);
    return {
      ...base, state: valid.length ? 'ok' : 'empty', count: valid.length, dropped: items.length - valid.length, ms, stale,
      partial: [...trace.failed], fetchedAt, newest: iso(newest), dataAge: newest ? ageText(now - newest) : null,
      sample: sampleOf(pick, now), rawCheck: rawMatch(pick, rec.raw.length ? rec.raw : def.sourceIds.flatMap((id) => lastRaw[id] ?? [])), plaus: plausibility(def, valid, view, now), net,
    };
  } catch (e) {
    const net = netSummary(rec);
    dump(rec);
    const kind = e?.kind ?? (e?.name === 'AbortError' ? 'timeout' : 'bad_payload');
    let st = KIND_STATE[kind] ?? 'failed';
    if (net.forbidden.length) st = 'forbidden';
    else if (net.capped) st = 'skipped';
    return { ...base, state: st, kind, message: short(e?.message ?? String(e), 400), httpStatus: e?.status ?? null, ms: Date.now() - t0, net };
  } finally {
    current = null;
  }
}

/* ── Markdown ─────────────────────────────────────────────────────────── */
const LABEL = {
  ok: 'ok', empty: 'leer', blocked: 'gesperrt', failed: 'Abruf fehlgeschlagen', key: 'Schlüssel fehlt', unusable: 'begründet nicht nutzbar',
  forbidden: 'Host nicht freigegeben', skipped: 'übersprungen (Kontingentschutz)', disabled: 'deaktiviert',
};
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fmtMs = (ms) => (ms == null ? '' : ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
const fmtAt = (t) => (Number.isFinite(t) ? new Date(t).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

function stateText(r) {
  return stateCore(r) + (r.keptFromEarlierRun ? ' (früherer Lauf; erneuter Abruf wegen Kontingentschutz übersprungen)' : '');
}
function stateCore(r) {
  const base = LABEL[r.state] ?? r.state;
  if (r.state === 'ok' && r.count != null) return `ok (${r.count})`;
  if (r.state === 'failed' || r.state === 'blocked' || r.state === 'disabled') {
    const f = r.net?.failures?.[0];
    const why = f ? `${f.code}${f.status ? ` ${f.status}` : ''}` : r.kind ?? '';
    return `${base}${why ? ` (${why})` : ''}`;
  }
  return base;
}

function flags(r) {
  const p = r.plaus;
  const out = [];
  if (r.stale) out.push('veraltet (Cache)');
  if (r.partial?.length) out.push(`Teilausfall: ${r.partial.join(', ')}`);
  if (r.dropped) out.push(`${r.dropped} ohne gültige Koordinaten verworfen`);
  if (!p) return out;
  if (p.invalidCoords) out.push(`${p.invalidCoords} ungültige Koordinaten`);
  if (p.swappedHint) out.push(`${p.swappedHint} evtl. vertauschte Koordinaten`);
  if (p.secondsTimes) out.push(`${p.secondsTimes} Zeiten in Sekunden?`);
  if (p.futureTimes) out.push(`${p.futureTimes} Zeiten > 3 Tage in der Zukunft`);
  if (p.oldTimes) out.push(`${p.oldTimes} Zeiten vor 1990`);
  if (p.eventEqualsFetch) out.push(`${p.eventEqualsFetch} Ereigniszeit = Abrufzeit`);
  if (p.htmlTitles) out.push(`${p.htmlTitles} Titel mit HTML/Sperrtext`);
  if (p.emptyTitles) out.push(`${p.emptyTitles} ohne Titel`);
  return out;
}

function sampleText(r) {
  const s = r.sample;
  if (!s) return '';
  if (s.tiles) return `Kachel ${s.probe ?? s.tiles}`;
  const parts = [s.title, `${s.lat}, ${s.lon}`];
  if (s.value != null) parts.push(`${s.value}${s.unit ? ` ${s.unit}` : ''}`);
  if (s.eventTime) parts.push(`Ereignis ${s.eventTime}`);
  else if (s.publishedAt) parts.push(`veröff. ${s.publishedAt}`);
  return parts.join(' · ');
}
const rawText = (c) => (!c ? '' : !c.in ? 'nicht gefunden' : ['id', 'title', 'lat', 'lon'].filter((k) => c[k]).join('+') || 'nicht gefunden');

function writeMarkdown(file, list, info) {
  const sources = list.filter((r) => r.type === 'source');
  const layers = list.filter((r) => r.type === 'layer');
  const tally = (rs) => Object.entries(rs.reduce((m, r) => ((m[r.state] = (m[r.state] ?? 0) + 1), m), {})).map(([k, v]) => `${LABEL[k] ?? k} ${v}`).join(', ');
  const forbidden = [...new Set(list.flatMap((r) => r.net?.forbidden ?? []))].sort();
  const lines = [
    '<!-- live-check:start (automatisch von scripts/live-check.mjs; Text außerhalb dieser Marken bleibt erhalten) -->',
    `Letzter Lauf: ${info.at}${info.only ? ` (nur ${info.only.join(', ')}; übrige Zeilen aus dem vorigen Lauf)` : ''} · Brücke ${info.bridge} · ${info.sources} Quellen, ${info.layers} Ebenen registriert.`,
    '',
    `**Quellen (${sources.length}):** ${tally(sources)}  `,
    `**Ebenen (${layers.length}):** ${tally(layers)}`,
    '',
    'Zustände: „ok (N)" = Antwort gültig mit N Objekten; „leer" = gültige Antwort ohne Treffer; „gesperrt" = Prüf- oder Sperrseite des Anbieters;',
    '„Abruf fehlgeschlagen" mit Fehlerart des Kerns und HTTP-Status; „Schlüssel fehlt"; „begründet nicht nutzbar" = Quelle/Ebene mit hinterlegtem Grund, ohne Abruf;',
    '„Host nicht freigegeben" = der Kern lehnt die Adresse ab (`forbidden_host`). Zeiten in MEZ. „Rohabgleich" nennt, welche Felder des Beispiels wörtlich',
    'in der Rohantwort derselben Prüfung stehen (Kennung, Titel, Breite, Länge auf zwei Nachkommastellen).',
    '',
    '### Quellen',
    '',
    '| Quelle | Kategorie | Zustand | Dauer | Abruf | Meldung / Grund |',
    '|---|---|---|---|---|---|',
    ...sources.map((r) => `| \`${cell(r.id)}\` | ${cell(r.category)} | ${cell(stateText(r))} | ${fmtMs(r.ms)} | ${fmtAt(r.fetchedAt)} | ${cell(short(r.reason ?? (r.state === 'ok' || r.state === 'empty' ? r.message : `${r.message}${r.net?.failures?.[0]?.url ? ` (${r.net.failures[0].url})` : ''}`), 220))} |`),
    '',
    '### Ebenen',
    '',
    '| Ebene | Ausschnitt | Zustand | Dauer | Datenalter | Beispielwert | Rohabgleich | Auffällig / Grund |',
    '|---|---|---|---|---|---|---|---|',
    ...layers.map((r) => `| \`${cell(r.id)}\` | ${cell(`${r.view} z${r.zoom}`)} | ${cell(stateText(r))} | ${fmtMs(r.ms)} | ${cell(r.dataAge ?? '')} | ${cell(short(sampleText(r), 160))} | ${cell(rawText(r.rawCheck))} | ${cell(short(r.reason ?? (r.state === 'ok' || r.state === 'empty' ? [...flags(r), r.message].filter(Boolean).join('; ') : r.message), 220))} |`),
    '',
    ...(list.some((r) => r.type === 'series') ? [
      '### Wirtschaftsreihen (`series(id, Zeitraum)`, ohne Zwischenspeicher der Logik)',
      '',
      `**Reihen (${list.filter((r) => r.type === 'series').length}):** ${tally(list.filter((r) => r.type === 'series'))}`,
      '',
      '| Reihe | Zeitraum | Zustand | Dauer | Quelle | Letzter Wert | Stand / Grund |',
      '|---|---|---|---|---|---|---|',
      ...list.filter((r) => r.type === 'series').map((r) => `| \`${cell(r.id)}\` | ${cell(r.range)} | ${cell(stateText(r))} | ${fmtMs(r.ms)} | ${cell([r.source, ...(r.fallbackFrom?.length ? [`Ersatz für ${r.fallbackFrom.map((f) => `${f.sourceId ?? f} (${f.kind ?? ""})`).join(', ')}`] : [])].filter(Boolean).join(' · '))} | ${cell(r.latest ? `${r.latest.period}: ${r.latest.value}${r.unit ? ` ${r.unit}` : ''}` : '')} | ${cell(short(r.reason ?? r.message ?? [r.delay, r.stale ? 'veraltet' : '', r.missing ? `${r.missing} Lücken` : ''].filter(Boolean).join('; '), 200))} |`),
      '',
    ] : []),
    '### Vom Kern abgelehnte Adressen (`forbidden_host`)',
    '',
    ...(forbidden.length ? forbidden.map((u) => `- \`${u}\``) : ['Keine.']),
    '',
    `Abrufe je Host an diesem Tag (alle Läufe): ${Object.entries(info.hostsUsedToday).filter(([h]) => CAPS[h]).map(([h, n]) => `${h} ${n}/${CAPS[h]}`).join(', ') || '–'}`,
    '<!-- live-check:end -->',
  ];
  const block = lines.join('\n');
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '# Live-Prüfung aller Quellen und Ebenen\n\n<!-- live-check:start -->\n<!-- live-check:end -->\n';
  const a = text.indexOf('<!-- live-check:start');
  const b = text.indexOf('<!-- live-check:end -->');
  text = a >= 0 && b > a ? text.slice(0, a) + block + text.slice(b + '<!-- live-check:end -->'.length) : `${text.trimEnd()}\n\n${block}\n`;
  writeFileSync(file, text);
}

/* ── Ablauf: Quellen und die Ebenen, die sie zuerst nutzen, nebeneinander (der Cache des Kerns trägt) ── */
const results = [];
const wanted = (id) => !ONLY || ONLY.has(id);
const layersBySource = new Map();
for (const l of registry.layers.values()) {
  const first = l.sourceIds[0] ?? '';
  if (!layersBySource.has(first)) layersBySource.set(first, []);
  layersBySource.get(first).push(l);
}
const doneLayers = new Set();
const runLayer = async (l) => {
  if (doneLayers.has(l.id) || !wanted(l.id) || SOURCES_ONLY) return;
  doneLayers.add(l.id);
  const r = await checkLayer(l);
  results.push(r);
  console.log(`Ebene  ${l.id.padEnd(28)} ${r.state.padEnd(9)} ${r.count ?? ''} ${r.ms} ms ${r.message ?? r.reason ?? ''}`.slice(0, 220));
};
for (const def of registry.sources.values()) {
  if (wanted(def.id) && !LAYERS_ONLY) {
    const r = await checkSource(def);
    results.push(r);
    console.log(`Quelle ${def.id.padEnd(28)} ${r.state.padEnd(9)} ${r.count ?? ''} ${r.ms} ms ${r.message}`.slice(0, 220));
  }
  for (const l of layersBySource.get(def.id) ?? []) await runLayer(l);
}
for (const l of registry.layers.values()) await runLayer(l);

/* ── Wirtschaftsreihen (Pink Sheet, EZB, Eurostat, SMARD … laufen nur über `series()`, nicht über eine Ebene) ── */
if (!SOURCES_ONLY && !LAYERS_ONLY && !args.includes('--no-series')) {
  let econ = null;
  try { econ = await load('/src/modules/economy/logic/index.ts'); } catch (e) { problems.push(`Wirtschaftslogik nicht geladen: ${e.message}`); }
  for (const def of econ?.SERIES ?? []) {
    if (!wanted(`series:${def.id}`) && !(ONLY && ONLY.has('series'))) continue;
    const ranges = econ.rangesFor(def.id);
    const range = ranges.includes('1Y') ? '1Y' : ranges[0] ?? '1Y';
    const rec = begin('series', def.id);
    const t0 = Date.now();
    let row;
    try {
      const r = await withTimeout(econ.series(def.id, range, { fresh: true }), CHECK_TIMEOUT_MS, 'Reihe');
      const latest = r.latest ?? r.points?.at(-1) ?? null;
      row = {
        state: r.status === 'ok' ? 'ok' : r.status === 'empty' ? 'empty' : r.status === 'unavailable' ? 'unusable' : 'failed',
        count: r.points?.length ?? 0, range, source: r.source?.id ?? null, fallbackFrom: r.fallbackFrom ?? [],
        latest: latest ? { period: latest.period ?? iso(latest.t), value: latest.v } : null, unit: r.unit ?? null,
        delay: r.delay?.status?.de ?? null, stale: r.delay?.stale ?? false, missing: r.missing?.length ?? 0,
        reason: r.reason?.de ?? null,
      };
    } catch (e) {
      row = { state: e?.kind === 'missing_secret' ? 'key' : KIND_STATE[e?.kind] ?? 'failed', kind: e?.kind ?? null, range, message: short(e?.message ?? String(e), 400), httpStatus: e?.status ?? null };
    }
    const net = netSummary(rec);
    if (net.forbidden.length) row.state = 'forbidden';
    dump(rec);
    current = null;
    const out = { type: 'series', id: def.id, name: def.name?.de ?? def.id, ms: Date.now() - t0, net, ...row };
    results.push(out);
    console.log(`Reihe  ${def.id.padEnd(28)} ${out.state.padEnd(9)} ${out.count ?? ''} ${out.ms} ms ${out.latest ? `${out.latest.period}: ${out.latest.value}` : out.message ?? out.reason ?? ''}`.slice(0, 220));
  }
}

/* ── Ausgabe ──────────────────────────────────────────────────────────── */
mkdirSync(OUT, { recursive: true });
const jsonFile = path.join(OUT, 'live-check.json');
let merged = results;
// Eine wegen Kontingentschutz übersprungene Prüfung ersetzt kein früheres echtes Ergebnis
if (!ONLY && existsSync(jsonFile)) {
  const prev = new Map(JSON.parse(readFileSync(jsonFile, 'utf8')).results.map((r) => [`${r.type}:${r.id}`, r]));
  merged = results.map((r) => { const p = prev.get(`${r.type}:${r.id}`); return r.state === 'skipped' && p && p.state !== 'skipped' ? { ...p, keptFromEarlierRun: true } : r; });
}
if (ONLY && existsSync(jsonFile)) {
  const prev = JSON.parse(readFileSync(jsonFile, 'utf8'));
  const fresh = new Map(results.map((r) => [`${r.type}:${r.id}`, r]));
  merged = prev.results.map((r) => fresh.get(`${r.type}:${r.id}`) ?? r);
  for (const [k, r] of fresh) if (!prev.results.some((p) => `${p.type}:${p.id}` === k)) merged.push(r);
}
const runInfo = { at: new Date().toISOString(), bridge: BRIDGE, sources: registry.sources.size, layers: registry.layers.size, problems, bypass, hostsUsedToday: state.hosts, only: ONLY ? [...ONLY] : null };
writeFileSync(jsonFile, JSON.stringify({ run: runInfo, results: merged }, null, 1));
writeMarkdown(path.join(OUT, 'live-check.md'), merged, runInfo);
console.log(`\n${results.length} Prüfungen, Ergebnis: ${jsonFile}${DUMP ? `, ${dumpCount} Rohantworten in ${DUMP}` : ''}`);
if (bypass.length) console.log(`Abrufe am Kern vorbei: ${bypass.length}\n  ${bypass.slice(0, 10).join('\n  ')}`);
await vite.close();
process.exit(0);
