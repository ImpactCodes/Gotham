/**
 * Integrationslauf gegen den echten Rust-Kern über die Dev-Brücke. Läuft nur mit gesetzter Adresse, sonst übersprungen:
 *
 *   GOTHAM_IT_BRIDGE=http://127.0.0.1:1421 npx vitest run src/modules/search/logic/integration.test.ts
 *
 * Weitere Schalter: GOTHAM_IT_OWN=1 (eigene Brücke mit eigenem Datenordner: zusätzlich Rückgängig/Wiederholen, weil das auf
 * der gemeinsamen Datenbank fremde Änderungen treffen könnte), GOTHAM_IT_PHASE=before-restart|after-restart (Fall anlegen,
 * Kern neu starten, Fall wiederfinden; Zustand in GOTHAM_IT_STATE), GOTHAM_IT_PHASE=bench (Suchzeiten, Datenordner „…bench“).
 *
 * Der Lauf legt eigene, an einer Zufallsmarke erkennbare Einträge an, prüft nur diese und entfernt sie am Ende wieder,
 * samt ihrer Zeilen im Audit-Protokoll. Über den übrigen Inhalt der Datenbank macht er keine Annahmen.
 * Abrufe an GLEIF werden mit der Probe aus docs/research/samples beantwortet (externe Hosts sind in der Cloud gesperrt).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  bridge: process.env.GOTHAM_IT_BRIDGE ?? '',
  net: null as null | ((req: { url: string }) => unknown),
  calls: [] as string[],
}));

vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  const rpc = async (cmd: string, args: unknown) => {
    env.calls.push(cmd);
    if (cmd === 'net.fetch' && env.net) {
      const body = env.net(args as { url: string });
      if (body !== undefined) {
        return { status: 200, headers: {}, body, fromCache: false, stale: false, fetchedAt: Date.now(), durationMs: 1, finalUrl: (args as { url: string }).url, redirected: false };
      }
    }
    let res: Response;
    try {
      res = await fetch(`${env.bridge}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:1420' }, body: JSON.stringify({ cmd, args }) });
    } catch {
      throw new real.CoreError({ code: 'network', message: `Brücke ${env.bridge} nicht erreichbar` });
    }
    const data = await res.json();
    if (!data.ok) throw new real.CoreError(data.error);
    return data.result;
  };
  return { ...real, rpc };
});

import type { Row } from '@/core/contracts';
import { register } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import type { SourceDef } from '@/core/types';
import {
  addItem, addNote, archive, CASE_NO, createCase, deleteCase, duplicate, exportCase, listCases, loadCase, restoreCase, unarchive,
} from '@/modules/cases/logic';
import { checkSource, listSources, setIntervalSec, sourceLog, sourceStats } from '@/modules/datasources/logic';
import {
  compare, confirmMerge, createObject, findDuplicates, importFrom, loadObject, mergeObjects, queryObjects, unmergeObjects, type ImportOutcome, type MergeOutcome,
} from '@/modules/objects/logic';
import { findByExternalId } from '@/modules/objects/logic/edit';
import { isLei } from '@/modules/objects/logic/registers';
import { gleifRecordSample } from '@/modules/objects/logic/test-fixtures';
import { history, runSearch, saved, suggest, toGeoItems, toGraphInput, toTimelineInput, type Calendar, type SearchPage } from './index';

const PHASE = process.env.GOTHAM_IT_PHASE ?? 'main';
const OWN = process.env.GOTHAM_IT_OWN === '1';
const STATE = process.env.GOTHAM_IT_STATE ?? '';
/** Zufallsmarke dieses Laufs: steht in jedem angelegten Eintrag */
const TOKEN = `lresit${Math.random().toString(36).slice(2, 8)}`;
const SAMPLE_LEI = 'W38RGI023J3WT1HWRP32';

const BERLIN: Calendar = {
  midnight: (y, m, d) => Date.UTC(y, m - 1, d) - (m >= 4 && m <= 10 ? 120 : 60) * 60_000,
  offsetMin: (t) => { const m = new Date(t + 3_600_000).getUTCMonth() + 1; return m >= 4 && m <= 10 ? 120 : 60; },
};

/** Gültige LEI aus 18 Zeichen: Prüfziffern nach ISO 17442 */
function makeLei(prefix18: string): string {
  let rest = 0;
  for (const ch of `${prefix18}00`) for (const d of /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)) rest = (rest * 10 + Number(d)) % 97;
  return `${prefix18}${String(98 - rest).padStart(2, '0')}`;
}

/* ── Buchführung über alles Angelegte ─────────────────────────────────── */
const made = { entities: new Set<string>(), articles: new Set<string>(), cases: new Set<string>(), records: new Set<string>(), merges: new Set<string>(), saved: new Set<string>() };
let auditStart = 0;
/** Importzähler der Quelle GLEIF vor dem Lauf; der Testimport darf ihn nicht dauerhaft erhöhen */
let gleifImportedBefore: number | null = null;
const call = rpc as unknown as (cmd: string, args: unknown) => Promise<any>;
const report: Record<string, unknown> = {};

async function cleanup() {
  const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
  for (const id of made.cases) await quiet(deleteCase(id));
  const entities = [...made.entities];
  const records = [...made.records];
  for (const col of ['entity_id', 'source_record_id']) {
    const ids = col === 'entity_id' ? entities : records;
    if (ids.length) await quiet(call('repo.delete_where', { table: 'evidence', where: [[col, 'in', ids]] }));
  }
  if (entities.length) {
    await quiet(call('repo.delete_where', { table: 'notes', where: [['entity_id', 'in', entities]] }));
    // erst die Verweise auf Gewinner lösen, sonst hält `merged_into` die Zeile fest
    for (const id of entities) await quiet(call('repo.upsert', { table: 'entities', row: { id, merged_into: null }, actor: 'system' }));
    for (const id of entities) await quiet(call('repo.delete', { table: 'entities', id, actor: 'system' }));
  }
  await quiet(call('repo.delete_where', { table: 'entities', where: [['name', 'like', `%${TOKEN}%`]] }));
  if (made.merges.size) await quiet(call('repo.delete_where', { table: 'merge_log', where: [['id', 'in', [...made.merges]]] }));
  if (records.length) await quiet(call('repo.delete_where', { table: 'source_records', where: [['id', 'in', records]] }));
  for (const id of made.articles) await quiet(call('repo.delete', { table: 'news_articles', id, actor: 'system' }));
  await quiet(call('repo.delete_where', { table: 'events', where: [['source_id', '=', `${TOKEN}-src`]] }));
  for (const id of made.saved) await quiet(call('repo.delete', { table: 'saved_searches', id, actor: 'system' }));
  await quiet(call('repo.delete_where', { table: 'saved_searches', where: [['name', 'like', `%${TOKEN}%`]] }));
  await quiet(call('repo.delete_where', { table: 'search_history', where: [['query', 'like', `%${TOKEN}%`]] }));
  await quiet(call('repo.delete_where', { table: 'cases', where: [['title', 'like', `%${TOKEN}%`]] }));
  if (gleifImportedBefore != null) await quiet(call('repo.upsert', { table: 'sources', row: { id: 'gleif', imported_count: gleifImportedBefore }, actor: 'system' }));
  // Zeilen dieses Laufs im Audit-Protokoll: sonst holte ein späteres „Rückgängig“ die Testdaten zurück
  const marks = [TOKEN, ...entities, ...made.cases, ...records];
  const audit: Row[] = await call('repo.list', { table: 'audit_logs', where: [['id', '>', auditStart]], limit: 50_000 }).catch(() => []);
  const mine = audit.filter((r) => { const text = JSON.stringify(r); return marks.some((m) => text.includes(m)); }).map((r) => r.id);
  for (let i = 0; i < mine.length; i += 500) await quiet(call('repo.delete_where', { table: 'audit_logs', where: [['id', 'in', mine.slice(i, i + 500)]] }));
  report.auditRowsRemoved = mine.length;
}

/** Was nach dem Aufräumen von diesem Lauf noch in der Datenbank steht (muss überall 0 sein) */
async function leftovers(): Promise<Record<string, number>> {
  const count = (table: string, where: unknown[]) => call('repo.count', { table, where }) as Promise<number>;
  return {
    entities: await count('entities', [['name', 'like', `%${TOKEN}%`]]),
    entitiesById: made.entities.size ? await count('entities', [['id', 'in', [...made.entities]]]) : 0,
    merges: made.merges.size ? await count('merge_log', [['id', 'in', [...made.merges]]]) : 0,
    articles: await count('news_articles', [['title', 'like', `%${TOKEN}%`]]),
    events: await count('events', [['source_id', '=', `${TOKEN}-src`]]),
    cases: await count('cases', [['title', 'like', `%${TOKEN}%`]]),
    saved: await count('saved_searches', [['name', 'like', `%${TOKEN}%`]]),
    history: await count('search_history', [['query', 'like', `%${TOKEN}%`]]),
    records: made.records.size ? await count('source_records', [['id', 'in', [...made.records]]]) : 0,
    searchIndex: ((await call('search.query', { text: TOKEN, fuzzy: false, limit: 5 })) as { total: number }).total,
  };
}

const allSources = () => Object.values(import.meta.glob('/src/sources/*.source.ts', { eager: true }) as Record<string, { default?: SourceDef[] }>).flatMap((m) => m.default ?? []);

beforeAll(async () => {
  if (!env.bridge) return;
  register('sources', allSources());
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  const [last] = await call('repo.list', { table: 'audit_logs', orderBy: [{ col: 'id', desc: true }], limit: 1 });
  auditStart = last?.id ?? 0;
  gleifImportedBefore = ((await call('repo.get', { table: 'sources', id: 'gleif' })) as Row | null)?.imported_count ?? 0;
  report.bridge = env.bridge;
  report.token = TOKEN;
  report.core = await call('system.info', {});
});

/* ════════════════════════════ Hauptlauf ════════════════════════════════ */
describe.skipIf(!env.bridge || PHASE !== 'main')('Integrationslauf gegen den echten Kern', () => {
  const ids: Record<string, string> = {};
  const day = (iso: string) => Date.parse(iso);

  afterAll(async () => {
    await cleanup();
    report.leftovers = await leftovers();
    report.rpcCalls = env.calls.length;
    console.log(`L-RES-INTEGRATION ${JSON.stringify(report)}`);
    expect(Object.values(report.leftovers as Record<string, number>).every((n) => n === 0), JSON.stringify(report.leftovers)).toBe(true);
  }, 120_000);

  it('legt den Testdatensatz an', async () => {
    const article = (key: string, p: Row) => ({
      id: `${TOKEN}-${key}`, feed_id: `${TOKEN}-feed`, publisher: `Testverlag ${TOKEN}`, url: `https://example.org/${TOKEN}/${key}`, summary: '', scope: 'DE', category: 'politik',
      lang: 'de', country: 'DE', fetched_at: Date.now(), published_at: day('2025-06-15T10:00:00Z'), ...p,
    });
    const articles = [
      article('bahn1', { title: `Deutsche Bahn investiert in Infrastruktur ${TOKEN}`, summary: 'Die Deutsche Bahn baut Strecken aus.' }),
      article('bahn2', { title: `Deutsche Bahn meldet Fahrgastrekord ${TOKEN}`, summary: 'Mehr Reisende als je zuvor.' }),
      article('bahn3', { title: `Bahn baut: deutsche Infrastruktur im Blick ${TOKEN}`, summary: 'Deutsche Infrastruktur und die Bahn.' }),
      article('bt1', { title: `Haushaltsdebatte ${TOKEN}`, publisher: `Deutscher Bundestag ${TOKEN}`, published_at: day('2025-03-01T09:00:00Z') }),
      article('bt2', { title: `Aktuelle Stunde ${TOKEN}`, publisher: `Deutscher Bundestag ${TOKEN}`, published_at: day('2024-06-01T09:00:00Z') }),
      article('fl1', { title: `Stadtfest ${TOKEN}`, place: 'Flensburg', region: 'Schleswig-Holstein', lat: 54.78, lon: 9.43 }),
      article('hw1', { title: `Hochwasser an der Elbe ${TOKEN}`, summary: 'Pegel steigen.' }),
      article('hw2', { title: `Küste bereitet sich vor ${TOKEN}`, summary: 'Eine Sturmflut wird erwartet.' }),
      article('hw3', { title: `Sonniges Wochenende ${TOKEN}`, summary: 'Kein Regen in Sicht.' }),
      // Mitternacht in Berlin: 00:30 Uhr am 1. Januar ist in UTC noch der 31. Dezember
      article('tz1', { title: `Neujahr nach Mitternacht ${TOKEN}`, published_at: day('2024-12-31T23:30:00Z') }),
      article('tz2', { title: `Silvester vor Mitternacht ${TOKEN}`, published_at: day('2024-12-31T22:30:00Z') }),
    ];
    for (const a of articles) made.articles.add(a.id);
    expect(await call('news.upsert_many', { articles })).toMatchObject({ inserted: articles.length });
    const event = (n: number, p: Row) => ({ id: `${TOKEN}-src:${n}`, layer_id: `${TOKEN}-layer`, source_id: `${TOKEN}-src`, type: 'warning', fetched_at: Date.now(), country: 'DE', ...p });
    expect(await call('events.upsert_many', { events: [
      event(1, { title: `Sturmwarnung ${TOKEN}`, region: 'Flensburg', lat: 54.79, lon: 9.44, event_time: day('2025-05-01T06:00:00Z') }),
      event(2, { title: `Sturmwarnung Kiel ${TOKEN}`, region: 'Kiel', lat: 54.32, lon: 10.13, event_time: day('2025-05-02T06:00:00Z') }),
      event(3, { title: `Undatierte Meldung ${TOKEN}`, region: 'Flensburg' }),
    ] })).toMatchObject({ inserted: 3 });

    const object = async (key: string, input: Parameters<typeof createObject>[0]) => {
      const r = await createObject(input);
      expect(r.status).toBe('created');
      if (r.status === 'created') { ids[key] = r.object.id; made.entities.add(r.object.id); }
    };
    await object('orgDE', { type: 'organization', name: `Hafenverband ${TOKEN}`, country: 'DE', description: 'Verband der Hafenbetriebe' });
    await object('orgAT', { type: 'organization', name: `Hafenverband ${TOKEN}`, country: 'AT' });
    await object('compDE', { type: 'company', name: `Hafenbetrieb ${TOKEN} GmbH`, country: 'DE', lat: 54.32, lon: 10.13 });
    await object('quarz', { type: 'company', name: `Quarzwerkstatt${TOKEN}`, country: 'DE' });
    await call('repo.upsert', { table: 'entities', row: { id: ids.compDE, ai_summary: `Zusammenfassung der KI: Der Betrieb gilt als Umschlagknoten${TOKEN}.` }, actor: 'ai' });
    report.dataset = { articles: articles.length, events: 3, entities: 4 };
  }, 60_000);

  describe('Suche (Anforderung 17)', () => {
    const run = async (text: string, extra = {}) => {
      const r = await runSearch({ text, pageSize: 500, record: false, ...extra }, { calendar: BERLIN });
      expect(r.state === 'ok' || r.state === 'empty', `${text}: ${JSON.stringify(r).slice(0, 300)}`).toBe(true);
      return r as SearchPage;
    };
    const keys = (r: SearchPage) => r.exact.map((h) => h.refId);
    const timings: Record<string, number> = {};

    it('"Deutsche Bahn" AND Infrastruktur: Wortgruppe und UND', async () => {
      const r = await run('"Deutsche Bahn" AND Infrastruktur');
      timings['"Deutsche Bahn" AND Infrastruktur'] = r.tookMs;
      expect(keys(r)).toContain(`${TOKEN}-bahn1`);
      expect(keys(r)).not.toContain(`${TOKEN}-bahn2`);   // Wortgruppe ja, zweites Wort fehlt
      expect(keys(r)).not.toContain(`${TOKEN}-bahn3`);   // beide Wörter, aber nicht als Wortgruppe
      const hit = r.exact.find((h) => h.refId === `${TOKEN}-bahn1`)!;
      expect(hit).toMatchObject({ kind: 'article', isAi: false, origin: 'exact', atKind: 'published', dateLabel: { de: 'Veröffentlicht am' } });
      // Hervorhebung: Fundstellen im Ausschnitt und Suchwörter im Titel
      expect(hit.snippetParts.some((p) => p.match)).toBe(true);
      expect(hit.titleParts.filter((p) => p.match).map((p) => p.text)).toEqual(['Deutsche Bahn', 'Infrastruktur']);
    });

    it('type:organization country:DE: Objekttyp- und Länderfilter ohne Suchwort', async () => {
      const r = await run('type:organization country:DE');
      timings['type:organization country:DE'] = r.tookMs;
      expect(keys(r)).toContain(ids.orgDE);
      expect(keys(r)).not.toContain(ids.orgAT);
      expect(keys(r)).not.toContain(ids.compDE);
      expect(r.exact.every((h) => (h.type ?? '').toLowerCase() === 'organization' && (h.country ?? '').toUpperCase() === 'DE')).toBe(true);
    });

    it('source:Bundestag after:2025-01-01: Quellen- und Datumsfilter', async () => {
      const r = await run('source:Bundestag after:2025-01-01');
      timings['source:Bundestag after:2025-01-01'] = r.tookMs;
      expect(keys(r)).toContain(`${TOKEN}-bt1`);
      expect(keys(r)).not.toContain(`${TOKEN}-bt2`);     // richtige Quelle, aber 2024
      expect(keys(r)).not.toContain(`${TOKEN}-bahn1`);   // 2025, aber andere Quelle
      // das Datum ging als Zahl im Kalender der Oberfläche an den Kern, nicht als Text
      expect(r.sent).toMatchObject({ text: 'source:Bundestag', after: BERLIN.midnight(2025, 1, 1), tzOffsetMin: 60 });
    });

    it('Datumsfilter gilt im Kalender der Oberfläche: 00:30 Uhr am 1. Januar in Berlin gehört zum 1. Januar', async () => {
      const after = await run(`${TOKEN} after:2025-01-01 before:2025-01-02`);
      expect(keys(after)).toContain(`${TOKEN}-tz1`);
      expect(keys(after)).not.toContain(`${TOKEN}-tz2`);
      const before = await run(`${TOKEN} before:2025-01-01 after:2024-12-31`);
      expect(keys(before)).toContain(`${TOKEN}-tz2`);
      expect(keys(before)).not.toContain(`${TOKEN}-tz1`);
      // dieselbe Grenze über die Datumsauswahl statt über den Text
      const picker = await run(TOKEN, { kinds: ['article'], from: BERLIN.midnight(2025, 1, 1), to: BERLIN.midnight(2025, 1, 2) });
      expect(keys(picker)).toEqual([`${TOKEN}-tz1`]);
    });

    it('type:event location:Flensburg: Ereignisse an einem Ort', async () => {
      const r = await run('type:event location:Flensburg');
      timings['type:event location:Flensburg'] = r.tookMs;
      expect(keys(r)).toContain(`${TOKEN}-src:1`);
      expect(keys(r)).toContain(`${TOKEN}-src:3`);
      expect(keys(r)).not.toContain(`${TOKEN}-src:2`);   // Ereignis in Kiel
      expect(keys(r)).not.toContain(`${TOKEN}-fl1`);     // Flensburg, aber eine Nachricht
      // ein undatiertes Ereignis trägt die erste Sichtung, und das Datum sagt das auch
      expect(r.exact.find((h) => h.refId === `${TOKEN}-src:3`)).toMatchObject({ atKind: 'seen', dateLabel: { de: 'Zuerst abgerufen am' } });
      expect(r.exact.find((h) => h.refId === `${TOKEN}-src:1`)).toMatchObject({ atKind: 'event', at: day('2025-05-01T06:00:00Z') });
    });

    it('"Hochwasser" OR "Sturmflut": ODER über zwei Wortgruppen', async () => {
      const r = await run('"Hochwasser" OR "Sturmflut"');
      timings['"Hochwasser" OR "Sturmflut"'] = r.tookMs;
      expect(keys(r)).toContain(`${TOKEN}-hw1`);
      expect(keys(r)).toContain(`${TOKEN}-hw2`);
      expect(keys(r)).not.toContain(`${TOKEN}-hw3`);
      report.exampleQueriesMs = timings;
    });

    it('weitere Operatoren: NOT, Klammern, Präfix, Geofilter, Objektartfilter', async () => {
      expect(keys(await run(`${TOKEN} Bahn NOT Fahrgastrekord`)).sort()).toEqual([`${TOKEN}-bahn1`, `${TOKEN}-bahn3`]);
      expect(keys(await run(`${TOKEN} (Hochwasser OR Sturmflut) -Elbe`))).toEqual([`${TOKEN}-hw2`]);
      expect(keys(await run(`${TOKEN} Fahrgast*`))).toEqual([`${TOKEN}-bahn2`]);
      const geo = await run(TOKEN, { bbox: [9.3, 54.7, 9.6, 54.9] });
      expect(keys(geo).sort()).toEqual([`${TOKEN}-fl1`, `${TOKEN}-src:1`].sort());
      const onlyObjects = await run(TOKEN, { kinds: ['entity'] });
      expect(keys(onlyObjects).sort()).toEqual([ids.orgDE, ids.orgAT, ids.compDE].sort());
      expect(Object.keys(onlyObjects.facets.kind)).toEqual(['entity']);
      // ß und ss, Umlaute ohne Punkte
      expect(keys(await run(`${TOKEN} kuste`))).toEqual([`${TOKEN}-hw2`]);
    });

    it('unscharfe Vorschläge stehen getrennt und zählen nicht als Treffer', async () => {
      const r = await run(`Quarzwerkstat${TOKEN}`);
      expect(r).toMatchObject({ state: 'empty', total: 0 });
      expect(r.exact).toEqual([]);
      expect(r.fuzzyTotal).toBeGreaterThanOrEqual(1);
      expect(r.suggestions.map((h) => h.refId)).toContain(ids.quarz);
      expect(r.suggestions.every((h) => h.origin === 'suggestion' && h.fuzzy)).toBe(true);
      expect(Object.values(r.facets.kind).reduce((a, b) => a + b, 0)).toBe(0);
      const strict = await run(`Quarzwerkstat${TOKEN}`, { fuzzy: false });
      expect(strict).toMatchObject({ state: 'empty', fuzzyTotal: 0, suggestions: [] });
    });

    it('Treffer aus KI-Text sind gekennzeichnet, getrennt gezählt und abschaltbar', async () => {
      const r = await run(`Umschlagknoten${TOKEN}`);
      expect(r).toMatchObject({ state: 'ok', total: 1, aiTotal: 1, textTotal: 0 });
      expect(r.exact[0]).toMatchObject({ refId: ids.compDE, isAi: true, matchedIn: 'ai' });
      expect(r.exact[0].snippetParts.some((p) => p.match)).toBe(true);
      const without = await run(`Umschlagknoten${TOKEN}`, { includeAi: false, fuzzy: false });
      expect(without).toMatchObject({ state: 'empty', total: 0, aiTotal: 0 });
      // ein Treffer aus Originaltext zählt nicht als KI-Treffer
      expect(await run(`Hafenbetrieb ${TOKEN}`)).toMatchObject({ total: 1, aiTotal: 0, textTotal: 1 });
    });

    it('ungültige Abfrage, leere Eingabe und keine Treffer sind verschiedene Zustände; die ungültige erreicht den Kern nicht', async () => {
      const before = env.calls.length;
      expect((await runSearch(`"${TOKEN} offen`)).state).toBe('invalid');
      expect((await runSearch(`${TOKEN} after:2025-02-30`)).state).toBe('invalid');
      expect((await runSearch('   ')).state).toBe('idle');
      expect(env.calls.length).toBe(before);
      expect(await run(`gibtesnicht${TOKEN}`, { fuzzy: false })).toMatchObject({ state: 'empty', total: 0 });
    });

    it('Autovervollständigung, gespeicherte Abfragen und Suchhistorie', async () => {
      const s = await suggest(`Hafenverb`, { withHistory: false });
      expect(s.error).toBeNull();
      expect(s.items.filter((i) => i.type === 'object').map((i) => i.refId)).toEqual(expect.arrayContaining([ids.orgDE]));
      const stored = await saved.save(`Bahn ${TOKEN}`, { text: `${TOKEN} Bahn`, kinds: ['article'] });
      made.saved.add(stored.id);
      expect((await saved.list()).find((x) => x.id === stored.id)).toMatchObject({ name: `Bahn ${TOKEN}`, request: { text: `${TOKEN} Bahn`, kinds: ['article'] } });
      const again = await saved.run(stored.id) as SearchPage;
      expect(again.total).toBe(3);
      await vi.waitFor(async () => expect((await history.list({ limit: 20 })).some((h) => h.query === `${TOKEN} Bahn` && h.hits === 3)).toBe(true), { timeout: 5000 });
      expect((await suggest(`${TOKEN} Ba`)).items.some((i) => i.type === 'history' && i.text === `${TOKEN} Bahn`)).toBe(true);
      await saved.remove(stored.id);
      expect((await saved.list()).some((x) => x.id === stored.id)).toBe(false);
    });

    it('Ergebnis als Karte, Graph und Zeitleiste', async () => {
      const r = await run(TOKEN);
      const all = [...r.exact];
      const geo = toGeoItems(all);
      expect(geo.items.map((i) => i.id).sort()).toEqual([`${TOKEN}-src:1`, `${TOKEN}-src:2`, `search:article:${TOKEN}-fl1`, `search:entity:${ids.compDE}`].sort());
      expect(geo.withoutPlace).toBe(all.length - 4);
      expect(toGraphInput(all).entityIds.sort()).toEqual([ids.orgDE, ids.orgAT, ids.compDE].sort());
      const t = toTimelineInput(all);
      expect(t.entries.filter((e) => e.kind === 'event').map((e) => e.refId)).toEqual([`${TOKEN}-src:1`, `${TOKEN}-src:2`]);
      expect(t.undated.map((e) => e.refId)).toEqual([`${TOKEN}-src:3`]);
      expect(t.entries.filter((e) => e.kind === 'article')).toHaveLength(11);
      report.searchTotalForToken = r.total;
    });
  });

  describe('Objekte (Anforderungen 19 und 22)', () => {
    let lei = SAMPLE_LEI;
    let done: Extract<ImportOutcome, { status: 'imported' | 'updated' | 'unchanged' }>;

    it('gleichnamige Objekte bleiben in Tabelle und Vergleich unterscheidbar', async () => {
      const page = await queryObjects({ filter: { nameContains: `Hafenverband ${TOKEN}` }, sort: [{ column: 'country' }] });
      expect(page.total).toBe(2);
      expect(page.rows.map((r) => r.distinction.join(' · '))).toEqual(['Organisation · AT', 'Organisation · DE']);
      const cmp = await compare([ids.orgDE, ids.orgAT]);
      expect(cmp.rows.find((r) => r.id === 'field:name')!.state).toBe('same');
      expect(cmp.rows.find((r) => r.id === 'field:country')).toMatchObject({ state: 'different', values: [['DE'], ['AT']] });
    });

    it('importiert die GLEIF-Probe: Objekt, Quellendatensatz, jede Angabe rückverfolgbar', async () => {
      const sample = gleifRecordSample();
      // Trägt die Datenbank die LEI der Probe schon an einem echten Objekt, bekommt der Testimport eine eigene Kennung
      if (await findByExternalId('lei', SAMPLE_LEI)) {
        lei = makeLei(`LRES${TOKEN.slice(6).toUpperCase()}00000000`.slice(0, 18));
        sample.data.id = lei;
        sample.data.attributes.lei = lei;
        report.gleifSample = 'Probe mit eigener Test-LEI (die LEI der Probe ist in der Datenbank vergeben)';
      } else report.gleifSample = 'Probe unverändert';
      expect(isLei(lei)).toBe(true);
      sample.data.attributes.entity.otherNames = [{ name: `Importprobe ${TOKEN}`, language: 'de', type: 'TRADING_OR_OPERATING_NAME' }];
      env.net = (req) => (req.url.includes('api.gleif.org') ? sample : undefined);
      const r = await importFrom('gleif', lei);
      expect(r.status, JSON.stringify(r).slice(0, 400)).toBe('imported');
      done = r as typeof done;
      made.entities.add(done.entityId);
      made.records.add(done.recordId);
      ids.gleif = done.entityId;
      expect(done).toMatchObject({ source: 'gleif', nativeId: lei, publishedAt: Date.UTC(2026, 8, 1, 15, 35, 21), added: { properties: 17, externalIds: ['lei'] }, conflicts: [] });

      const file = (await loadObject(done.entityId))!;
      expect(file).toMatchObject({ name: 'Siemens Aktiengesellschaft', type: 'company', country: 'DE', origin: 'import', aliases: [`Importprobe ${TOKEN}`] });
      expect(file.externalIds).toEqual([expect.objectContaining({ register: 'lei', value: lei, unique: true })]);
      expect(file.traceability).toEqual({ sourced: 17, manual: 0, ai: 0, unsourced: 0 });
      for (const g of file.properties) for (const v of g.values) expect(v.source, g.key).toMatchObject({ sourceId: 'gleif', nativeId: lei, publishedAt: Date.UTC(2026, 8, 1, 15, 35, 21) });
      expect(file.sources).toHaveLength(1);
      expect(file.sources[0]).toMatchObject({ sourceName: 'GLEIF (LEI-Register)', license: 'CC0 1.0', url: `https://api.gleif.org/api/v1/lei-records/${lei}` });
      expect(file.sources[0].fetchedAt).toBeGreaterThan(Date.now() - 60_000);
      expect(file.evidence).toEqual([expect.objectContaining({ kind: 'record' })]);
      expect(file.history.some((h) => h.action === 'insert' && h.table === 'entities')).toBe(true);
      expect(file.history.filter((h) => h.table === 'entity_properties')).toHaveLength(17);
      report.gleifImport = { properties: done.added.properties, history: file.history.length };

      // zweiter Import: nichts doppelt
      expect(await importFrom('gleif', lei)).toMatchObject({ status: 'unchanged', entityId: done.entityId });
      // über die Volltextsuche auffindbar, auch über die Kennung
      const found = await runSearch({ text: lei, record: false, fuzzy: false }) as SearchPage;
      expect(found.exact.map((h) => h.refId)).toContain(done.entityId);
    }, 60_000);

    it('findet Dubletten mit Begründung; ein Namensvetter ohne Kennung ist nur ein Verdacht', async () => {
      const twin = await createObject({ type: 'company', name: 'Siemens Aktiengesellschaft', country: 'DE', description: `Namensvetter ${TOKEN}` });
      const other = await createObject({ type: 'company', name: 'Siemens Aktiengesellschaft', country: 'DE', description: `Andere LEI ${TOKEN}`, externalIds: { lei: makeLei(`LRES${TOKEN.slice(6).toUpperCase()}99999999`.slice(0, 18)) } });
      if (twin.status !== 'created' || other.status !== 'created') throw new Error('Testobjekte nicht angelegt');
      ids.twin = twin.object.id; ids.other = other.object.id;
      made.entities.add(ids.twin); made.entities.add(ids.other);
      // bis das Aufräumen sie über die Marke findet, tragen sie sie im Namen nicht: deshalb über die Kennung gemerkt
      const pairs = await findDuplicates({ entityId: ids.gleif, limit: 50 });
      const withTwin = pairs.find((p) => [p.a.id, p.b.id].includes(ids.twin))!;
      expect(withTwin).toMatchObject({ nameOnly: true, conflictExpected: false });
      expect(withTwin.reasons.map((r) => r.code)).toContain('same_name');
      expect(withTwin.reasons[0].text.de).toBe('Gleicher Name (nach Normalisierung)');
      // verschiedene LEI: der Kern schlägt das Paar gar nicht erst vor
      expect(pairs.some((p) => [p.a.id, p.b.id].includes(ids.other))).toBe(false);
      report.duplicates = { reason: withTwin.reasons.map((r) => r.code).join(';'), score: withTwin.score };
    });

    it('verschmilzt ohne Widerspruch direkt; bei Widerspruch erst nach vorgelegter Entscheidung; trennt in der richtigen Reihenfolge', async () => {
      const first = await mergeObjects(ids.gleif, ids.twin);
      expect(first.status, JSON.stringify(first)).toBe('merged');
      const m1 = (first as Extract<MergeOutcome, { status: 'merged' }>).mergeId;
      made.merges.add(m1);

      const mergesBefore = env.calls.filter((c) => c === 'entities.merge').length;
      const second = await mergeObjects(ids.gleif, ids.other);
      expect(second.status).toBe('conflict');
      const decision = (second as Extract<MergeOutcome, { status: 'conflict' }>).decision;
      expect(decision.conflicts).toEqual([expect.objectContaining({ field: 'lei', blocking: true })]);
      // nichts verschmolzen: beide Objekte stehen noch einzeln da
      expect((await loadObject(ids.other))!.id).toBe(ids.other);
      expect(env.calls.filter((c) => c === 'entities.merge').length).toBe(mergesBefore + 1);

      const forced = await confirmMerge(decision);
      expect(forced.status, JSON.stringify(forced)).toBe('merged');
      const m2 = (forced as Extract<MergeOutcome, { status: 'merged' }>).mergeId;
      made.merges.add(m2);
      const merged = (await loadObject(ids.other))!;
      expect(merged).toMatchObject({ id: ids.gleif, redirectedFrom: ids.other });
      // die Kennung des Gewinners gilt; die abweichende des aufgegangenen Datensatzes bleibt in der Akte sichtbar
      expect(merged.externalIds.find((x) => x.register === 'lei')!.value).toBe(done.nativeId);
      expect(merged.merges.find((m) => m.mergeId === m2)!.otherIds).toEqual([expect.objectContaining({ register: 'lei' })]);
      expect(merged.merges).toHaveLength(2);

      // die frühere Verschmelzung lässt sich erst trennen, wenn die spätere getrennt ist
      const blocked = await unmergeObjects(m1);
      expect(blocked).toMatchObject({ status: 'blocked_by_later', laterMergeId: m2, later: { winner: 'Siemens Aktiengesellschaft' } });
      expect(await unmergeObjects(m2)).toEqual({ status: 'unmerged', mergeId: m2 });
      expect(await unmergeObjects(m1)).toEqual({ status: 'unmerged', mergeId: m1 });
      expect(await unmergeObjects(m1)).toMatchObject({ status: 'already_undone' });
      for (const id of [ids.twin, ids.other]) expect((await loadObject(id))!).toMatchObject({ id, redirectedFrom: null });
      expect((await loadObject(ids.other))!.externalIds.find((x) => x.register === 'lei')!.value).not.toBe(done.nativeId);
      // ab R2c nennt der Kern, was mit den abweichenden Werten geschah; ein älterer Kern liefert die Listen nicht (dann leer)
      const outcome = forced as Extract<MergeOutcome, { status: 'merged' }>;
      expect(Array.isArray(outcome.storedOnWinner) && Array.isArray(outcome.leftOnLoser)).toBe(true);
      report.merge = { conflictFields: decision.conflicts.map((c) => c.field), unmergeBlockedByLater: true, leftOnLoser: outcome.leftOnLoser.map((d) => d.field), storedOnWinner: outcome.storedOnWinner.map((k) => k.storedAs) };
    }, 60_000);
  });

  describe('Fälle (Anforderung 20, AK 19)', () => {
    it('legt einen Fall an, füllt ihn, lädt die Akte, dupliziert, archiviert, exportiert und stellt wieder her', async () => {
      const c = await createCase({ title: `Hafenausbau ${TOKEN}`, question: 'Wer finanziert den Ausbau?', priority: 'high', tags: ['Hafen', TOKEN] });
      made.cases.add(c.id);
      expect(CASE_NO.test(c.case_no)).toBe(true);
      expect(c).toMatchObject({ status: 'open', priority: 'high', tags_json: ['Hafen', TOKEN] });

      expect((await addItem(c.id, { kind: 'entity', refId: ids.orgDE, label: `Hafenverband ${TOKEN}` })).status).toBe('added');
      expect((await addItem(c.id, { kind: 'entity', refId: ids.orgDE, label: 'doppelt' })).status).toBe('exists');
      await addItem(c.id, { kind: 'entity', refId: ids.orgAT, label: `Hafenverband ${TOKEN}` });
      await addItem(c.id, { kind: 'article', refId: `${TOKEN}-hw1`, label: 'Hochwasser' });
      await addItem(c.id, { kind: 'event', refId: `${TOKEN}-src:1`, label: 'Sturmwarnung', payload: { lat: 54.79 } });
      await addItem(c.id, { kind: 'map_view', label: 'Förde', payload: { zoom: 11, center: [9.43, 54.78] } });
      await addNote(c.id, { kind: 'hypothesis', body: 'Der Bund trägt die Hälfte.' });
      await addNote(c.id, { kind: 'note', body: 'Erste Notiz' });

      const file = (await loadCase(c.id))!;
      expect(file.summary).toMatchObject({ caseNo: c.case_no, title: `Hafenausbau ${TOKEN}`, question: 'Wer finanziert den Ausbau?', caseNoValid: true });
      expect(file.counts).toMatchObject({ items: 5, objects: 2, articles: 1, events: 1, mapViews: 1, notes: 2, hypotheses: 1, missing: 0 });
      expect(file.objects.map((o) => o.ref.distinction.join(' · ')).sort()).toEqual(['Organisation · AT', 'Organisation · DE']);
      expect(file.sources.map((s) => s.name).sort()).toEqual([`${TOKEN}-src`, `Testverlag ${TOKEN}`].sort());
      expect(file.activity.length).toBeGreaterThanOrEqual(7);
      expect(file.partial).toEqual([]);
      // die Fallnummer ist über die Suche auffindbar
      const hit = await runSearch({ text: `Hafenausbau ${TOKEN}`, kinds: ['case'], record: false }) as SearchPage;
      expect(hit.exact.map((h) => h.refId)).toEqual([c.id]);

      const copy = await duplicate(c.id);
      made.cases.add(copy.case.id);
      expect(copy.case.case_no).not.toBe(c.case_no);
      expect(CASE_NO.test(copy.case.case_no)).toBe(true);
      expect((await loadCase(copy.case.id))!.counts).toMatchObject({ items: 5, notes: 2 });

      expect((await archive(c.id)).status).toBe('archived');
      expect((await listCases({ text: TOKEN })).map((x) => x.id)).not.toContain(c.id);
      expect((await listCases({ text: TOKEN, archived: 'only' })).map((x) => x.id)).toEqual([c.id]);
      expect((await unarchive(c.id)).status).toBe('open');

      const archiveFile = await exportCase(c.id, { includeDocuments: true, save: false });
      expect(archiveFile.fileName).toBe(`${c.case_no}.gcase.zip`);
      expect(archiveFile.size).toBeGreaterThan(500);
      const restored = await restoreCase(archiveFile.dataBase64, c.case_no);
      expect(restored.status).toBe('restored');
      if (restored.status === 'restored') {
        made.cases.add(restored.case.id);
        expect(restored.renumbered).toBe(true);
        expect(restored.case.id).not.toBe(c.id);
        const back = (await loadCase(restored.case.id))!;
        expect(back.summary.title).toBe(`Hafenausbau ${TOKEN}`);
        expect(back.counts).toMatchObject({ items: 5, notes: 2, hypotheses: 1 });
        // Objekte im wiederhergestellten Fall: neue Zeilen mit neuen Kennungen, weil die alten noch vergeben sind
        for (const o of back.objects) made.entities.add(o.ref.id);
      }
      expect(await restoreCase(btoa('kein archiv'))).toMatchObject({ status: 'invalid' });
      report.case = { caseNo: c.case_no, copyNo: copy.case.case_no, archiveBytes: archiveFile.size, activity: file.activity.length };
    }, 90_000);
  });

  describe('Quellenverwaltung (Anforderung 29)', () => {
    it('listet alle registrierten Quellen mit Zustand aus dem Kern und zeigt keinen Schlüsselwert', async () => {
      const views = await listSources();
      const stats = sourceStats(views);
      expect(views.length).toBe(allSources().length);
      expect(stats.byAccess.free + stats.byAccess.key + stats.byAccess.paid + stats.byAccess.unavailable).toBe(views.length);
      expect(views.filter((v) => v.access === 'unavailable').every((v) => !v.enabled && v.health === 'unavailable' && !!v.accessNote)).toBe(true);
      expect(views.filter((v) => v.access !== 'free' && v.secrets.some((s) => s.required && !s.present)).every((v) => v.health === 'disabled' || v.health === 'needs_key')).toBe(true);
      expect(JSON.stringify(views)).not.toContain('"hint"');
      const mine = Object.fromEntries(views.filter((v) => v.category === 'registry').map((v) => [v.id, v.health]));
      expect(mine).toMatchObject({ 'bundestag-dip': 'unavailable', lobbyregister: 'unavailable', opencorporates: 'disabled' });
      report.sources = { total: views.length, ...stats.byAccess, enabled: stats.enabled };
    }, 60_000);

    it('Intervall wird im Kern gespeichert und zurückgesetzt; Verbindungstest und Protokoll laufen', async () => {
      const before = (await call('repo.get', { table: 'sources', id: 'gleif' })) as Row | null;
      expect(await setIntervalSec('gleif', 7200)).toEqual({ ok: true });
      expect(((await call('repo.get', { table: 'sources', id: 'gleif' })) as Row).interval_sec).toBe(7200);
      expect((await listSources()).find((v) => v.id === 'gleif')!.interval).toMatchObject({ userSec: 7200, effectiveSec: 7200 });
      expect(await setIntervalSec('gleif', before?.interval_sec ?? null)).toEqual({ ok: true });
      expect(((await call('repo.get', { table: 'sources', id: 'gleif' })) as Row).interval_sec ?? null).toBe(before?.interval_sec ?? null);
      // Verbindungstest mit umgeleiteter Antwort (die Probe); ohne Umleitung meldet der Kern hier „keine Verbindung“
      env.net = (req) => (req.url.includes('api.gleif.org') ? gleifRecordSample() : undefined);
      expect(await checkSource('gleif')).toMatchObject({ state: 'ok', count: 1 });
      expect(await checkSource('bundestag-dip')).toMatchObject({ state: 'skipped' });
      env.net = null;
      const log = await sourceLog({ limit: 5 });
      expect(Array.isArray(log)).toBe(true);
      report.sourceLogRows = log.length;
    }, 60_000);
  });

  describe.skipIf(!OWN)('Rückgängig und Wiederholen (nur eigene Brücke)', () => {
    it('ein Import ist ein Schritt: Rückgängig entfernt Objekt und Angaben, Wiederholen bringt sie zurück', async () => {
      const lei = makeLei(`UNDO${TOKEN.slice(6).toUpperCase()}00000000`.slice(0, 18));
      const sample = gleifRecordSample();
      sample.data.id = lei;
      sample.data.attributes.lei = lei;
      sample.data.attributes.entity.legalName.name = `Undoprobe ${TOKEN} AG`;
      env.net = (req) => (req.url.includes('api.gleif.org') ? sample : undefined);
      const r = await importFrom('gleif', lei);
      env.net = null;
      if (r.status !== 'imported') throw new Error(`Import: ${r.status}`);
      made.entities.add(r.entityId);
      made.records.add(r.recordId);
      const props = () => call('repo.count', { table: 'entity_properties', where: [['entity_id', '=', r.entityId]] }) as Promise<number>;
      expect(await props()).toBe(17);
      const undone = await call('audit.undo', {});
      expect(undone).not.toBeNull();
      expect(await loadObject(r.entityId)).toBeNull();
      expect(await props()).toBe(0);
      expect(((await runSearch({ text: `Undoprobe ${TOKEN}`, record: false, fuzzy: false })) as SearchPage).total).toBe(0);
      const redone = await call('audit.redo', {});
      expect(redone).not.toBeNull();
      report.undoLabel = undone.label;
      expect((await loadObject(r.entityId))!.traceability.sourced).toBe(17);
      expect(((await runSearch({ text: `Undoprobe ${TOKEN}`, record: false, fuzzy: false })) as SearchPage).total).toBe(1);
      report.undoRedo = 'Import rückgängig und wiederholt: 17 Angaben weg und wieder da';
    }, 60_000);

    it('Fall anlegen, rückgängig, wiederholen', async () => {
      const c = await createCase({ title: `Undofall ${TOKEN}` });
      made.cases.add(c.id);
      expect(await call('audit.undo', {})).toMatchObject({ label: expect.stringContaining(`Undofall ${TOKEN}`) });
      expect(await loadCase(c.id)).toBeNull();
      expect(await call('audit.redo', {})).toMatchObject({ label: expect.stringContaining(`Undofall ${TOKEN}`) });
      expect((await loadCase(c.id))!.summary.caseNo).toBe(c.case_no);
    });
  });
});

/* ════════════════ AK 19: Fall überlebt den Neustart des Kerns ═══════════ */
describe.skipIf(!env.bridge || PHASE !== 'before-restart')('vor dem Neustart', () => {
  it('legt einen Fall mit Inhalt an und merkt ihn sich', async () => {
    const c = await createCase({ title: `Neustartfall ${TOKEN}`, question: 'Übersteht der Fall den Neustart?', priority: 'critical', tags: ['Neustart'] });
    const org = await createObject({ type: 'authority', name: `Hafenamt ${TOKEN}`, country: 'DE' });
    if (org.status !== 'created') throw new Error('Objekt nicht angelegt');
    await addItem(c.id, { kind: 'entity', refId: org.object.id, label: `Hafenamt ${TOKEN}` });
    await addNote(c.id, { kind: 'hypothesis', body: 'Bleibt erhalten.' });
    writeFileSync(STATE, JSON.stringify({ caseId: c.id, caseNo: c.case_no, entityId: org.object.id, token: TOKEN, startedAt: (report.core as { startedAt: number }).startedAt }));
    expect(existsSync(STATE)).toBe(true);
  });
});

describe.skipIf(!env.bridge || PHASE !== 'after-restart')('nach dem Neustart', () => {
  it('findet den Fall mit Nummer, Inhalt und Aktivitätsprotokoll wieder und räumt auf', async () => {
    const state = JSON.parse(readFileSync(STATE, 'utf8')) as { caseId: string; caseNo: string; entityId: string; token: string; startedAt: number };
    // wirklich ein anderer Prozess des Kerns
    expect((report.core as { startedAt: number }).startedAt).toBeGreaterThan(state.startedAt);
    const file = (await loadCase(state.caseId))!;
    expect(file.summary).toMatchObject({ caseNo: state.caseNo, title: `Neustartfall ${state.token}`, priority: 'critical', tags: ['Neustart'] });
    expect(file.objects.map((o) => o.ref.id)).toEqual([state.entityId]);
    expect(file.hypotheses.map((h) => h.body)).toEqual(['Bleibt erhalten.']);
    expect(file.activity.length).toBeGreaterThanOrEqual(3);
    expect((await listCases({ text: state.token })).map((c) => c.caseNo)).toEqual([state.caseNo]);
    const found = await runSearch({ text: `Neustartfall ${state.token}`, kinds: ['case'], record: false }) as SearchPage;
    expect(found.exact.map((h) => h.refId)).toEqual([state.caseId]);
    // die nächste Fallnummer zählt weiter
    const next = await createCase({ title: `Folgefall ${state.token}` });
    expect(Number(next.case_no.split('-')[2])).toBeGreaterThan(Number(state.caseNo.split('-')[2]));
    await deleteCase(next.id);
    await deleteCase(state.caseId);
    await call('repo.delete', { table: 'entities', id: state.entityId, actor: 'system' });
    expect(await loadCase(state.caseId)).toBeNull();
    console.log(`L-RES-RESTART ${JSON.stringify({ caseNo: state.caseNo, coreStartedBefore: state.startedAt, coreStartedAfter: (report.core as { startedAt: number }).startedAt, items: file.counts.items })}`);
  });
});

/* ══════════════════════ Suchzeiten bei 100.000 Objekten ═════════════════ */
describe.skipIf(!env.bridge || PHASE !== 'bench')('Suchzeiten (eigener Datenordner „…bench“)', () => {
  it('misst die Beispielanfragen und die Objekttabelle', async () => {
    const entities = Number(process.env.GOTHAM_IT_ENTITIES ?? 100_000);
    const have = (await call('repo.count', { table: 'entities' })) as number;
    if (have < entities) await call('bench.seed', { entities, relationships: Number(process.env.GOTHAM_IT_RELATIONSHIPS ?? 0) });
    const total = (await call('repo.count', { table: 'entities' })) as number;
    const [sample] = await call('repo.list', { table: 'entities', limit: 1, offset: 5000 });
    const word = String(sample.name).split(/\s+/)[0];
    const times: Record<string, { coreMs: number; wallMs: number; total: number | null }> = {};
    const measure = async (label: string, fn: () => Promise<{ tookMs?: number; total: number | null }>) => {
      const runs: { core: number; wall: number; total: number | null }[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const r = await fn();
        runs.push({ core: r.tookMs ?? NaN, wall: performance.now() - t0, total: r.total });
      }
      runs.sort((a, b) => a.wall - b.wall);
      const mid = runs[2];
      times[label] = { coreMs: Math.round(mid.core * 10) / 10, wallMs: Math.round(mid.wall * 10) / 10, total: mid.total };
    };
    const search = (text: string, extra = {}) => async () => {
      const r = await runSearch({ text, record: false, pageSize: 50, ...extra }, { countAi: false });
      if (r.state !== 'ok' && r.state !== 'empty') throw new Error(`${text}: ${r.state}`);
      return { tookMs: r.tookMs, total: r.total };
    };
    await measure(`Wort „${word}“`, search(word));
    await measure(`Wort „${word}“ mit KI-Zählung (zwei Abfragen)`, async () => { const r = await runSearch({ text: word, record: false }); return { tookMs: (r as SearchPage).tookMs, total: (r as SearchPage).total }; });
    await measure('"Deutsche Bahn" AND Infrastruktur', search('"Deutsche Bahn" AND Infrastruktur'));
    await measure('type:organization country:DE', search('type:organization country:DE'));
    await measure('source:Bundestag after:2025-01-01', search('source:Bundestag after:2025-01-01'));
    await measure('type:event location:Flensburg', search('type:event location:Flensburg'));
    await measure('"Hochwasser" OR "Sturmflut"', search('"Hochwasser" OR "Sturmflut"'));
    await measure(`unscharf „${word.slice(0, -1)}x“`, search(`${word.slice(0, -1)}x`));
    const table = (q: Parameters<typeof queryObjects>[0]) => async () => { const p = await queryObjects(q); return { total: p.total }; };
    await measure('Objekttabelle Seite 1, nach Name', table({ pageSize: 100 }));
    await measure('Objekttabelle Seite 500, nach Name', table({ pageSize: 100, page: 500 }));
    await measure('Objekttabelle Filter Typ+Land, nach Änderung', table({ pageSize: 100, filter: { types: ['organization'], countries: ['DE'] }, sort: [{ column: 'updated_at', desc: true }] }));
    await measure('Objekttabelle Name enthält', table({ pageSize: 100, filter: { nameContains: word } }));
    await measure('Objekttabelle ohne Zählung', table({ pageSize: 100, page: 200, count: false }));
    const dup = performance.now();
    const pairs = await findDuplicates({ entityId: sample.id, limit: 20 });
    times['Dubletten zu einem Objekt'] = { coreMs: NaN, wallMs: Math.round(performance.now() - dup), total: pairs.length };
    console.log(`L-RES-BENCH ${JSON.stringify({ entities: total, times })}`);
    expect(total).toBeGreaterThanOrEqual(entities);
  }, 600_000);
});
