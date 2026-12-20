/**
 * Freigabeliste des Rust-Kerns gegen die tatsächlichen Abrufe der App.
 *
 * `crates/gotham-core/hosts.json` gibt Hosts für `net.fetch` frei, `secrets.json` bindet Schlüssel an Hosts (beide per `include_str!`).
 * Erfasst wird jeder Abruf über den Kern, auf zwei Wegen:
 *  1. Ausführen: Verbindungstest jeder Quelle (`src/sources/*.source.ts`), Laden jeder Ebene (`src/layers/*.layers.ts`) in vier
 *     Ausschnitten samt Rasterebenen, ein Lauf jeder Aufgabe jedes Hintergrunddienstes (`src/modules/<m>/logic/service.ts`) und die
 *     Prüfung jeder Kamera. Der Kern ist nachgebildet: Jede Anfrage wird notiert und scheitert mit „keine Verbindung“;
 *     alle Schlüssel gelten als hinterlegt, alle Quellen als aktiv.
 *  2. Lesen: jede Stelle `fetchSource(…)` und `rpc('net.fetch', …)` in `src/sources`, `src/layers` und `src/modules/<m>/logic`,
 *     deren Adresse sich aus Text und Konstanten ergibt, auch über importierte Helfer (`youtubeOembedUrl`). So zählen auch
 *     Abrufe, die erst auf Klick laufen (`loadDwdWarnapp`).
 * Neue Quellen, Ebenen und Dienste erfasst der Test ohne Änderung. Der Kern prüft bei Weiterleitungen jeden Schritt gegen die
 * Liste (`net.rs`, `send_follow`); bekannte Ziele stehen in REDIRECTS.
 *
 * Hosts geteilter Dienste (SHARED) bedienen viele Kunden unter einem Namen, etwa jeden öffentlichen S3-Bucket unter
 * `s3.amazonaws.com/<bucket>/`. Sie sind nur mit `pathPrefix` zulässig; der Kern prüft den Pfad bei jedem Schritt einer
 * Weiterleitung (`HostRule::allows_path`). Jeder Pfad, den die App dort abruft, muss unter einem der Präfixe liegen.
 *
 * Kandidatenliste vor dem Schreiben prüfen: `GOTHAM_HOSTS_FILE=/pfad/hosts.json npx vitest run tests/unit/hosts.test.ts`
 * (ebenso `GOTHAM_SECRETS_FILE`).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { BBox, LayerDef, ServiceDef, SourceDef } from '@/core/types';

/* ── Nachgebildeter Kern und Planer ───────────────────────────────────── */
interface Captured { url: string; headers: Record<string, string>; body: string; sourceId: string; via: string }
interface Job { id: string; run: (signal: AbortSignal) => unknown }

const core = vi.hoisted(() => ({
  requests: [] as Captured[],
  via: '',
  sourceIds: [] as string[],
  secretNames: [] as string[],
  jobs: [] as Job[],
}));

vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  const answers: Record<string, (a: any) => unknown> = {
    'net.fetch': (a) => {
      core.requests.push({
        url: String(a.url), headers: { ...(a.headers ?? {}) }, body: typeof a.body === 'string' ? a.body : '',
        sourceId: String(a.sourceId ?? ''), via: core.via,
      });
      throw new real.CoreError({ code: 'network', message: 'Test: kein Netz' });
    },
    'secrets.status': () => core.secretNames.map((name) => ({ name, present: true, hint: null, hosts: [] })),
    'repo.list': (a) => (a.table === 'sources' ? core.sourceIds.map((id) => ({ id, enabled: 1 })) : []),
    'repo.get': () => null,
    'repo.count': () => 0,
    'repo.upsert': (a) => a.row,
    'repo.upsert_many': (a) => ({ count: a.rows?.length ?? 0 }),
    'repo.delete': () => null,
    'settings.all': () => ({}),
    'settings.set': () => null,
    'events.upsert_many': (a) => ({ inserted: a.events?.length ?? 0, updated: 0 }),
    'events.query': () => [],
    'events.histogram': () => [],
    'news.upsert_many': () => ({ inserted: 0, insertedIds: [] }),
  };
  return {
    ...real,
    rpc: async (cmd: string, args: unknown) => {
      const answer = answers[cmd];
      if (!answer) throw new real.CoreError({ code: 'internal', message: `Test: ${cmd} ist nicht nachgebildet` });
      return answer(args);
    },
  };
});

// Dienste melden Aufgaben an; der Test führt jede genau einmal aus, ohne auf Intervall oder Bedingung zu warten
vi.mock('@/core/scheduler', async (original) => ({
  ...(await original<typeof import('@/core/scheduler')>()),
  registerJob: (job: Job) => {
    core.jobs.push(job);
    return () => {};
  },
  runJob: async () => {},
}));

import { register, registry } from '@/core/registry-store';
import { testSource } from '@/core/source';

/* ── Dateien ──────────────────────────────────────────────────────────── */
interface HostRule { host: string; minIntervalMs: number; reason: string; pathPrefix?: string | string[]; http1Only?: boolean }
/** `oauth`: Zugangstoken, das der Kern selbst holt (Client Credentials) und unter diesem Namen einsetzt */
interface SecretDef { name: string; hosts: string[]; custom?: boolean; oauth?: { tokenUrl: string; clientId: string; clientSecret: string } }

const HOSTS_FILE = process.env.GOTHAM_HOSTS_FILE || 'crates/gotham-core/hosts.json';
const SECRETS_FILE = process.env.GOTHAM_SECRETS_FILE || 'crates/gotham-core/secrets.json';
const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

/**
 * Bekannte Weiterleitungen auf andere Hosts; der Kern verlangt auch für das Ziel eine Freigabe. Ein Ziel mit Pfad ist ein
 * gemessenes Beispiel: Es muss unter dem `pathPrefix` des Ziels liegen.
 */
const REDIRECTS: Record<string, string[]> = {
  // Bericht B: zdf.de/rss/zdf/nachrichten leitet auf zdfheute.de um
  'www.zdf.de': ['www.zdfheute.de'],
  // LIVE 18.12.2026: signierte Adressen der Sanktionslisten (Azure Blob, S3), Beispielpfade aus docs/review/live-check.md
  'scsanctions.un.org': ['unsolprodfiles.blob.core.windows.net/publiclegacyxmlfiles/EN/consolidatedLegacyByPRN.xml'],
  'sanctionslistservice.ofac.treas.gov': ['wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com/Published/x/2026-12-18/x/SDN.XML'],
};

/** Pakete aus docs/PLAN.md, für die Hosts der Startliste schon freigegeben bleiben. */
const PLANNED = ['S-AIR', 'S-SEA', 'S-DE', 'L-RES', 'L-AI'];
/** Freigegeben, aber noch von keinem Code abgerufen. Ein Eintrag fällt weg, sobald sein Paket den Host selbst nutzt. */
const RESERVED: Record<string, { pkg: string; why: string }> = {
  'api.anthropic.com': { pkg: 'L-AI', why: 'Claude-API für GOTHAM AI (Secret anthropic, Streaming über src/core/stream.ts)' },
  'en.wikipedia.org': { pkg: 'L-RES', why: 'Hintergrundinformationen zu Objekten (Anforderung 29), Bericht D' },
  'de.wikipedia.org': { pkg: 'L-RES', why: 'Hintergrundinformationen zu Objekten (Anforderung 29), Bericht D' },
  'www.wikidata.org': { pkg: 'L-RES', why: 'importFrom("wikidata"), Bericht D' },
  'query.wikidata.org': { pkg: 'L-RES', why: 'Wikidata-SPARQL für Objekte, auch Konflikte (S-GEO), Berichte B und D' },
  'api.gleif.org': { pkg: 'L-RES', why: 'importFrom("gleif"), LEI-Register, Bericht D' },
};

/**
 * Dienste, bei denen der Host allein nichts über den Anbieter der Daten sagt: Er steht im Pfad (Bucket, Repository,
 * Organisation). Ein Eintrag für einen solchen Host ohne `pathPrefix` gäbe die Inhalte aller Kunden frei.
 */
const SHARED = ['amazonaws.com', 'cloudfront.net', 'googleapis.com', 'github.io', 'githubusercontent.com', 'arcgis.com', 'blob.core.windows.net'];
const sharedService = (host: string) => SHARED.find((s) => host.replace(/^\*\./, '') === s || host.endsWith(`.${s}`));
const prefixesOf = (r: HostRule): string[] => (r.pathPrefix == null ? [] : Array.isArray(r.pathPrefix) ? r.pathPrefix : [r.pathPrefix]);
/** wie `HostRule::allows_path` in net.rs: „/a/“ deckt alles darunter, „/a“ ein ganzes Segment, also nicht „/a-2“ */
const allowsPath = (prefixes: string[], path: string) =>
  !prefixes.length || prefixes.some((p) => p.startsWith('/') && path.startsWith(p) && (p.endsWith('/') || path.length === p.length || path[p.length] === '/'));
/** wie `find_rule` in net.rs: genauer Host vor Platzhalter, längerer Platzhalter vor kürzerem */
const findRule = (list: HostRule[], host: string) =>
  list.filter((r) => ruleMatches(r.host, host)).sort((a, b) => (a.host.startsWith('*.') ? a.host.length : Infinity) - (b.host.startsWith('*.') ? b.host.length : Infinity)).at(-1);

/** wie `rule_matches` in net.rs: `*.example.org` deckt nur Subdomains, nicht example.org selbst */
const ruleMatches = (rule: string, host: string) =>
  rule.startsWith('*.') ? host.length > rule.length - 1 && host.endsWith(rule.slice(1)) : rule === host;

/** wie `normalize_host_input` in net.rs, ohne IP-Adressen und localhost */
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const validHost = (h: string, wildcard: boolean) => {
  const base = wildcard && h.startsWith('*.') ? h.slice(2) : h;
  const labels = base.split('.');
  return base.length <= 253 && labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^[\d.]+$/.test(base);
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase() || null;
  } catch {
    return null;
  }
};

/* ── Erfassung ────────────────────────────────────────────────────────── */
const usedBy = new Map<string, Set<string>>();
/** Host → Pfad → Fundstellen. `partial`: Der Pfad steht nur bis zu einer eingesetzten Variable im Quelltext. */
const usedPaths = new Map<string, Map<string, { where: Set<string>; partial: boolean }>>();
const usePath = (host: string, path: string, where: string, partial = false) => {
  if (!usedPaths.has(host)) usedPaths.set(host, new Map());
  const paths = usedPaths.get(host)!;
  if (!paths.has(path)) paths.set(path, { where: new Set(), partial });
  paths.get(path)!.where.add(where);
};
/** Abrufe am Kern vorbei; die Architektur verbietet sie, und der Test darf nie ins Netz */
const bypass: string[] = [];
const secretUses: { secret: string; host: string; where: string }[] = [];
const pathSecrets: string[] = [];
const notLoaded: string[] = [];

const use = (host: string, where: string) => {
  if (!usedBy.has(host)) usedBy.set(host, new Set());
  usedBy.get(host)!.add(where);
};
const placeholders = (text: string) =>
  [...text.replace(/%7B%7B/gi, '{{').replace(/%7D%7D/gi, '}}').matchAll(/\{\{secret:([A-Za-z0-9_]+)\}\}/g)].map((m) => m[1].toLowerCase());

/** Führt einen Prüfpfad aus. Fehler sind erwartet (der nachgebildete Kern hat kein Netz); nach 5 s geht es weiter. */
async function drive(via: string, work: () => unknown) {
  core.via = via;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.resolve().then(work), new Promise((resolve) => { timer = setTimeout(resolve, 5000); })]);
  } catch {
    // erwartet
  } finally {
    clearTimeout(timer);
  }
}

async function load<T>(modules: Record<string, () => Promise<{ default?: T[] }>>): Promise<[string, T[]][]> {
  const out: [string, T[]][] = [];
  for (const [path, importer] of Object.entries(modules)) {
    try {
      const mod = await importer();
      if (Array.isArray(mod.default)) out.push([path, mod.default]);
    } catch (e) {
      notLoaded.push(`${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

const NOW = Date.now();
const VIEWS: [string, BBox, number][] = [
  ['Deutschland', [5.5, 47.2, 15.5, 55.1], 6], ['Europa', [-25, 34, 45, 72], 4], ['Welt', [-180, -85, 180, 85], 2], ['Kiel', [10.05, 54.28, 10.22, 54.38], 13],
];

async function runApp() {
  const sources = await load(import.meta.glob<{ default?: SourceDef[] }>('/src/sources/*.source.ts'));
  const layers = await load(import.meta.glob<{ default?: LayerDef[] }>('/src/layers/*.layers.ts'));
  const services = await load(import.meta.glob<{ default?: ServiceDef[] }>('/src/modules/*/logic/service.ts'));
  for (const [path, defs] of sources) register('sources', defs, path);
  for (const [path, defs] of layers) register('layers', defs, path);

  const defs = [...registry.sources.values()];
  core.sourceIds = defs.map((d) => d.id);
  const declared = defs.flatMap((d) => [...(d.secrets ?? []), ...(d.optionalSecrets ?? [])]);
  core.secretNames = [...new Set([...declared, ...(readJson(SECRETS_FILE) as SecretDef[]).map((s) => s.name)])];

  for (const def of defs) await drive(`Quelle ${def.id} (Verbindungstest)`, () => testSource(def.id));
  for (const layer of registry.layers.values()) {
    for (const [view, bbox, zoom] of VIEWS) {
      const signal = new AbortController().signal;
      if (layer.load) await drive(`Ebene ${layer.id} (${view})`, () => layer.load!({ bbox, zoom, from: NOW - 86_400_000, to: NOW, live: true, signal }));
    }
    if (layer.raster) {
      await drive(`Ebene ${layer.id} (live)`, () => layer.raster!({ live: true, to: NOW }));
      await drive(`Ebene ${layer.id} (Rückblick)`, () => layer.raster!({ live: false, to: NOW - 3 * 3_600_000 }));
    }
  }
  for (const [path, list] of services) {
    for (const service of list) {
      const before = core.jobs.length;
      let stop: (() => void) | undefined;
      await drive(`Dienst ${service.id}`, () => { stop = service.start(); });
      for (const job of core.jobs.slice(before)) await drive(`Dienst ${service.id}, Aufgabe ${job.id}`, () => job.run(new AbortController().signal));
      try { stop?.(); } catch (e) { notLoaded.push(`${path}: Dienst ${service.id} nicht beendet: ${String(e)}`); }
    }
  }
  // Kameras prüft die Oberfläche beim Öffnen; ihre Bild- und Stream-Adressen stammen aus der Liste und den Anbietern
  try {
    const webcams = await import('@/modules/webcams/logic');
    const { groups } = webcams.useCatalog.getState();
    for (const camera of Object.values(groups).flat()) await drive(`Kameraprüfung ${camera.id}`, () => webcams.checkCamera(camera.id, { fresh: true }));
    // Objekterkennung: Rückfallbild eines Players über den Kern (YouTube-Live-Vorschaubild, FIX6)
    const still = await import('@/modules/cv/logic/still');
    for (const camera of Object.values(groups).flat().filter((c) => webcams.frameOriginOf(c).remote)) {
      await drive(`Rückfallbild ${camera.id}`, () => still.remoteFrame({ id: camera.id, analysisAllowed: true }));
    }
  } catch (e) {
    notLoaded.push(`@/modules/webcams/logic: ${e instanceof Error ? e.message : String(e)}`);
  }

  for (const r of core.requests) {
    const host = hostOf(r.url);
    const where = `${r.via} [${r.sourceId}]`;
    if (!host) continue;
    use(host, where);
    try {
      usePath(host, new URL(r.url).pathname, where);
    } catch {
      // ungültige Adresse lehnt der Kern ab
    }
    for (const s of [...placeholders(r.url), ...Object.values(r.headers).flatMap(placeholders), ...placeholders(r.body)]) secretUses.push({ secret: s, host, where });
    try {
      const u = new URL(r.url);
      if (placeholders(`${u.username}${u.password}${u.pathname}${u.hash}`).length) pathSecrets.push(`${r.url} (${where})`);
    } catch {
      // ungültige Adresse lehnt der Kern ab
    }
  }
}

/* ── Quelltext lesen ──────────────────────────────────────────────────── */
const CODE = import.meta.glob<string>(
  ['/src/sources/**/*.ts', '/src/layers/**/*.ts', '/src/modules/*/logic/**/*.ts', '!/src/**/*.test.ts', '!/src/**/*.d.ts'],
  { query: '?raw', import: 'default', eager: true },
);

interface Tok { k: 'str' | 'tpl' | 'id' | 'op' | 're'; v: string; at: number }
interface Ctx { file: string; code: string; toks: Tok[]; boundaries: number[]; bindings: Map<string, { from: string; name: string }> }

const ID = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUM = /\d[\w.]*/y;
const OP = /=>|\.\.\.|\?\?=?|\?\.(?!\d)|===?|!==?|<=|>=|&&|\|\||[-+*%&|^]=|\S/y;
const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'else', 'do']);
const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const isOpen = (t?: Tok) => t?.k === 'op' && t.v in OPEN;
const isClose = (t?: Tok) => t?.k === 'op' && (t.v === ')' || t.v === ']' || t.v === '}');

function skipQuoted(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === s[i] || s[j] === '\n') return j + 1;
  }
  return s.length;
}
function skipTemplate(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '`') return j + 1;
    else if (s[j] === '$' && s[j + 1] === '{') j = skipBraces(s, j + 1) - 1;
  }
  return s.length;
}
/** `i` zeigt auf „{“; Ergebnis ist die Stelle hinter der passenden „}“ */
function skipBraces(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "'" || c === '"') j = skipQuoted(s, j) - 1;
    else if (c === '`') j = skipTemplate(s, j) - 1;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return s.length;
}
function skipRegex(s: string, i: number): number {
  let inClass = false;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '\n') return j;
    else if (c === '/' && !inClass) {
      let k = j + 1;
      while (/[a-z]/i.test(s[k] ?? '')) k++;
      return k;
    }
  }
  return s.length;
}

function tokenize(s: string, offset = 0): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && s[i + 1] === '/') { const e = s.indexOf('\n', i); i = e < 0 ? s.length : e; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    const prev = out.at(-1);
    let end: number;
    let k: Tok['k'];
    if (c === "'" || c === '"') { end = skipQuoted(s, i); k = 'str'; }
    else if (c === '`') { end = skipTemplate(s, i); k = 'tpl'; }
    else if (c === '/' && (!prev || (prev.k === 'op' && !isClose(prev)) || (prev.k === 'id' && REGEX_AFTER.has(prev.v)))) { end = skipRegex(s, i); k = 're'; }
    else {
      const re = [ID, NUM, OP].find((r) => { r.lastIndex = i; return r.test(s); })!;
      end = re.lastIndex;
      k = re === ID ? 'id' : 'op';
    }
    out.push({ k, v: s.slice(i, end), at: offset + i });
    i = end;
  }
  return out;
}

/** Index der passenden schließenden Klammer zu `toks[i]` */
function closing(toks: Tok[], i: number): number {
  let depth = 0;
  for (let j = i; j < toks.length; j++) {
    if (isOpen(toks[j])) depth++;
    else if (isClose(toks[j]) && --depth === 0) return j;
  }
  return toks.length;
}
/** Ausdruck ab `from` bis zum ersten Komma, Semikolon oder zur schließenden Klammer derselben Ebene */
function expressionAt(toks: Tok[], from: number): Tok[] {
  let depth = 0;
  let j = from;
  for (; j < toks.length; j++) {
    const t = toks[j];
    if (isOpen(t)) depth++;
    else if (isClose(t)) { if (depth === 0) break; depth--; }
    else if (depth === 0 && t.k === 'op' && (t.v === ',' || t.v === ';')) break;
  }
  return toks.slice(from, j);
}

function moduleFile(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = `/src/${spec.slice(2)}`;
  else if (spec.startsWith('.')) {
    const parts = from.split('/').slice(0, -1);
    for (const p of spec.split('/')) {
      if (p === '..') parts.pop();
      else if (p !== '.') parts.push(p);
    }
    base = parts.join('/');
  } else return null;
  return [base, `${base}.ts`, `${base}/index.ts`].find((f) => f in CODE) ?? null;
}

const contexts = new Map<string, Ctx | null>();
function ctxOf(file: string): Ctx | null {
  if (contexts.has(file)) return contexts.get(file)!;
  const code = CODE[file];
  let ctx: Ctx | null = null;
  if (code != null) {
    const toks = tokenize(code);
    // Zeilen, die in Spalte 0 eine neue Anweisung beginnen, trennen die Gültigkeitsbereiche lokaler Konstanten
    const boundaries: number[] = [];
    for (const m of code.matchAll(/^(?![\s})\]/*]).+/gm)) boundaries.push(m.index);
    const bindings = new Map<string, { from: string; name: string }>();
    for (let i = 0; i < toks.length; i++) {
      if ((toks[i].v !== 'import' && toks[i].v !== 'export') || toks[i + 1]?.v !== '{') continue;
      const end = closing(toks, i + 1);
      if (toks[end + 1]?.v !== 'from' || toks[end + 2]?.k !== 'str') continue;
      const target = moduleFile(file, toks[end + 2].v.slice(1, -1));
      if (!target) continue;
      for (const part of expressionList(toks.slice(i + 2, end))) {
        const names = part.filter((t) => t.k === 'id' && t.v !== 'type');
        const asIndex = names.findIndex((t) => t.v === 'as');
        const [name, local] = asIndex > 0 ? [names[asIndex - 1].v, names[asIndex + 1]?.v] : [names[0]?.v, names[0]?.v];
        if (name && local) bindings.set(local, { from: target, name });
      }
    }
    ctx = { file, code, toks, boundaries, bindings };
  }
  contexts.set(file, ctx);
  return ctx;
}
function expressionList(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [[]];
  for (const t of toks) if (t.v === ',') out.push([]); else out.at(-1)!.push(t);
  return out.filter((p) => p.length);
}

interface Def { at: number; init: number; fn: boolean }
/** Definitionen von `name`: `const|let|var name = …` und `function name(…)` */
function definitions(ctx: Ctx, name: string): Def[] {
  const out: Def[] = [];
  const { toks } = ctx;
  for (let i = 1; i < toks.length; i++) {
    if (toks[i].k !== 'id' || toks[i].v !== name) continue;
    const kw = toks[i - 1].v;
    if (kw === 'function') { out.push({ at: toks[i - 1].at, init: i + 1, fn: true }); continue; }
    if (kw !== 'const' && kw !== 'let' && kw !== 'var') continue;
    let j = i + 1;
    if (toks[j]?.v === ':') { // Typangabe überspringen
      let depth = 0;
      for (j++; j < toks.length; j++) {
        if (isOpen(toks[j]) || toks[j].v === '<') depth++;
        else if (isClose(toks[j]) || toks[j].v === '>') depth--;
        else if (depth <= 0 && toks[j].v === '=') break;
      }
    }
    if (toks[j]?.v === '=') out.push({ at: toks[i - 1].at, init: j + 1, fn: false });
  }
  return out;
}
const moduleLevel = (ctx: Ctx, at: number) =>
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?$/.test(ctx.code.slice(ctx.code.lastIndexOf('\n', at - 1) + 1, at));
/** Nächste Definition vor `at` im selben Gültigkeitsbereich, sonst eine auf Modulebene */
function pick(ctx: Ctx, name: string, at: number): Def | null {
  const defs = definitions(ctx, name);
  const visible = defs.filter((d) => d.at < at && (moduleLevel(ctx, d.at) || !ctx.boundaries.some((b) => b > d.at && b <= at)));
  return visible.at(-1) ?? defs.find((d) => moduleLevel(ctx, d.at)) ?? null;
}

/** Erster Ausdruck nach `=>` bzw. jeder `return`-Ausdruck einer Funktion, deren Rumpf bei `toks[from]` beginnt */
function results(toks: Tok[], from: number, fn: boolean): Tok[][] {
  let j = from;
  if (fn) j = closing(toks, from); // function name(…) {…}
  else {
    if (toks[j]?.v === 'async') j++;
    if (toks[j]?.v === '<') while (j < toks.length && toks[j].v !== '>') j++;
    if (toks[j]?.v === '>') j++;
    if (toks[j]?.v === '(') j = closing(toks, j) + 1;
    for (let depth = 0; j < toks.length; j++) {
      if (isOpen(toks[j])) depth++;
      else if (isClose(toks[j])) { if (--depth < 0) return []; }
      else if (depth === 0 && (toks[j].v === '=>' || toks[j].v === ';' || ['const', 'let', 'function', 'export'].includes(toks[j].v))) break;
    }
    if (toks[j]?.v !== '=>') return [];
  }
  while (toks[j] && toks[j].v !== '{' && toks[j].v !== '=>') j++;
  const body = toks[j]?.v === '=>' ? j + 1 : j;
  if (toks[body]?.v !== '{') return [expressionAt(toks, body)];
  const end = closing(toks, body);
  const out: Tok[][] = [];
  for (let i = body + 1; i < end; i++) if (toks[i].k === 'id' && toks[i].v === 'return') out.push(expressionAt(toks, i + 1));
  return out;
}
const isFunction = (toks: Tok[], init: number) => {
  let j = init;
  if (toks[j]?.v === 'async') j++;
  if (toks[j]?.v === '<' || toks[j]?.v === '(') return results(toks, init, false).length > 0;
  return toks[j]?.k === 'id' && toks[j + 1]?.v === '=>';
};

/** Pfade aus dem Quelltext, während `scanSites` läuft: [Host, Pfad, endet an einer Variable] */
let literalPaths: [string, string, boolean][] = [];
function hostsOfText(text: string): string[] {
  const m = /^https?:\/\/([^/?#:'"`$\s]+)(?::\d+)?([^?#'"`$\s]*)(.?)/i.exec(text);
  if (!m) return [];
  const host = m[1].toLowerCase().replace(/\.$/, '');
  // Kachelvorlagen ({z}/{x}/{y}) und Adressen bis zur ersten eingesetzten Variable zählen mit dem festen Anfang
  const fixed = m[2].split('{')[0];
  literalPaths.push([host, fixed || '/', m[3] === '$' || fixed !== m[2]]);
  return [host];
}

/** Hosts, die ein Ausdruck ergeben kann; leer, wenn er erst zur Laufzeit feststeht */
function resolve(expr: Tok[], ctx: Ctx, depth = 0): string[] {
  if (!expr.length || depth > 8) return [];
  const top: number[] = [];
  for (let i = 0, d = 0; i < expr.length; i++) {
    if (isOpen(expr[i])) d++;
    else if (isClose(expr[i])) d--;
    else if (d === 0 && expr[i].k === 'op' && ['?', ':', '??', '||'].includes(expr[i].v)) top.push(i);
  }
  if (top.length) {
    // a ? b : c, a ?? b, a || b: jede Möglichkeit zählt, die Bedingung nicht
    const ternary = expr[top[0]].v === '?';
    const cuts = [-1, ...top, expr.length];
    return cuts.slice(0, -1).flatMap((c, n) => (ternary && n === 0 ? [] : resolve(expr.slice(c + 1, cuts[n + 1]), ctx, depth + 1)));
  }
  const [t, next] = expr;
  if (t.k === 'str') return hostsOfText(t.v.slice(1, -1));
  if (t.k === 'tpl') {
    const body = t.v.slice(1);
    if (!body.startsWith('${')) return hostsOfText(body);
    const end = skipBraces(body, 1);
    const before = literalPaths.length;
    const hosts = resolve(tokenize(body.slice(2, end - 1), t.at + 3), ctx, depth + 1);
    // `${BASE}/dienst/abfrage?…`: der feste Text hinter der Konstante gehört zum Pfad
    const rest = /^[^?#`$\s]*(.?)/.exec(body.slice(end))!;
    for (const entry of literalPaths.slice(before)) {
      if (entry[2]) continue;
      const more = rest[0].slice(0, rest[0].length - rest[1].length).split('{')[0];
      entry[1] = `${entry[1].replace(/\/$/, more.startsWith('/') ? '' : '/')}${more}`;
      entry[2] = rest[1] === '$' || more !== rest[0].slice(0, rest[0].length - rest[1].length);
    }
    return hosts;
  }
  if (t.k === 'op' && t.v === '(') return resolve(expr.slice(1, closing(expr, 0)), ctx, depth + 1);
  if (t.k !== 'id' || next?.v === '.' || next?.v === '?.' || next?.v === '[') return []; // Feld eines Objekts: nur zur Laufzeit bekannt
  return valueOf(t.v, ctx, t.at, next?.v === '(' || next?.v === '<', depth + 1);
}
function valueOf(name: string, ctx: Ctx, at: number, called: boolean, depth: number): string[] {
  const def = pick(ctx, name, at);
  if (def) {
    if (called) return results(ctx.toks, def.init, def.fn).flatMap((e) => resolve(e, ctx, depth));
    return def.fn || isFunction(ctx.toks, def.init) ? [] : resolve(expressionAt(ctx.toks, def.init), ctx, depth);
  }
  const bound = ctx.bindings.get(name);
  const target = bound && ctxOf(bound.from);
  return target ? valueOf(bound.name, target, Infinity, called, depth + 1) : [];
}

interface Site { file: string; line: number; hosts: string[]; secrets: string[] }
function scanSites(): Site[] {
  const sites: Site[] = [];
  for (const file of Object.keys(CODE)) {
    const ctx = ctxOf(file)!;
    const { toks, code } = ctx;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k !== 'id' || toks[i - 1]?.v === '.' || toks[i - 1]?.v === 'function') continue;
      let open = -1;
      if (t.v === 'fetchSource') {
        open = i + 1;
        if (toks[open]?.v === '<') { while (open < toks.length && toks[open].v !== '>') open++; open++; }
        if (toks[open]?.v !== '(') continue;
      } else if (t.v === 'rpc' && toks[i + 1]?.v === '(' && toks[i + 2]?.k === 'str' && toks[i + 2].v.slice(1, -1) === 'net.fetch') open = i + 1;
      else continue;
      const close = closing(toks, open);
      let expr: Tok[] | null = null;
      const stack: string[] = [];
      for (let j = open + 1; j < close && !expr; j++) {
        const tok = toks[j];
        if (isOpen(tok)) stack.push(tok.v);
        else if (isClose(tok)) stack.pop();
        else if (stack.length === 1 && stack[0] === '{' && tok.k === 'id' && tok.v === 'url' && (toks[j - 1].v === '{' || toks[j - 1].v === ',')) {
          if (toks[j + 1]?.v === ':') expr = expressionAt(toks, j + 2);
          else if (toks[j + 1]?.v === ',' || toks[j + 1]?.v === '}') expr = [tok];
        }
      }
      const text = code.slice(t.at, toks[close]?.at ?? code.length);
      const line = code.slice(0, t.at).split('\n').length;
      literalPaths = [];
      const hosts = [...new Set(expr ? resolve(expr, ctx) : [])];
      for (const [host, path, partial] of literalPaths) usePath(host, path, `${file.slice(1)}:${line}`, partial);
      sites.push({ file: file.slice(1), line, hosts, secrets: placeholders(text) });
    }
  }
  return sites;
}

/* ── Prüfungen ────────────────────────────────────────────────────────── */
let rules: HostRule[] = [];
let secrets: SecretDef[] = [];
let sites: Site[] = [];

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    // Gebündelte Dateien (relative Adressen) sind kein Abruf einer Datenquelle
    if (/^https?:\/\//i.test(url)) bypass.push(`${url} (${core.via})`);
    throw new TypeError('Test: kein Netz');
  });
  rules = readJson(HOSTS_FILE) as HostRule[];
  secrets = readJson(SECRETS_FILE) as SecretDef[];
  await runApp();
  sites = scanSites();
  for (const s of sites) {
    for (const host of s.hosts) {
      use(host, `${s.file}:${s.line}`);
      for (const secret of s.secrets) secretUses.push({ secret, host, where: `${s.file}:${s.line}` });
    }
  }
  for (const [from, targets] of Object.entries(REDIRECTS)) {
    if (!usedBy.has(from)) continue;
    for (const target of targets) {
      const slash = target.indexOf('/');
      const to = slash < 0 ? target : target.slice(0, slash);
      use(to, `Weiterleitung von ${from}`);
      if (slash >= 0) usePath(to, target.slice(slash), `Weiterleitung von ${from}`);
    }
  }
  // Zugangstoken holt der Kern selbst, sobald ein Abruf den Platzhalter nennt: Der Token-Endpunkt wird damit abgerufen
  for (const def of secrets.filter((s) => s.oauth)) {
    if (!secretUses.some((u) => u.secret === def.name)) continue;
    const url = new URL(def.oauth!.tokenUrl);
    use(url.hostname, `Token ${def.name} (Kern)`);
    usePath(url.hostname, url.pathname, `Token ${def.name} (Kern)`);
    for (const s of [def.oauth!.clientId, def.oauth!.clientSecret]) secretUses.push({ secret: s, host: url.hostname, where: `Token ${def.name} (Kern)` });
  }
}, 120_000);

const listing = (hosts: string[]) =>
  hosts.map((h) => {
    const where = [...(usedBy.get(h) ?? [])];
    return `  - ${h}  ← ${where.slice(0, 3).join('; ')}${where.length > 3 ? ` (+${where.length - 3})` : ''}`;
  }).join('\n');

describe('Freigabe der Hosts', () => {
  it('(d) hosts.json ist gültig und nennt jeden Host einmal', () => {
    const raw = readJson(HOSTS_FILE);
    expect(Array.isArray(raw), `${HOSTS_FILE} ist keine Liste`).toBe(true);
    const bad = (raw as unknown[]).flatMap((r, i) => {
      const e = r as Partial<HostRule> & Record<string, unknown>;
      const errs: string[] = [];
      if (typeof e?.host !== 'string' || e.host !== e.host.trim().toLowerCase() || !validHost(e.host, true)) errs.push(`host ${JSON.stringify(e?.host)} ungültig`);
      if (!Number.isSafeInteger(e?.minIntervalMs) || (e.minIntervalMs as number) < 0) errs.push('minIntervalMs fehlt oder ist negativ');
      if (typeof e?.reason !== 'string' || !e.reason.trim()) errs.push('reason fehlt');
      if (e?.pathPrefix != null) {
        const list = Array.isArray(e.pathPrefix) ? e.pathPrefix : [e.pathPrefix];
        // mindestens ein ganzes Segment, ohne Punktsegmente, Query oder Kodierung: der Kern vergleicht den Pfad der Adresse zeichengenau
        const ok = (p: unknown) => typeof p === 'string' && /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(p) && !p.split('/').some((seg) => seg === '.' || seg === '..');
        if (!list.length || !list.every(ok)) errs.push(`pathPrefix ${JSON.stringify(e.pathPrefix)} ungültig (Pfad ab „/“ mit mindestens einem Segment, einzeln oder als Liste)`);
      }
      if (e?.http1Only != null && e.http1Only !== true) errs.push('http1Only nur als true');
      const extra = Object.keys(e ?? {}).filter((k) => !['host', 'minIntervalMs', 'reason', 'pathPrefix', 'http1Only'].includes(k));
      if (extra.length) errs.push(`unbekannte Felder ${extra.join(', ')}`);
      return errs.length ? [`Eintrag ${i}: ${errs.join(', ')}`] : [];
    });
    expect(bad, bad.join('\n')).toEqual([]);
    const seen = new Set<string>();
    const twice = rules.map((r) => r.host).filter((h) => seen.size === seen.add(h).size);
    expect(twice, `doppelt in ${HOSTS_FILE}: ${twice.join(', ')}`).toEqual([]);
  });

  it('(d) secrets.json ist gültig, Namen und Hosts je einmal', () => {
    const raw = readJson(SECRETS_FILE);
    expect(Array.isArray(raw), `${SECRETS_FILE} ist keine Liste`).toBe(true);
    const bad = (raw as unknown[]).flatMap((r, i) => {
      const e = r as Partial<SecretDef> & Record<string, unknown>;
      const errs: string[] = [];
      // Der Kern schreibt Namen aus Platzhaltern klein und vergleicht dann genau
      if (typeof e?.name !== 'string' || !/^[a-z0-9_]+$/.test(e.name)) errs.push(`name ${JSON.stringify(e?.name)} ungültig`);
      if (!Array.isArray(e?.hosts) || e.hosts.some((h) => typeof h !== 'string' || !validHost(h, false))) errs.push('hosts ungültig (genaue Hosts, keine Platzhalter)');
      else if (new Set(e.hosts).size !== e.hosts.length) errs.push('Host doppelt');
      if (e?.custom != null && typeof e.custom !== 'boolean') errs.push('custom ist kein Wahrheitswert');
      if (e?.custom && e.hosts?.length) errs.push('eigene Schlüssel bekommen ihre Hosts aus den Einstellungen');
      if (e?.oauth != null) {
        // Token-Endpunkt über https, freigegeben, und Kennung und Geheimnis sind gespeicherte Schlüssel, die an dessen Host gebunden sind
        const o = e.oauth as Partial<NonNullable<SecretDef['oauth']>> & Record<string, unknown>;
        let host = '';
        try { const u = new URL(String(o.tokenUrl)); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* unten gemeldet */ }
        if (!host) errs.push('oauth.tokenUrl ist keine https-Adresse');
        else if (!rules.some((r) => ruleMatches(r.host, host))) errs.push(`oauth.tokenUrl: ${host} fehlt in ${HOSTS_FILE}`);
        for (const k of ['clientId', 'clientSecret'] as const) {
          const ref = secrets.find((s) => s.name === o[k]);
          if (!ref || ref.oauth || ref.custom) errs.push(`oauth.${k} nennt keinen gespeicherten Schlüssel`);
          else if (host && !ref.hosts.includes(host)) errs.push(`oauth.${k}: ${ref.name} ist nicht an ${host} gebunden`);
        }
        if (e.custom) errs.push('ein Zugangstoken ist kein eigener Schlüssel');
        const extraOauth = Object.keys(o).filter((k) => !['tokenUrl', 'clientId', 'clientSecret'].includes(k));
        if (extraOauth.length) errs.push(`unbekannte Felder oauth.${extraOauth.join(', oauth.')}`);
      }
      const extra = Object.keys(e ?? {}).filter((k) => !['name', 'hosts', 'custom', 'oauth'].includes(k));
      if (extra.length) errs.push(`unbekannte Felder ${extra.join(', ')}`);
      return errs.length ? [`Eintrag ${i}: ${errs.join(', ')}`] : [];
    });
    expect(bad, bad.join('\n')).toEqual([]);
    const seen = new Set<string>();
    const twice = secrets.map((s) => s.name).filter((n) => seen.size === seen.add(n).size);
    expect(twice, `doppelt in ${SECRETS_FILE}: ${twice.join(', ')}`).toEqual([]);
  });

  it('erfasst die Abrufe der App', () => {
    // Schutz gegen einen stillen Ausfall der Erfassung: ohne Abrufe wäre (a) immer grün
    expect(core.requests.length, notLoaded.join('\n')).toBeGreaterThan(100);
    expect(sites.filter((s) => s.hosts.length).length).toBeGreaterThan(10);
    expect(notLoaded, `Nicht geladen, Hosts nur aus dem Quelltext erfasst:\n${notLoaded.join('\n')}`).toEqual([]);
    expect(bypass, `Abrufe am Kern vorbei (fetch statt net.fetch):\n${bypass.join('\n')}`).toEqual([]);
  });

  it('(a) jeder Host, den die App über den Kern abruft, ist freigegeben', () => {
    const missing = [...usedBy.keys()].filter((h) => !rules.some((r) => ruleMatches(r.host, h))).sort();
    expect(missing, `${missing.length} Host(s) werden über den Kern abgerufen, fehlen aber in ${HOSTS_FILE}:\n${listing(missing)}`).toEqual([]);
  });

  it('(b) jeder Eintrag wird abgerufen oder ist begründet reserviert', () => {
    const unused = rules.filter((r) => ![...usedBy.keys()].some((h) => ruleMatches(r.host, h)) && !RESERVED[r.host]);
    expect(unused.map((r) => r.host), `${unused.length} Eintrag/Einträge in ${HOSTS_FILE} ruft kein Code ab:\n${unused.map((r) => `  - ${r.host} (${r.reason})`).join('\n')}`).toEqual([]);
    const stale = Object.entries(RESERVED).filter(([h, r]) => !rules.some((x) => x.host === h) || !PLANNED.includes(r.pkg)).map(([h]) => h);
    expect(stale, `Reservierung ohne Eintrag oder ohne geplantes Paket: ${stale.join(', ')}`).toEqual([]);
  });

  it('(c) jedes verwendete Secret ist an den Host gebunden, an den es geht', () => {
    const byName = new Map(secrets.map((s) => [s.name, s]));
    const problems = new Set<string>();
    const pairs = new Map<string, string[]>();
    for (const u of secretUses) pairs.set(`${u.secret} ${u.host}`, [...(pairs.get(`${u.secret} ${u.host}`) ?? []), u.where]);
    for (const [pair, where] of pairs) {
      const [secret, host] = pair.split(' ');
      const def = byName.get(secret);
      const at = `${where.slice(0, 2).join('; ')}${where.length > 2 ? ` (+${where.length - 2})` : ''}`;
      if (!def) problems.add(`Secret ${secret} fehlt in ${SECRETS_FILE} (${at})`);
      else if (def.custom) problems.add(`Secret ${secret} ist ein eigener Schlüssel; Code darf ihn nicht fest verwenden (${at})`);
      else if (!def.hosts.includes(host)) problems.add(`Secret ${secret} geht an ${host}, ist dort aber nicht gebunden (${at})`);
    }
    for (const def of registry.sources.values()) {
      for (const name of [...(def.secrets ?? []), ...(def.optionalSecrets ?? [])]) {
        if (!byName.has(name)) problems.add(`Quelle ${def.id} verlangt Secret ${name}, das in ${SECRETS_FILE} fehlt`);
      }
    }
    for (const p of pathSecrets) problems.add(`Platzhalter im Pfad lehnt der Kern ab (nur Query, Header, Body): ${p}`);
    expect([...problems], [...problems].join('\n')).toEqual([]);
    expect(secretUses.length, 'kein Secret-Gebrauch erfasst').toBeGreaterThan(0);
  });

  it('(e) Hosts geteilter Dienste sind nur mit pathPrefix freigegeben', () => {
    const open = rules.filter((r) => sharedService(r.host) && !prefixesOf(r).length);
    expect(open.map((r) => r.host), `Ohne pathPrefix gibt der Eintrag jeden Kunden des Dienstes frei (jeden Bucket, jedes Repository):\n${
      open.map((r) => `  - ${r.host} (${sharedService(r.host)}): ${r.reason}`).join('\n')}`).toEqual([]);
    // Ein Platzhalter über einem geteilten Dienst ließe sich durch keinen Pfad eingrenzen
    const wild = rules.filter((r) => r.host.startsWith('*.') && sharedService(r.host)).map((r) => r.host);
    expect(wild, `Platzhalter für geteilte Dienste sind nicht zulässig: ${wild.join(', ')}`).toEqual([]);
  });

  it('(f) jeder Pfad, den die App auf einem eingegrenzten Host abruft, liegt unter dessen pathPrefix', () => {
    const problems: string[] = [];
    for (const r of rules.filter((x) => prefixesOf(x).length)) {
      const hosts = [...usedPaths.keys()].filter((h) => findRule(rules, h) === r);
      const paths = hosts.flatMap((h) => [...usedPaths.get(h)!].map(([path, use]) => ({ h, path, ...use })));
      // Ohne erfassten Pfad wäre die Prüfung leer; reservierte Hosts tragen kein Präfix
      if (!paths.length) problems.push(`${r.host}: kein Abruf mit Pfad erfasst, pathPrefix ${JSON.stringify(r.pathPrefix)} ist nicht prüfbar`);
      for (const p of paths) {
        if (allowsPath(prefixesOf(r), p.path)) continue;
        const where = [...p.where].slice(0, 2).join('; ');
        problems.push(p.partial
          ? `${p.h}${p.path}…: Der Pfad wird erst zur Laufzeit zusammengesetzt; der feste Anfang muss unter ${JSON.stringify(r.pathPrefix)} liegen (${where})`
          : `${p.h}${p.path} liegt nicht unter ${JSON.stringify(r.pathPrefix)} und würde vom Kern abgelehnt (${where})`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
    const restricted = rules.filter((r) => prefixesOf(r).length).map((r) => r.host);
    expect(restricted, 'die geteilten Dienste der Startliste').toEqual(expect.arrayContaining(['s3.amazonaws.com', 's3-eu-west-1.amazonaws.com']));
  });

  it('Pfadregel entspricht net.rs', () => {
    const allowed = (path: string) => allowsPath(['/bucket-a/', '/bucket-c'], path);
    expect(['/bucket-a/data.json', '/bucket-c', '/bucket-c/x', '/bucket-b/x', '/', '/bucket-a', '/bucket-a-evil/x', '/bucket-cc/x', '/Bucket-A/x', '//bucket-a/x'].map(allowed))
      .toEqual([true, true, true, false, false, false, false, false, false, false]);
    expect([allowsPath([], '/x'), allowsPath([''], '/x'), allowsPath(['bucket-a/'], '/bucket-a/x')]).toEqual([true, false, false]);
    // der Kern prüft den Pfad der geparsten Adresse: Punktsegmente sind dort aufgelöst, ein kodierter Schrägstrich nicht
    const pathOf = (url: string) => new URL(url).pathname;
    expect(allowed(pathOf('https://h.example/bucket-a/../bucket-b/x'))).toBe(false);
    expect(allowed(pathOf('https://h.example/bucket-a/%2e%2e/bucket-b/x'))).toBe(false);
    expect(allowed(pathOf('https://h.example/bucket-a%2f..%2fbucket-b/x'))).toBe(false);
    expect(findRule([{ host: '*.example.org', minIntervalMs: 0, reason: 'a' }, { host: 'a.example.org', minIntervalMs: 0, reason: 'b', pathPrefix: '/x/' }], 'a.example.org')?.reason).toBe('b');
  });

  it('Platzhalterregel entspricht net.rs', () => {
    expect([
      ruleMatches('*.example.org', 'a.example.org'), ruleMatches('*.example.org', 'a.b.example.org'), ruleMatches('*.example.org', 'example.org'),
      ruleMatches('*.example.org', 'badexample.org'), ruleMatches('example.org', 'example.org'), ruleMatches('example.org', 'a.example.org'),
    ]).toEqual([true, true, false, false, true, false]);
  });
});
