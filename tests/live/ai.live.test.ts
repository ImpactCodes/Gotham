/**
 * Live-Test GOTHAM AI gegen die echte Dev-Brücke (127.0.0.1:1421, echter Kern) und die echte Claude-API.
 * Die zwölf Schritte aus `docs/handover/L-AI.md` („Nur mit echtem Schlüssel prüfbar“), in dieser Reihenfolge, je genau einmal.
 *
 *  - Kosten: nach jedem Schritt Summe aus `ai_usage`; ab 0,80 USD werden alle weiteren Schritte übersprungen.
 *  - Schlüssel: steht nur im Kern. Die Logik sendet `Authorization: Bearer {{secret:anthropic}}`; der Spion prüft genau das.
 *  - Testdaten: nur „TEST KI“, frei erfunden; am Ende entfernt (Dokumente samt Dateien, Unterhaltungen, Vorschläge,
 *    Cache-Einträge). Die Zeilen in `ai_usage` bleiben als Kostennachweis stehen.
 *  - Schritt 12 setzt das Tagesbudget auf 0,01 USD und stellt es in `finally` auf 2 USD (Monat 20 USD) zurück.
 *
 * Start (nur von Hand, nie in normalen Testläufen):
 *   GOTHAM_LIVE_AI=preflight npx vitest run --config tests/live/vitest.live.config.ts   // ohne Anfrage an Anthropic
 *   GOTHAM_LIVE_AI=1 GOTHAM_LIVE_OUT=<Datei.json> npx vitest run --config tests/live/vitest.live.config.ts
 * Weitere Schalter: GOTHAM_LIVE_STEPS=3,4,6,11 (nur diese Schritte), GOTHAM_LIVE_STRICT_TOOLS=0 (`ai.strictTools = false` nur im
 * Testprozess, Umgehung aus L-AI bei HTTP 400), GOTHAM_LIVE_PRIOR_USD=<Betrag> (Kosten früherer Läufe zählen zur Grenze).
 * Schritte 13 und 14 (L-AI-Web, 19.12.2026): Websuche zu einem öffentlichen Thema mit höchstens 3 Suchen, dann eine Folgefrage
 * ohne Websuche im selben Verlauf (nur, wenn Schritt 13 mit einer einzigen Anfrage auskam). Zusammen höchstens 0,10 USD.
 * Protokoll der Läufe: docs/TESTPROTOKOLL-KI.md.
 */
import { existsSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'vitest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { register } from '@/core/registry-store';
import { flushSettings, getCustom, getSetting, setSetting, useSettings } from '@/core/settings';
import type { LayerDef } from '@/core/types';
import {
  abort, accessState, assignments, createConversation, deleteConversation, estimate, estimateContradictions, estimateExtraction,
  estimateSummary, extractEntities, findContradictions, proposeFromWeb, purposeParts, restoreModels, retry, send, summarizeDocument, testConnection, useChats,
  type ChatMessage, type Estimate, type SendRequest, type SendResult,
} from '@/modules/ai/logic';
import { runMessage } from '@/modules/ai/logic/client';
import { systemBlocks } from '@/modules/ai/logic/prompt';
import { toolDefinitions } from '@/modules/ai/logic/tools';
import { core, installSpy, KEY_PREFIX, keyHits, type NetLog, type Spy, type StreamLog } from './live-util';

/**
 * Optionale Parameter der Werkzeugschemata in der Form, die an die API geht (nicht in `required`), auch in verschachtelten
 * Objekten. Belegt die Meldung „too many optional parameters (n) … limit: 24“ aus Schritt 3.
 */
function optionalParams(tools: { name: string; input_schema: unknown }[]): { total: number; perTool: Record<string, number> } {
  const count = (s: unknown): number => {
    if (!s || typeof s !== 'object') return 0;
    const o = s as { type?: unknown; properties?: Record<string, unknown>; required?: string[]; items?: unknown; anyOf?: unknown[]; oneOf?: unknown[] };
    let n = 0;
    if (o.properties) {
      const req = new Set(o.required ?? []);
      for (const [k, v] of Object.entries(o.properties)) { if (!req.has(k)) n++; n += count(v); }
    }
    if (o.items) n += count(o.items);
    for (const x of [...(o.anyOf ?? []), ...(o.oneOf ?? [])]) n += count(x);
    return n;
  };
  const perTool = Object.fromEntries(tools.map((t) => [t.name, count(t.input_schema)]));
  return { total: Object.values(perTool).reduce((a, b) => a + b, 0), perTool };
}

const MODE = process.env.GOTHAM_LIVE_AI === '1' ? 'live' : process.env.GOTHAM_LIVE_AI === 'preflight' ? 'preflight' : 'off';
const OUT = process.env.GOTHAM_LIVE_OUT ?? '';
/** nur diese Schritte (z. B. `3,4,6,11`); leer = alle */
const ONLY = (process.env.GOTHAM_LIVE_STEPS ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
/** `0`: `ai.strictTools = false` nur in diesem Prozess (Umgehung aus L-AI bei HTTP 400), nie im Kern gespeichert */
const STRICT_OFF = process.env.GOTHAM_LIVE_STRICT_TOOLS === '0';
/** Kosten früherer Läufe, die für die Kostengrenze mitzählen */
const PRIOR_USD = Number(process.env.GOTHAM_LIVE_PRIOR_USD ?? 0) || 0;
/** harte Obergrenze gestreamter Anfragen an das Modell in diesem Lauf (leer = keine) */
const MAX_REQUESTS = process.env.GOTHAM_LIVE_MAX_REQUESTS ? Number(process.env.GOTHAM_LIVE_MAX_REQUESTS) : undefined;
const MARK = 'TEST KI';
const COST_STOP_USD = 0.8;
const DOC_DIR = join(process.cwd(), '.devdata', 'documents');

/* ── Testdokumente: frei erfunden, klar als Test beschriftet ──────────── */
const DOC_A = {
  fileName: 'TEST-KI-dokument-a.txt', title: `${MARK} Testdokument A: Sommerfest Musterverein`,
  pages: [
    `${MARK} – erfundenes Testdokument A für den Live-Test von GOTHAM AI. Alle Angaben sind frei erfunden. Der Musterverein Beispielstadt e. V. (${MARK}) plant ein Sommerfest im Stadtpark von Beispielstadt. Ansprechpartner ist die Geschäftsstelle des Vereins.`,
    `Das Sommerfest findet am 14. Juni 2027 im Stadtpark Beispielstadt statt. Die Kosten betragen 3.500 Euro und werden vom Musterverein Beispielstadt e. V. (${MARK}) getragen. Zuständig für die Genehmigung ist das Ordnungsamt Beispielstadt (${MARK}).`,
  ],
};
const DOC_B = {
  fileName: 'TEST-KI-dokument-b.txt', title: `${MARK} Testdokument B: Vereinsmitteilung Sommerfest`,
  pages: [
    `${MARK} – erfundenes Testdokument B für den Live-Test von GOTHAM AI. Alle Angaben sind frei erfunden. Mitteilung des Musterverein Beispielstadt e. V. (${MARK}) an seine Mitglieder.`,
    `Das Sommerfest im Stadtpark Beispielstadt ist für den 21. Juni 2027 geplant. Die Kosten belaufen sich auf 4.200 Euro. Die Genehmigung erteilt das Kulturamt Beispielstadt (${MARK}).`,
  ],
};

/* ── Protokoll ────────────────────────────────────────────────────────── */
interface UsageRow { id: string; at: number; model: string; purpose: string; conversation_id: string | null; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; cost_usd: number; price_known: number }
interface StepResult {
  n: number; title: string; status: 'passed' | 'failed' | 'skipped'; error: string | null;
  values: Record<string, unknown>;
  startedAt: string; durationMs: number; costUsd: number; usage: UsageRow[];
  streams: StreamLog[]; net: NetLog[];
}
const results = {
  mode: MODE, startedAt: new Date().toISOString(), finishedAt: '',
  setup: {} as Record<string, unknown>,
  steps: [] as StepResult[],
  totalUsd: 0, usageRows: [] as UsageRow[],
  stopped: null as string | null,
  budgetAfter: null as Record<string, unknown> | null,
  cleanup: {} as Record<string, unknown>,
  keyCheck: {} as Record<string, unknown>,
};

let spy: Spy;
let baselineUsage = new Set<string>();
let baselineCache = new Set<string>();
let stopped: string | null = null;
let budgetTouched = false;
const created = { docs: [] as string[], convs: [] as string[], proposals: [] as string[] };
let docA = '';
let docB = '';

const usageRows = async (): Promise<UsageRow[]> => (await core<UsageRow[]>('repo.list', { table: 'ai_usage', limit: 50_000 })).filter((r) => !baselineUsage.has(r.id));
const totalUsd = async () => (await usageRows()).reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 1500);
const short = (s: string | undefined | null, n = 400) => (s == null ? null : s.length > n ? `${s.slice(0, n)}…` : s);

async function step(n: number, title: string, ctx: TestContext, paid: boolean, fn: (v: Record<string, unknown>) => Promise<void>): Promise<void> {
  const r: StepResult = { n, title, status: 'skipped', error: null, values: {}, startedAt: new Date().toISOString(), durationMs: 0, costUsd: 0, usage: [], streams: [], net: [] };
  results.steps.push(r);
  if (MODE === 'preflight' && paid) { r.error = 'preflight: keine Anfrage an Anthropic'; ctx.skip(); return; }
  if (ONLY.length && !ONLY.includes(n)) { r.error = 'in diesem Lauf nicht ausgewählt'; ctx.skip(); return; }
  if (stopped) { r.error = `übersprungen: ${stopped}`; ctx.skip(); return; }
  spy.setStep(String(n));
  const before = new Set((await usageRows()).map((u) => u.id));
  const t0 = Date.now();
  try {
    await fn(r.values);
    r.status = 'passed';
  } catch (e) {
    r.status = 'failed';
    r.error = errText(e);
    throw e;
  } finally {
    r.durationMs = Date.now() - t0;
    r.usage = (await usageRows()).filter((u) => !before.has(u.id)).sort((a, b) => a.at - b.at);
    r.costUsd = r.usage.reduce((s, u) => s + (Number(u.cost_usd) || 0), 0);
    r.streams = spy.streams.filter((s) => s.step === String(n));
    r.net = spy.net.filter((s) => s.step === String(n));
    results.totalUsd = await totalUsd();
    if (results.totalUsd + PRIOR_USD >= COST_STOP_USD) { stopped = `Kostengrenze ${COST_STOP_USD} USD erreicht (${(results.totalUsd + PRIOR_USD).toFixed(4)} USD mit früheren Läufen)`; results.stopped = stopped; }
    spy.setStep('zwischen');
    console.log(`[live] Schritt ${n}: ${r.status} · ${r.costUsd.toFixed(5)} USD · gesamt ${results.totalUsd.toFixed(5)} USD${r.error ? ` · ${r.error.slice(0, 300)}` : ''}`);
  }
}

const lastAnswer = (convId: string): ChatMessage | undefined => [...(useChats.getState().byId[convId]?.messages ?? [])].reverse().find((m) => m.role === 'assistant');
const usageOf = (r: SendResult) => (r.status === 'done' ? r.message.usage ?? null : null);

async function importDoc(d: typeof DOC_A): Promise<string> {
  const r = await core<{ documentId: string; version: number; duplicateOf: string | null; chunks: number }>('docs.import', {
    fileName: d.fileName, mime: 'text/plain', dataBase64: Buffer.from(d.pages.join('\n\f'), 'utf8').toString('base64'), title: d.title, pages: d.pages,
  });
  created.docs.push(r.documentId);
  return r.documentId;
}

/* ── Ablauf ───────────────────────────────────────────────────────────── */
describe.skipIf(MODE === 'off')('GOTHAM AI live (echter Kern, echte Claude-API)', () => {
  beforeAll(async () => {
    spy = installSpy({ maxStreams: MAX_REQUESTS });
    spy.setStep('setup');
    const health = await fetch('http://127.0.0.1:1421/health').then((r) => r.status).catch(() => 0);
    if (health !== 200) throw new Error(`Dev-Brücke nicht erreichbar (HTTP ${health})`);

    // Einstellungen wie die Anwendung: aus dem Kern laden
    await useSettings.getState().load();
    restoreModels();
    // setState schreibt nicht in den Kern (nur `set` tut das): die Umgehung bleibt in diesem Prozess
    if (STRICT_OFF) useSettings.setState((s) => ({ values: { ...s.values, 'ai.strictTools': false } }));

    // Kartenebenen wie in der Anwendung registrieren (Werkzeuge prüfen Ebenenkennungen gegen die Registry)
    const layerFiles = import.meta.glob('/src/layers/*.layers.ts');
    const layerProblems: string[] = [];
    let layers = 0;
    for (const [path, load] of Object.entries(layerFiles)) {
      try {
        const mod = await load() as { default?: LayerDef[] };
        if (Array.isArray(mod.default)) { register('layers', mod.default, path); layers += mod.default.length; }
      } catch (e) { layerProblems.push(`${path}: ${errText(e).slice(0, 200)}`); }
    }

    const usage = await core<UsageRow[]>('repo.list', { table: 'ai_usage', limit: 50_000 });
    baselineUsage = new Set(usage.map((u) => u.id));
    const cache = await core<{ key: string }[]>('repo.list', { table: 'ai_cache', limit: 50_000 });
    baselineCache = new Set(cache.map((c) => c.key));
    const all = await core<Record<string, unknown>>('settings.all', {});
    const counts: Record<string, number> = {};
    for (const t of ['documents', 'ai_conversations', 'ai_messages', 'ai_usage', 'ai_proposals', 'ai_cache']) counts[t] = await core<number>('repo.count', { table: t });
    const source = await core<Record<string, unknown> | null>('repo.get', { table: 'sources', id: 'anthropic' });

    docA = await importDoc(DOC_A);
    docB = await importDoc(DOC_B);

    results.setup = {
      mode: MODE, only: ONLY, strictToolsLocal: getCustom('ai.strictTools', true), priorUsd: PRIOR_USD,
      optionalToolParams: optionalParams(toolDefinitions(true)),
      layersRegistered: layers, layerProblems, access: await accessState(),
      sourceEnabled: source?.enabled ?? null,
      budgetSetting: { day: getSetting('ai.budgetDailyUsd'), month: getSetting('ai.budgetMonthlyUsd'), storedDay: all['ai.budgetDailyUsd'] ?? '(Standard)', storedMonth: all['ai.budgetMonthlyUsd'] ?? '(Standard)' },
      confirmBeforeSend: getSetting('ai.confirmBeforeSend'), promptCaching: getSetting('ai.promptCaching'), strictTools: all['ai.strictTools'] ?? '(Standard)',
      countsBefore: counts, filesBefore: existsSync(DOC_DIR) ? readdirSync(DOC_DIR).length : null, baselineUsageRows: baselineUsage.size, baselineUsd: usage.reduce((s, u) => s + (Number(u.cost_usd) || 0), 0),
      documents: { a: docA, b: docB },
    };
  });

  afterAll(async () => {
    spy?.setStep('aufräumen');
    // Sicherheitsnetz zu Schritt 12: Tagesbudget nie auf 0,01 stehen lassen
    if (budgetTouched) {
      const all = await core<Record<string, unknown>>('settings.all', {}).catch(() => ({} as Record<string, unknown>));
      if (all['ai.budgetDailyUsd'] !== 2) await core('settings.set', { key: 'ai.budgetDailyUsd', value: 2 }).catch(() => undefined);
      if (all['ai.budgetMonthlyUsd'] !== 20) await core('settings.set', { key: 'ai.budgetMonthlyUsd', value: 20 }).catch(() => undefined);
    }
    await flushSettings().catch(() => undefined);
    const all = await core<Record<string, unknown>>('settings.all', {}).catch(() => ({} as Record<string, unknown>));
    results.budgetAfter = { 'ai.budgetDailyUsd': all['ai.budgetDailyUsd'] ?? '(Standard 2)', 'ai.budgetMonthlyUsd': all['ai.budgetMonthlyUsd'] ?? '(Standard 20)', 'ai.strictTools': all['ai.strictTools'] ?? '(Standard true)' };

    // Aufräumen: nur Testdaten dieses Laufs
    const removedIds: string[] = [];
    const cleanup: Record<string, unknown> = {};
    try {
      const convs = (await core<{ id: string; title: string }[]>('repo.list', { table: 'ai_conversations', limit: 5000 }))
        .filter((c) => created.convs.includes(c.id) || String(c.title).startsWith(MARK));
      let messages = 0;
      for (const c of convs) {
        const ids = (await core<{ id: string }[]>('repo.list', { table: 'ai_messages', where: [['conversation_id', '=', c.id]], limit: 5000 })).map((m) => m.id);
        messages += ids.length;
        removedIds.push(c.id, ...ids);
        await deleteConversation(c.id);
      }
      cleanup.conversations = convs.length;
      cleanup.messages = messages;

      const props = created.docs.length ? await core<{ id: string }[]>('repo.list', { table: 'ai_proposals', where: [['document_id', 'in', created.docs]], limit: 5000 }) : [];
      const webProps = created.proposals.length ? await core<{ id: string }[]>('repo.list', { table: 'ai_proposals', where: [['id', 'in', created.proposals]], limit: 5000 }) : [];
      for (const p of [...props, ...webProps]) { await core('repo.delete', { table: 'ai_proposals', id: p.id, actor: 'system' }); removedIds.push(p.id); }
      cleanup.proposals = props.length + webProps.length;

      const cache = (await core<{ key: string; kind: string }[]>('repo.list', { table: 'ai_cache', limit: 50_000 })).filter((c) => !baselineCache.has(c.key));
      for (const c of cache) { await core('repo.delete', { table: 'ai_cache', id: c.key, actor: 'system' }); removedIds.push(c.key); }
      cleanup.cacheEntries = cache.map((c) => c.kind);

      let files = 0;
      for (const id of created.docs) {
        const versions = await core<{ stored_name: string; sha256: string }[]>('repo.list', { table: 'document_versions', where: [['document_id', '=', id]], limit: 100 }).catch(() => []);
        await core('repo.delete', { table: 'documents', id, actor: 'system' });
        removedIds.push(id);
        for (const v of versions) {
          const shared = await core<number>('repo.count', { table: 'document_versions', where: [['sha256', '=', v.sha256]] }).catch(() => 1);
          const path = join(DOC_DIR, v.stored_name);
          if (!shared && v.stored_name && existsSync(path)) { unlinkSync(path); files++; }
        }
      }
      cleanup.documents = created.docs.length;
      cleanup.files = files;

      let audit = 0;
      for (let i = 0; i < removedIds.length; i += 300) {
        audit += (await core<{ deleted: number }>('repo.delete_where', { table: 'audit_logs', where: [['row_id', 'in', removedIds.slice(i, i + 300)]] })).deleted;
      }
      cleanup.auditRows = audit;

      const counts: Record<string, number> = {};
      for (const t of ['documents', 'ai_conversations', 'ai_messages', 'ai_usage', 'ai_proposals', 'ai_cache']) counts[t] = await core<number>('repo.count', { table: t });
      cleanup.countsAfter = counts;
      cleanup.testDocumentsLeft = (await core<{ title: string }[]>('repo.list', { table: 'documents', limit: 5000 })).filter((d) => String(d.title).startsWith(MARK)).length;
      cleanup.filesLeft = existsSync(DOC_DIR) ? readdirSync(DOC_DIR).length : null;
    } catch (e) {
      cleanup.error = errText(e);
    }
    results.cleanup = cleanup;

    results.usageRows = (await usageRows().catch(() => [])).sort((a, b) => a.at - b.at);
    results.totalUsd = results.usageRows.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
    results.finishedAt = new Date().toISOString();

    // Schlüsselprüfung: Protokoll dieses Laufs und das Kernprotokoll (nur Trefferzahlen, nie Inhalte)
    const logs = await core<{ message: string }[]>('system.logs', { limit: 5000 }).catch(() => []);
    const json = JSON.stringify(results);
    results.keyCheck = {
      resultHits: keyHits(json),
      coreLogHits: logs.reduce((n, l) => n + keyHits(String(l.message ?? '')), 0),
      coreLogLines: logs.length,
      streamsWithPlaceholder: spy?.streams.filter((s) => s.request.authPlaceholder).length ?? 0,
      streams: spy?.streams.length ?? 0,
      anthropicRequests: spy?.anthropicRequests() ?? 0,
    };
    spy?.restore();
    const text = JSON.stringify(results, null, 2);
    if (OUT) writeFileSync(OUT, keyHits(text) ? text.replace(new RegExp(`${KEY_PREFIX}[A-Za-z0-9_-]*`, 'gi'), '[entfernt]') : text, 'utf8');
    console.log(`LIVE ${MODE}: ${results.steps.map((s) => `${s.n}:${s.status}`).join(' ')} · ${results.totalUsd.toFixed(5)} USD · Budget ${JSON.stringify(results.budgetAfter)}`);
  });

  it('Vorprüfung: Umgebung ohne Anfrage an Anthropic', async () => {
    expect(spy.anthropicRequests()).toBe(0);
    expect(results.setup.access).toBe('ready');
    const est = await estimate({ prompt: 'Hallo', mode: 'fast', toolAccess: 'none' });
    results.setup.localEstimate = { model: est.model, inputTokens: est.inputTokens, tokenMethod: est.tokenMethod, maxOutputTokens: est.maxOutputTokens, maxUsd: est.cost.maxUsd, blocked: est.blocked, needsConfirmation: est.needsConfirmation, sections: est.sections.map((s) => [s.kind, s.chars, s.tokens]) };
    expect(est.blocked).toBeNull();
    expect(spy.anthropicRequests()).toBe(0);
  });

  /* 1 */
  it('Schritt 1: Verbindungstest (Modellliste, kostenlos)', async (ctx) => {
    await step(1, 'Verbindungstest anthropic', ctx, true, async (v) => {
      const r = await testConnection();
      const a = assignments().map((x) => ({ mode: x.mode, modelId: x.modelId, availability: x.availability, effort: x.model?.effort ?? null }));
      Object.assign(v, { ok: r.ok, count: r.count ?? null, message: r.message, kind: r.kind ?? null, assignments: a });
      expect(r.ok).toBe(true);
      for (const x of a) expect(x.availability, `${x.mode}: ${x.modelId}`).toBe('ok');
    });
  });

  /* 2 und 3 teilen die Unterhaltung */
  let conv34 = '';
  let exact34: Estimate | null = null;
  const req34 = (): SendRequest => ({ convId: conv34, prompt: 'Hallo', mode: 'fast', toolAccess: 'none' });

  it('Schritt 2: genaue Zählung (count_tokens, kostenlos)', async (ctx) => {
    await step(2, 'estimate exact', ctx, true, async (v) => {
      conv34 = (await createConversation({ title: `${MARK} Schritt 3–4 (Live-Test)`, mode: 'fast' })).id;
      created.convs.push(conv34);
      const local = await estimate(req34());
      const exact = await estimate({ ...req34(), confirm: local.scopeHash }, { exact: true });
      exact34 = exact;
      Object.assign(v, {
        model: exact.model.id, localTokens: local.inputTokens, apiTokens: exact.inputTokens, tokenMethod: exact.tokenMethod,
        ratioLocalToApi: +(local.inputTokens / Math.max(1, exact.inputTokens)).toFixed(2), maxOutputTokens: exact.maxOutputTokens, maxUsd: exact.cost.maxUsd,
        sameScope: exact.scopeHash === local.scopeHash,
      });
      expect(exact.tokenMethod).toBe('api');
      expect(exact.scopeHash).toBe(local.scopeHash);
      expect(exact.inputTokens).toBeGreaterThan(100);
      expect(local.inputTokens / exact.inputTokens).toBeGreaterThan(0.5);
      expect(local.inputTokens / exact.inputTokens).toBeLessThan(3);
    });
  });

  it('Schritt 3: FAST ohne Werkzeuge „Hallo“ (Cache schreiben)', async (ctx) => {
    await step(3, 'FAST, toolAccess none, Hallo', ctx, true, async (v) => {
      if (!conv34) { conv34 = (await createConversation({ title: `${MARK} Schritt 3–4 (Live-Test)`, mode: 'fast' })).id; created.convs.push(conv34); }
      const confirm = exact34?.scopeHash ?? (await estimate(req34())).scopeHash;
      const r = await send({ ...req34(), confirm });
      const u = usageOf(r);
      Object.assign(v, { status: r.status, error: r.status === 'error' ? r.error : null, usage: u, text: r.status === 'done' ? short(r.message.text, 200) : null, stopReason: r.status === 'done' ? r.message.stopReason : null });
      expect(r.status).toBe('done');
      expect(u?.cacheWrite ?? 0).toBeGreaterThan(0);
    });
  });

  it('Schritt 4: zweite Frage derselben Unterhaltung (Cache lesen)', async (ctx) => {
    await step(4, 'zweite Frage, Cache lesen', ctx, true, async (v) => {
      expect(conv34, 'Unterhaltung aus Schritt 3').not.toBe('');
      const req: SendRequest = { convId: conv34, prompt: 'Antworte bitte in einem einzigen kurzen Satz: Wofür steht die Abkürzung KI?', mode: 'fast', toolAccess: 'none' };
      const est = await estimate(req);
      const r = await send({ ...req, confirm: est.scopeHash });
      const u = usageOf(r);
      Object.assign(v, { status: r.status, error: r.status === 'error' ? r.error : null, usage: u, text: r.status === 'done' ? short(r.message.text, 200) : null, historyMessages: est.sections.find((s) => s.kind === 'history')?.label ?? null });
      expect(r.status).toBe('done');
      expect(u?.cacheRead ?? 0).toBeGreaterThan(0);
    });
  });

  it('Schritt 5: FAST mit Werkzeugen „Wetterwarnungen in Norddeutschland“', async (ctx) => {
    await step(5, 'FAST mit Werkzeugen (strict)', ctx, true, async (v) => {
      const conv = (await createConversation({ title: `${MARK} Schritt 5 (Live-Test)`, mode: 'fast' })).id;
      created.convs.push(conv);
      const req: SendRequest = { convId: conv, prompt: 'Gibt es aktuelle Wetterwarnungen in Norddeutschland?', mode: 'fast', toolAccess: 'public' };
      const est = await estimate(req);
      let r = await send({ ...req, confirm: est.scopeHash });
      let fallback: unknown = null;
      if (r.status === 'error' && r.error.kind === 'bad_request') {
        // Vorgabe aus L-AI: bei HTTP 400 einmal mit ai.strictTools = false (nur in diesem Prozess, nicht gespeichert)
        fallback = { firstError: r.error };
        useSettings.setState((s) => ({ values: { ...s.values, 'ai.strictTools': false } }));
        try { r = await retry(conv); } finally { useSettings.setState((s) => ({ values: { ...s.values, 'ai.strictTools': true } })); }
      }
      let aborted: string[] | null = null;
      if (r.status === 'awaiting_confirmation') {
        // keine zusätzliche Anfrage: wartende Werkzeuge nicht ausführen, Lauf beenden
        aborted = r.pending.map((p) => p.name);
        abort(conv);
      }
      const msgs = useChats.getState().byId[conv]?.messages ?? [];
      const calls = msgs.flatMap((m) => (m.role === 'assistant' ? m.toolCalls ?? [] : [])).map((c) => ({ name: c.name, status: c.status, input: c.input, note: c.note, resultChars: c.resultChars }));
      const final = lastAnswer(conv);
      Object.assign(v, {
        status: r.status, error: r.status === 'error' ? r.error : null, fallback, abortedPending: aborted, toolCalls: calls,
        rounds: spy.streams.filter((s) => s.step === '5').length, finalText: short(final?.text, 500), finalStop: final?.stopReason ?? null,
        firstRequest: spy.streams.find((s) => s.step === '5')?.request ?? null,
      });
      const first = spy.streams.find((s) => s.step === '5');
      expect(first?.status).toBe(200);
      // seit der Behebung von Befund 1 nur eine Auswahl strenger Werkzeuge (zusammen höchstens 24 optionale Parameter)
      expect(first?.request.strictTools).toBeGreaterThan(0);
      expect(first?.request.strictTools).toBeLessThan(first?.request.tools ?? 0);
      expect(fallback).toBeNull();
      expect(calls.some((c) => c.status === 'done')).toBe(true);
      expect(['done', 'awaiting_confirmation']).toContain(r.status);
    });
  });

  it('Schritt 6: Dokument mit Zitat (char_location, belegt)', async (ctx) => {
    await step(6, 'Dokumentfrage mit Zitaten', ctx, true, async (v) => {
      const conv = (await createConversation({ title: `${MARK} Schritt 6 (Live-Test)`, mode: 'fast' })).id;
      created.convs.push(conv);
      const req: SendRequest = {
        convId: conv, mode: 'fast', toolAccess: 'none', ctx: [{ kind: 'document', id: docA, label: DOC_A.title }],
        prompt: 'Wann findet das Sommerfest laut Dokument statt, und was kostet es? Belege beide Angaben mit Zitaten.',
      };
      const est = await estimate(req);
      const r = await send({ ...req, confirm: est.scopeHash });
      const sources = r.status === 'done' ? (r.message.sources ?? []).map((s) => ({ n: s.n, verified: s.verified, match: s.match, page: s.page, startChar: s.startChar, endChar: s.endChar, problem: s.problem, quote: short(s.quote, 160) })) : [];
      const citationTypes = spy.streams.filter((s) => s.step === '6').flatMap((s) => s.citationTypes);
      Object.assign(v, {
        status: r.status, error: r.status === 'error' ? r.error : null, usage: usageOf(r), sections: est.sections.map((s) => [s.kind, s.detail ?? s.label, s.tokens]),
        citationTypes, sources, text: r.status === 'done' ? short(r.message.text, 500) : null,
      });
      expect(r.status).toBe('done');
      expect(citationTypes).toContain('char_location');
      expect(sources.some((s) => s.verified)).toBe(true);
    });
  });

  it('Schritt 7: Extraktion FAST (output_config.format)', async (ctx) => {
    await step(7, 'Extraktion FAST', ctx, true, async (v) => {
      const est = await estimateExtraction(docA, { mode: 'fast' });
      const r = await extractEntities(docA, { mode: 'fast', confirm: est.scopeHash, caseId: null });
      const req = spy.streams.find((s) => s.step === '7')?.request ?? null;
      Object.assign(v, {
        status: r.status, created: r.created, duplicates: r.duplicates, verified: r.verified, unverified: r.unverified, usage: r.usage,
        estimate: { inputTokens: est.inputTokens, maxUsd: est.cost.maxUsd, documents: est.documents },
        outputConfig: req?.output_config ?? null, citationDocuments: req?.citationDocuments ?? null,
        proposals: r.proposals.map((p) => ({ kind: p.kind, category: p.category, name: short(p.name, 80), verified: p.location.verified, problem: p.location.problem, page: p.location.page })),
      });
      expect(r.status).toBe('done');
      expect((req?.output_config as { format?: { type?: string } } | null)?.format?.type).toBe('json_schema');
      expect(r.created).toBeGreaterThan(0);
    });
  });

  it('Schritt 8: Zusammenfassung, dann noch einmal (cached)', async (ctx) => {
    await step(8, 'Zusammenfassung + Wiederverwendung', ctx, true, async (v) => {
      const e1 = await estimateSummary(docA);
      const s1 = await summarizeDocument(docA, { confirm: e1.scopeHash });
      const usageMid = (await usageRows()).length;
      const streamsMid = spy.streams.length;
      const e2 = await estimateSummary(docA);
      const s2 = await summarizeDocument(docA);
      const usageEnd = (await usageRows()).length;
      Object.assign(v, {
        first: { status: s1.status, model: s1.model, usage: s1.usage, text: short(s1.text, 400), estimateCached: e1.cached },
        second: { status: s2.status, estimateCached: e2.cached, estimateMaxUsd: e2.cost.maxUsd, sameText: s2.text === s1.text },
        usageRowsAdded: usageEnd - usageMid, streamsAdded: spy.streams.length - streamsMid,
      });
      expect(s1.status).toBe('done');
      expect(e2.cached).toBe(true);
      expect(s2.status).toBe('cached');
      expect(usageEnd - usageMid).toBe(0);
      expect(spy.streams.length - streamsMid).toBe(0);
    });
  });

  it('Schritt 9: Widersprüche STANDARD (zwei Dokumente)', async (ctx) => {
    await step(9, 'Widersprüche STANDARD', ctx, true, async (v) => {
      const est = await estimateContradictions([docA, docB], { mode: 'standard' });
      const r = await findContradictions([docA, docB], { mode: 'standard', confirm: est.scopeHash, caseId: null });
      Object.assign(v, {
        status: r.status, created: r.created, sameSource: r.sameSource, usage: r.usage,
        estimate: { model: est.model.id, inputTokens: est.inputTokens, maxUsd: est.cost.maxUsd },
        outputConfig: spy.streams.find((s) => s.step === '9')?.request.output_config ?? null,
        contradictions: r.contradictions.map((c) => ({
          aspect: c.aspect, summary: short(c.summary, 200), verified: c.verified,
          a: { verified: c.a.verified, page: c.a.page, problem: c.a.problem, quote: short(c.a.quote, 140) },
          b: { verified: c.b.verified, page: c.b.page, problem: c.b.problem, quote: short(c.b.quote, 140) },
        })),
      });
      expect(r.status).toBe('done');
      expect(r.contradictions.length).toBeGreaterThan(0);
      expect(r.contradictions.some((c) => c.a.verified && c.b.verified)).toBe(true);
    });
  });

  it('Schritt 10: DEEP, kurze Frage, begrenzte Ausgabe (effort high)', async (ctx) => {
    await step(10, 'DEEP effort high', ctx, true, async (v) => {
      let text = '';
      const r = await runMessage({
        mode: 'deep', purpose: 'chat (Live-Test DEEP)', system: systemBlocks(), maxTokens: 2000,
        messages: [{ role: 'user', content: [{ type: 'text', text: `${MARK}: Antworte in einem kurzen Satz: Wofür steht die Abkürzung OSINT?` }] }],
        onText: (_d, snap) => { text = snap; },
      });
      const s = spy.streams.find((x) => x.step === '10');
      Object.assign(v, {
        model: r.model.id, stopReason: r.message.stop_reason, maxTokens: r.maxTokens, attempts: r.attempts, usage: r.usage,
        outputConfig: s?.request.output_config ?? null, blockTypes: s?.blockTypes ?? null, text: short(text, 300),
      });
      expect(s?.status).toBe(200);
      expect((s?.request.output_config as { effort?: string } | null)?.effort).toBe('high');
      expect(r.model.id).toBe('claude-opus-5-5');
    });
  });

  it('Schritt 11: lange Antwort, Abbruch nach dem ersten Text', async (ctx) => {
    await step(11, 'Abbruch nach erstem Text', ctx, true, async (v) => {
      const conv = (await createConversation({ title: `${MARK} Schritt 11 (Live-Test)`, mode: 'fast' })).id;
      created.convs.push(conv);
      const req: SendRequest = { convId: conv, mode: 'fast', toolAccess: 'none', prompt: 'Schreibe eine sehr ausführliche Geschichte mit mindestens 2000 Wörtern über einen erfundenen Leuchtturm an einer erfundenen Küste.' };
      const est = await estimate(req);
      let abortedAt: number | null = null;
      let firstText = '';
      const t0 = Date.now();
      const unsub = useChats.subscribe((s) => {
        const st = s.byId[conv];
        if (abortedAt == null && st?.streaming?.text) { abortedAt = Date.now() - t0; firstText = st.streaming.text; abort(conv); }
      });
      let r: SendResult;
      try { r = await send({ ...req, confirm: est.scopeHash }); } finally { unsub(); }
      const usage = (await usageRows()).filter((u) => u.conversation_id === conv);
      const partial = lastAnswer(conv);
      Object.assign(v, {
        status: r.status, errorKind: r.status === 'error' ? r.error.kind : null, abortedAfterMs: abortedAt, firstText: short(firstText, 120),
        usage: usage.map((u) => ({ purpose: u.purpose, input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_tokens, cacheWrite: u.cache_write_tokens, usd: u.cost_usd })),
        partialMessage: partial ? { errorKind: partial.error?.kind ?? null, chars: partial.text.length } : null,
        stream: (({ status, firstTextMs, endMs, stopReason, usageStart, usageEnd }) => ({ status, firstTextMs, endMs, stopReason, usageStart, usageEnd }))(spy.streams.find((x) => x.step === '11') ?? {} as StreamLog),
      });
      expect(abortedAt).not.toBeNull();
      expect(r.status).toBe('error');
      expect(r.status === 'error' ? r.error.kind : null).toBe('aborted');
      // seit Befund 4: ohne `message_delta` wird die Ausgabe geschätzt („chat (abgebrochen, geschätzt)“)
      expect(usage.some((u) => { const p = purposeParts(u.purpose); return p.base === 'chat' && p.outcome === 'aborted'; })).toBe(true);
    });
  });

  it('Schritt 12: Tagesbudget 0,01 USD, Frage wird vor dem Senden gesperrt', async (ctx) => {
    await step(12, 'Budgetsperre', ctx, true, async (v) => {
      const streamsBefore = spy.streams.length;
      const usageBefore = (await usageRows()).length;
      const convsBefore = await core<number>('repo.count', { table: 'ai_conversations' });
      let during: unknown = null;
      let after: Record<string, unknown> = {};
      try {
        budgetTouched = true;
        setSetting('ai.budgetDailyUsd', 0.01);
        await flushSettings();
        during = (await core<Record<string, unknown>>('settings.all', {}))['ai.budgetDailyUsd'];
        const req: SendRequest = { prompt: `${MARK}: Budgetsperre prüfen`, mode: 'fast', toolAccess: 'none' };
        const est = await estimate(req);
        const r = await send({ ...req, confirm: est.scopeHash });
        Object.assign(v, {
          settingDuring: during, estimateBlocked: est.blocked, budget: { daySpent: est.budget.day.spentUsd, dayLimit: est.budget.day.limitUsd, blocked: est.budget.blocked },
          sendStatus: r.status, sendError: r.status === 'error' ? r.error : null,
          streamsAdded: spy.streams.length - streamsBefore, usageRowsAdded: (await usageRows()).length - usageBefore,
          conversationsAdded: (await core<number>('repo.count', { table: 'ai_conversations' })) - convsBefore,
        });
        expect(during).toBe(0.01);
        expect(est.blocked?.kind).toBe('budget');
        expect(r.status).toBe('error');
        expect(r.status === 'error' ? r.error.kind : null).toBe('budget');
        expect(spy.streams.length - streamsBefore).toBe(0);
        expect((await usageRows()).length - usageBefore).toBe(0);
      } finally {
        setSetting('ai.budgetDailyUsd', 2);
        await flushSettings();
        await core('settings.set', { key: 'ai.budgetDailyUsd', value: 2 });
        await core('settings.set', { key: 'ai.budgetMonthlyUsd', value: 20 });
        useSettings.setState((s) => ({ values: { ...s.values, 'ai.budgetDailyUsd': 2, 'ai.budgetMonthlyUsd': 20 } }));
        const all = await core<Record<string, unknown>>('settings.all', {});
        after = { 'ai.budgetDailyUsd': all['ai.budgetDailyUsd'], 'ai.budgetMonthlyUsd': all['ai.budgetMonthlyUsd'] };
        v.settingsAfter = after;
      }
      expect(after['ai.budgetDailyUsd']).toBe(2);
      expect(after['ai.budgetMonthlyUsd']).toBe(20);
    });
  });

  /* 13 und 14 teilen die Unterhaltung (L-AI-Web) */
  let conv13 = '';
  let requests13 = 0;
  /**
   * Höchstzahl der Suchen im Live-Test, nur in diesem Prozess (setState schreibt nicht in den Kern). Der Lauf vom 19.12.2026 lief
   * mit 3 und der damaligen festen Rücklage; seit der Kalibrierung (`webReserveTokens`) läge die Obergrenze mit 3 Suchen bei
   * rund 0,12 USD, mit 1 Suche bei rund 0,02 USD.
   */
  const WEB_MAX_USES = 1;
  /** Obergrenze je Schritt laut Schätzung; darüber wird nicht gesendet (zusammen höchstens 0,10 USD) */
  const WEB_STEP_MAX_USD = 0.05;
  const encryptedChars = (m: ChatMessage) => m.content.reduce((n, b) => n + (b.type === 'web_search_tool_result' && Array.isArray(b.content) ? b.content.reduce((k, r) => k + (r.encrypted_content?.length ?? 0), 0) : 0), 0);

  it('Schritt 13: Websuche zu einem öffentlichen Thema (FAST, nur Websuche, höchstens 3 Suchen)', async (ctx) => {
    await step(13, 'Websuche FAST', ctx, true, async (v) => {
      useSettings.setState((s) => ({ values: { ...s.values, ['ai.webSearch.maxUses']: WEB_MAX_USES } as typeof s.values }));
      conv13 = (await createConversation({ title: `${MARK} Schritt 13–14 Websuche (Live-Test)`, mode: 'fast' })).id;
      created.convs.push(conv13);
      const req: SendRequest = { convId: conv13, prompt: 'Wer ist Vorstandsvorsitzender der Deutschen Bahn und seit wann?', mode: 'fast', toolAccess: 'none', webSearch: true };
      const est = await estimate(req);
      v.estimate = { model: est.model, inputTokens: est.inputTokens, maxOutputTokens: est.maxOutputTokens, maxUsd: est.cost.maxUsd, webSearch: est.webSearch, blocked: est.blocked, needsConfirmation: est.needsConfirmation, sections: est.sections.map((s) => [s.kind, s.label, s.tokens]) };
      expect(est.blocked).toBeNull();
      expect(est.webSearch).toMatchObject({ enabled: true, maxUses: WEB_MAX_USES });
      expect(est.cost.maxUsd ?? Infinity).toBeLessThan(WEB_STEP_MAX_USD);
      const before = spy.streams.length;
      const r = await send({ ...req, confirm: est.scopeHash });
      requests13 = spy.streams.length - before;
      const answers = (useChats.getState().byId[conv13]?.messages ?? []).filter((m) => m.role === 'assistant');
      const searches = answers.flatMap((m) => m.webSearches ?? []);
      const sources = answers.flatMap((m) => m.webSources ?? []);
      const streams = spy.streams.filter((s) => s.step === '13');
      Object.assign(v, {
        status: r.status, error: r.status === 'error' ? r.error : null, requests: requests13,
        streams: streams.map((s) => ({ status: s.status, serverTools: s.request.serverTools, tools: s.request.tools, strictTools: s.request.strictTools, toolChoice: s.request.tool_choice, blockTypes: s.blockTypes, citationTypes: s.citationTypes, stopReason: s.stopReason, usageStart: s.usageStart, usageEnd: s.usageEnd, headMs: s.headMs, firstTextMs: s.firstTextMs, endMs: s.endMs, errorBody: s.errorBody })),
        answers: answers.map((m) => ({ stopReason: m.stopReason, error: m.error ?? null, usage: m.usage, foreign: m.foreign ?? false, contentChars: JSON.stringify(m.content).length, encryptedChars: encryptedChars(m), text: short(m.text, 600) })),
        searches: searches.map((s) => ({ query: s.query, status: s.status, errorCode: s.errorCode, results: s.results.length, retrievedAt: s.retrievedAt ? new Date(s.retrievedAt).toISOString() : null, first: s.results.slice(0, 3).map((x) => ({ domain: x.domain, title: short(x.title, 80), pageAge: x.pageAge })) })),
        sources: sources.map((s) => ({ n: s.n, url: s.url, title: short(s.title, 100), citedText: short(s.citedText, 160), retrievedAt: s.retrievedAt ? new Date(s.retrievedAt).toISOString() : null, query: s.query })),
      });
      expect(streams[0]?.status).toBe(200);
      expect(streams[0]?.request.serverTools).toEqual([{ type: 'web_search_20260318', name: 'web_search', max_uses: WEB_MAX_USES, allowed_callers: ['direct'] }]);
      expect(r.status).toBe('done');
      expect(searches.some((s) => s.status === 'done')).toBe(true);
      expect(sources.length).toBeGreaterThan(0);
      // Übernahme nur als Vorschlag mit URL (lokal, ohne Anfrage); wird beim Aufräumen wieder entfernt
      const withSource = answers.find((m) => m.webSources?.length);
      if (withSource) {
        const p = await proposeFromWeb({ convId: conv13, messageId: withSource.id, source: withSource.webSources![0].n, kind: 'fact', value: `${MARK}: Angabe zum Vorstandsvorsitz der Deutschen Bahn (Live-Test)` });
        created.proposals.push(p.id);
        v.proposal = { kind: p.kind, status: p.status, origin: p.origin, verified: p.verified, url: p.web?.url ?? null, quote: short(p.quote, 160), rationale: short(p.rationale, 200) };
        expect(p).toMatchObject({ status: 'pending', origin: 'web', verified: false });
      }
    });
    const rows = results.steps.find((s) => s.n === 13)?.usage ?? [];
    if (rows.length) {
      expect(rows.every((u) => purposeParts(u.purpose).webSearches > 0 || u.purpose === 'chat')).toBe(true);
      expect(rows.reduce((n, u) => n + u.cost_usd, 0)).toBeLessThan(WEB_STEP_MAX_USD);
    }
  });

  it('Schritt 14: Folgefrage ohne Websuche im selben Verlauf (Suchblöcke im Verlauf, Werkzeugliste gewechselt)', async (ctx) => {
    await step(14, 'Folgefrage ohne Websuche', ctx, true, async (v) => {
      expect(conv13, 'Unterhaltung aus Schritt 13').not.toBe('');
      if (requests13 !== 1) { v.notSent = `Schritt 13 brauchte ${requests13} Anfragen; Grenze von zwei echten Anfragen`; return; }
      const req: SendRequest = { convId: conv13, prompt: 'Antworte in einem einzigen Satz: Auf welche Webseite stützt sich deine letzte Antwort?', mode: 'fast', toolAccess: 'none' };
      const est = await estimate(req);
      v.estimate = { inputTokens: est.inputTokens, maxUsd: est.cost.maxUsd, webSearch: est.webSearch.enabled, sections: est.sections.map((s) => [s.kind, s.label, s.chars, s.tokens]) };
      expect(est.cost.maxUsd ?? Infinity).toBeLessThan(WEB_STEP_MAX_USD);
      const r = await send({ ...req, confirm: est.scopeHash });
      const s = spy.streams.find((x) => x.step === '14');
      const u = usageOf(r);
      Object.assign(v, {
        status: r.status, error: r.status === 'error' ? r.error : null, usage: u, promptTokens: u ? u.input + u.cacheRead + u.cacheWrite : null,
        ratioLocalToReal: u ? +(est.inputTokens / Math.max(1, u.input + u.cacheRead + u.cacheWrite)).toFixed(2) : null,
        request: s ? { status: s.status, serverTools: s.request.serverTools, toolChoice: s.request.tool_choice, messages: s.request.messages, bodyChars: s.request.bodyChars, errorBody: s.errorBody } : null,
        text: r.status === 'done' ? short(r.message.text, 300) : null,
      });
      expect(s?.status).toBe(200);
      expect(s?.request.serverTools).toEqual([]);
      expect(r.status).toBe('done');
    });
  });
});
