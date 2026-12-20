/**
 * Berichte (Anforderung 28, AK 25): 15 Abschnitte, jede belegpflichtige Aussage mit Quelle oder als unbelegt markiert und unter
 * „Unsicherheiten“ gesammelt, vorgeschlagene Beziehungen nicht in „Dokumentierte Zusammenhänge“, alle sieben Formate gültig,
 * HTML ohne Skript und mit escaptem Dokumenttitel, kein Schlüssel und kein lokaler Pfad in irgendeinem Export.
 * Die Meldung der Testakte stammt aus der Feed-Probe `feed_tagesschau_sh.xml` (über Parser und Nachrichtenlogik eingelesen).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { loadGazetteer, parseFeed } from '@/core/parse';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore } from '@/core/testing';
import { feedById } from '@/modules/news/logic';
import { toArticle } from '@/modules/news/logic/ingest';
import { MemoryCore } from '@/modules/watchlists/logic/memory-core.test-util';
import {
  buildReport, exportReport, findLeaks, loadReport, parseReportModel, render, REPORT_FORMATS, saveReport, SECTION_ORDER,
  type ReportModel, type Statement,
} from './index';

const NOW = Date.UTC(2026, 11, 18, 9, 0);
const DAY = 86_400_000;
const INJECTION = 'Vertrag <script>alert("x")</script> <img src=x onerror=alert(1)> & Co';
const SECRET_URL = 'https://api.example.org/daten?api_key=TOPSECRET123&format=json';
const SECRETS = ['TOPSECRET123', 'sk-ant-api03-Zz9Yy8Xx7Ww6Vv5Uu', 'C:\\Users\\Max\\Documents', '/home/max/geheim', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'FEEDSECRET9'];

let core: MemoryCore;
let article: Row;

beforeAll(async () => {
  await loadGazetteer();
  const feed = feedById('ts-sh')!;
  const items = parseFeed(readFileSync('docs/research/samples/feed_tagesschau_sh.xml', 'utf8'), { baseUrl: feed.url });
  const drafts = await Promise.all(items.map((i) => toArticle(i, feed, Date.UTC(2026, 11, 17, 21, 10))));
  article = drafts.find((d) => d && /Sterbehilfe/.test(d.row.title))!.row;
});

function seed(c: MemoryCore) {
  c.now = () => NOW - DAY;
  c.insert('cases', { id: 'case1', case_no: 'GTH-2026-0042', title: 'Werft Kiel test', question: 'Wer finanziert den Ausbau der Werft?', description: 'Akte zur Werft.', status: 'active', priority: 'high', tags_json: ['Werft', 'Kiel'], period_from: null, period_to: null });
  c.insert('entities',
    { id: 'e1', type: 'company', name: 'Beispiel Werft GmbH', description: 'Schiffbauer mit Sitz in Kiel.', country: 'DE', origin: 'manual', aliases_json: ['BW GmbH'], external_ids_json: { lei: '5299000TEST' } },
    { id: 'e2', type: 'authority', name: 'Hafenbehörde Kiel', description: 'Zuständig für den Hafen, Pfad C:\\Users\\Max\\Documents\\notiz.txt', country: 'DE', origin: 'manual' },
    { id: 'e3', type: 'organization', name: 'Förderbank Nord', description: null, country: 'DE', origin: 'manual' },
    { id: 'e4', type: 'place', name: 'Kiel', lat: 54.3233, lon: 10.1228, country: 'DE', origin: 'manual' },
  );
  for (const id of ['e1', 'e2', 'e3', 'e4']) c.insert('case_items', { case_id: 'case1', kind: 'entity', ref_id: id, label: id });
  c.insert('relationships',
    { id: 'r1', from_id: 'e3', to_id: 'e1', type: 'funds', label: 'finanziert', status: 'confirmed', origin: 'manual', valid_from: Date.UTC(2025, 0, 1) },
    { id: 'r2', from_id: 'e1', to_id: 'e2', type: 'contracts_with', label: 'Vertrag mit', status: 'proposed', origin: 'ai', rationale: 'KI vermutet Vertrag' },
    { id: 'r3', from_id: 'e1', to_id: 'e4', type: 'located_in', label: 'Sitz in', status: 'confirmed', origin: 'manual' },
  );
  c.insert('documents', { id: 'd1', title: INJECTION, file_name: 'vertrag.pdf', mime: 'application/pdf', size: 1000, sha256: 'x', current_version: 2, page_count: 12, meta_json: { created: '2025-03-04T10:00:00Z' } });
  c.insert('case_items', { case_id: 'case1', kind: 'document', ref_id: 'd1', label: 'Vertrag' });
  c.insert('news_articles', { ...article, url: `${article.url}?token=FEEDSECRET9` });
  c.insert('case_items', { case_id: 'case1', kind: 'article', ref_id: article.id, label: article.title });
  c.insert('events', { id: 'dwd-warnings:test1', layer_id: 'dwd-warnings', source_id: 'dwd-warnings', type: 'STURM', title: 'Amtliche WARNUNG vor STURMBÖEN – Kreis Kiel', severity: 2, event_time: Date.UTC(2026, 11, 17, 12), published_at: Date.UTC(2026, 11, 17, 11), fetched_at: Date.UTC(2026, 11, 17, 11, 5), lat: 54.32, lon: 10.13, country: 'DE', region: 'Kiel', url: 'https://www.dwd.de/warnungen', props_json: { $: { sourceName: 'Deutscher Wetterdienst' } } });
  c.insert('case_items', { case_id: 'case1', kind: 'event', ref_id: 'dwd-warnings:test1', label: 'Sturmwarnung' });
  c.insert('claims',
    { id: 'c1', case_id: 'case1', subject_id: 'e1', predicate: 'Auftragsvolumen', value: '120 Mio. Euro', status: 'supported', origin: 'manual' },
    { id: 'c2', case_id: 'case1', subject_id: 'e1', predicate: 'Beschäftigte', value: '850', status: 'supported', origin: 'manual' },
    { id: 'c3', case_id: 'case1', subject_id: 'e3', predicate: 'Fördersumme', value: '40 Mio. Euro', status: 'open', origin: 'manual' },
    { id: 'c4', case_id: 'case1', subject_id: 'e1', predicate: 'Gründungsjahr', value: '1952', status: 'disputed', origin: 'manual' },
    { id: 'c5', case_id: 'case1', subject_id: 'e1', predicate: 'Standort', value: 'Kiel-Gaarden', status: 'supported', origin: 'manual', valid_from: Date.UTC(2020, 0, 1) },
    { id: 'c6', case_id: 'case1', subject_id: 'e1', predicate: 'standort', value: 'Kiel-Friedrichsort', status: 'supported', origin: 'manual' },
    { id: 'c7', case_id: 'case1', subject_id: 'e1', predicate: 'Eigentümer', value: 'Holding X', status: 'open', origin: 'ai' },
  );
  c.insert('evidence',
    { id: 'v1', claim_id: 'c1', document_id: 'd1', version: 2, page: 4, start_char: 120, end_char: 180, quote: 'Auftragsvolumen von 120 Mio. Euro', created_at: NOW - 3 * DAY },
    { id: 'v2', claim_id: 'c1', article_id: article.id, created_at: NOW - 3 * DAY },
    { id: 'v3', relationship_id: 'r1', document_id: 'd1', version: 2, page: 7, quote: 'Die Förderbank Nord finanziert', created_at: NOW - 3 * DAY },
    { id: 'v4', entity_id: 'e1', url: SECRET_URL, created_at: NOW - 2 * DAY },
    { id: 'v5', claim_id: 'c5', document_id: 'd1', version: 2, page: 2, created_at: NOW - 2 * DAY },
    { id: 'v6', claim_id: 'c6', url: 'https://www.example.org/werft', created_at: NOW - 2 * DAY },
    { id: 'v7', claim_id: 'c4', document_id: 'gelöscht', page: 1, created_at: NOW - 2 * DAY },
  );
  c.insert('notes',
    { id: 'n1', case_id: 'case1', kind: 'assessment', title: 'Zusammenfassung', body: 'Die Werft wächst, die Finanzierung ist teilweise belegt.' },
    { id: 'n2', case_id: 'case1', kind: 'assessment', title: 'Einschätzung Risiko', body: 'Abhängigkeit von einem Förderer ist hoch.' },
    { id: 'n3', case_id: 'case1', kind: 'note', title: 'Telefonat', body: 'Laut Gespräch zweiter Standort geplant. Schlüssel sk-ant-api03-Zz9Yy8Xx7Ww6Vv5Uu, Ablage /home/max/geheim/a.txt, Token ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
    { id: 'n4', case_id: 'case1', kind: 'hypothesis', title: null, body: 'Die Holding steuert die Werft.' },
    { id: 'n5', case_id: 'case1', kind: 'question', title: null, body: 'Wer hält die Mehrheit?', status: 'open' },
    { id: 'n6', case_id: 'case1', kind: 'question', title: null, body: 'Erledigte Frage', status: 'answered' },
  );
  c.insert('locations', { id: 'l1', case_id: 'case1', name: 'Werftgelände', lat: 54.33, lon: 10.18, kind: 'marker', note: 'Tor 3' });
  c.insert('ai_proposals', { id: 'p1', kind: 'contradiction', case_id: 'case1', status: 'pending', rationale: 'Gründungsjahr widerspricht Handelsregister', payload_json: {} });
}

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettings.setState({ values: { ...DEFAULTS, 'reports.author': 'Testbearbeiter' }, loaded: true });
  resetCore();
  core = new MemoryCore();
  seed(core);
  rpc.mockImplementation(core.rpc());
});

const allStatements = (m: ReportModel): Statement[] => m.sections.flatMap((s) => s.blocks.flatMap((b) => (b.type === 'statements' ? b.items : [])));
const section = (m: ReportModel, id: (typeof SECTION_ORDER)[number]) => m.sections.find((s) => s.id === id)!;
const statementsOf = (m: ReportModel, id: (typeof SECTION_ORDER)[number]) => section(m, id).blocks.flatMap((b) => (b.type === 'statements' ? b.items : []));

describe('Berichtsmodell', () => {
  it('hat die 15 Abschnitte in der Reihenfolge der Anforderung', async () => {
    const m = await buildReport('case1', { now: NOW });
    expect(m.sections.map((s) => s.id)).toEqual(SECTION_ORDER);
    expect(m.sections.map((s) => s.n)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(m.author).toBe('Testbearbeiter');
  });

  it('jede Aussage hat eine Quelle oder ist als unbelegt markiert und unter „Unsicherheiten“ gesammelt', async () => {
    const m = await buildReport('case1', { now: NOW });
    const all = allStatements(m);
    expect(all.length).toBeGreaterThan(8);
    for (const st of all) {
      if (st.basis === 'sourced') {
        expect(st.refs.length, st.text).toBeGreaterThan(0);
        for (const n of st.refs) expect(m.sources[n - 1].n).toBe(n);
      } else {
        expect(['unsourced', 'assessment', 'user', 'hypothesis', 'question'], st.text).toContain(st.basis);
      }
    }
    const uncertain = statementsOf(m, 'uncertainties');
    const key = (s: Statement) => (s.ref ? `${s.ref.table}:${s.ref.id}` : s.id);
    const collected = new Set(uncertain.map(key));
    for (const st of all.filter((s) => s.basis === 'unsourced' && !s.id.startsWith('u:'))) expect(collected.has(key(st)), st.text).toBe(true);
    // c2 (unbelegt), Notiz n3, Hafenbehörde (Beschreibung ohne Beleg), r3 (bestätigt ohne Beleg)
    const unsourced = all.filter((s) => s.basis === 'unsourced' && s.section !== 'uncertainties').map((s) => s.id);
    expect(unsourced).toEqual(expect.arrayContaining(['claim:c2', 'note:n3', 'entity:e2', 'rel:r3']));
    expect(all.find((s) => s.id === 'rel:r3')!.flags).toContain('confirmed_unsourced');
  });

  it('führt die Fußnote bis zur Belegstelle: Dokument mit Seite bzw. Adresse mit Abrufzeit', async () => {
    const m = await buildReport('case1', { now: NOW });
    const c1 = statementsOf(m, 'findings').find((s) => s.id === 'claim:c1')!;
    expect(c1.basis).toBe('sourced');
    expect(c1.independent).toBe(2); // Dokument und Meldung sind verschiedene Herkünfte
    const [doc, art] = c1.refs.map((n) => m.sources[n - 1]);
    expect(doc).toMatchObject({ kind: 'document', page: 4, version: 2, startChar: 120, endChar: 180, fileName: 'vertrag.pdf' });
    expect(art).toMatchObject({ kind: 'article', publisher: 'ARD-aktuell / tagesschau.de' });
    expect(art.fetchedAt).toBe(article.fetched_at);
    expect(art.url).toContain('token=ENTFERNT');
    // fehlende Fundstelle wird benannt, nicht verschwiegen
    const c4 = statementsOf(m, 'contradictions').find((s) => s.id === 'claim:c4')!;
    expect(c4.flags).toEqual(expect.arrayContaining(['disputed', 'missing_source']));
  });

  it('lässt die vorgeschlagene Beziehung in „Dokumentierte Zusammenhänge“ weg, zeigt sie aber gestrichelt im Graphen', async () => {
    const m = await buildReport('case1', { now: NOW });
    const rel = statementsOf(m, 'relations');
    expect(rel.map((s) => s.id)).toEqual(['rel:r1', 'rel:r3']);
    expect(rel.some((s) => s.flags.includes('proposed'))).toBe(false);
    expect(m.stats.proposedOmitted).toBe(1);
    expect(m.graph.edges.find((e) => e.id === 'r2')!.status).toBe('proposed');
    const html = (await render(m, 'html')).files[0].text;
    expect(html).toContain('stroke-dasharray'); // Vorschläge gestrichelt im SVG
    const withProposed = await buildReport('case1', { now: NOW, includeProposed: true });
    const proposed = statementsOf(withProposed, 'relations').find((s) => s.id === 'rel:r2')!;
    expect(proposed.flags).toEqual(expect.arrayContaining(['proposed', 'ai']));
  });

  it('nimmt ungeprüfte KI-Inhalte nicht als Tatsache auf und erzeugt keinen Text', async () => {
    const m = await buildReport('case1', { now: NOW });
    const findings = statementsOf(m, 'findings').map((s) => s.id);
    expect(findings).not.toContain('claim:c7');
    expect(allStatements(m).some((s) => s.id === 'claim:c7')).toBe(false);
    expect(m.stats.aiOmitted).toBeGreaterThanOrEqual(2); // KI-Aussage c7 und KI-Widerspruch p1
    const summary = section(m, 'summary');
    expect(summary.blocks).toEqual([expect.objectContaining({ type: 'text', text: 'Die Werft wächst, die Finanzierung ist teilweise belegt.' })]);
  });

  it('sammelt Widersprüche mit ihrer jeweiligen Herkunft', async () => {
    const m = await buildReport('case1', { now: NOW });
    const ids = statementsOf(m, 'contradictions').map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['claim:c4', 'conflict:c5', 'conflict:c6']));
    const c5 = statementsOf(m, 'contradictions').find((s) => s.id === 'conflict:c5')!;
    const c6 = statementsOf(m, 'contradictions').find((s) => s.id === 'conflict:c6')!;
    expect(m.sources[c5.refs[0] - 1].kind).toBe('document');
    expect(m.sources[c6.refs[0] - 1].kind).toBe('url');
  });

  it('enthält Chronologie, Orte, Organisationen und offene Fragen aus der Akte', async () => {
    const m = await buildReport('case1', { now: NOW });
    expect(m.tables.chronology.map((c) => c.kind)).toEqual(expect.arrayContaining(['event', 'article', 'document', 'claim', 'relationship']));
    expect(m.tables.chronology.every((c, i, a) => i === 0 || (a[i - 1].at ?? Infinity) <= (c.at ?? Infinity))).toBe(true);
    expect(m.tables.places.map((p) => p.kind).sort()).toEqual(['entity', 'event', 'location']);
    expect(m.tables.organizations.map((o) => o.name)).toEqual(['Beispiel Werft GmbH', 'Förderbank Nord', 'Hafenbehörde Kiel']);
    expect(statementsOf(m, 'questions').map((s) => s.text)).toEqual(['Wer hält die Mehrheit?']);
    expect(m.period.basis).toBe('derived');
  });

  it('lässt leere Abschnitte mit ehrlichem Hinweis stehen', async () => {
    core.insert('cases', { id: 'leer', case_no: 'GTH-2026-0043', title: 'Leere Akte' });
    const m = await buildReport('leer', { now: NOW });
    expect(m.sections).toHaveLength(15);
    for (const s of m.sections.filter((x) => x.id !== 'title')) expect(s.empty, s.id).not.toBeNull();
    expect(section(m, 'summary').blocks).toEqual([]);
    const html = (await render(m, 'html')).files[0].text;
    expect(html).toContain('Keine Zusammenfassung verfasst');
  });

  it('meldet einen unbekannten Fall', async () => {
    await expect(buildReport('gibt-es-nicht')).rejects.toThrow(/nicht gefunden/);
  });
});

describe('Ausgabeformate', () => {
  it('erzeugt alle sieben Formate gültig', async () => {
    const m = await buildReport('case1', { now: NOW });
    const out = Object.fromEntries(await Promise.all(REPORT_FORMATS.map(async (f) => [f, await render(m, f)] as const)));
    expect(Object.keys(out)).toEqual(['pdf', 'html', 'markdown', 'json', 'csv', 'geojson', 'graphml']);

    // HTML: wohlgeformt (als XHTML lesbar), ohne Skript, ohne Ereignisattribute, druckfähig
    const html = out.html.files[0].text;
    const xml = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    expect(xml.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(html).not.toMatch(/<script/i);
    const elements = [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('*')];
    expect(elements.flatMap((el) => [...el.attributes].map((a) => a.name)).filter((n) => /^on/i.test(n))).toEqual([]);
    expect(elements.filter((el) => /^(script|iframe|object|embed|link|img)$/i.test(el.tagName))).toEqual([]);
    expect(html).toMatch(/@page \{ size: A4/);
    expect(html).toContain('counter(pages)');
    expect(html).not.toMatch(/(?:src|href)="(?!#|https?:\/\/|data:)/); // keine relativen oder lokalen Verweise
    expect(html).not.toMatch(/<link\b|@import|url\((?!#)/); // keine externen Stylesheets, Schriften oder Bilder
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('section.sec')).toHaveLength(14);
    expect(doc.querySelectorAll('ol.sources li')).toHaveLength(m.sources.length);
    for (const a of doc.querySelectorAll('sup.fn a')) expect(doc.getElementById(a.getAttribute('href')!.slice(1))).not.toBeNull();
    // PDF druckt dasselbe HTML
    expect(out.pdf.files[0]).toMatchObject({ name: expect.stringMatching(/\.pdf$/), printToPdf: true });
    expect(out.pdf.files[0].text).toBe(html);

    // Markdown mit Fußnoten und Definitionen
    const md = out.markdown.files[0].text;
    expect(md).toMatch(/\[\^1\]/);
    for (const s of m.sources) expect(md).toContain(`[^${s.n}]: `);
    expect(md).toContain('**[unbelegt]**');

    // JSON vollständig und wieder einlesbar
    const again = parseReportModel(out.json.files[0].text);
    expect(again).toEqual(m);
    expect(() => parseReportModel('{"format":"anders"}')).toThrow(/Format/);

    // CSV: drei Tabellen mit Kopfzeile
    expect(out.csv.files.map((f) => f.name)).toEqual([
      expect.stringMatching(/-chronologie\.csv$/), expect.stringMatching(/-quellen\.csv$/), expect.stringMatching(/-organisationen\.csv$/),
    ]);
    expect(out.csv.files[1].text.split('\r\n')).toHaveLength(m.sources.length + 1);
    expect(out.csv.files[0].text.startsWith('datum;art_des_datums;art;eintrag')).toBe(true);

    // GeoJSON gültig
    const geo = JSON.parse(out.geojson.files[0].text);
    expect(geo.type).toBe('FeatureCollection');
    expect(geo.features).toHaveLength(m.tables.places.length);
    for (const f of geo.features) {
      expect(f.type).toBe('Feature');
      expect(f.geometry.type).toBe('Point');
      const [lon, lat] = f.geometry.coordinates;
      expect(Math.abs(lon)).toBeLessThanOrEqual(180);
      expect(Math.abs(lat)).toBeLessThanOrEqual(90);
    }

    // GraphML wohlgeformt, Vorschlag gekennzeichnet
    const gml = new DOMParser().parseFromString(out.graphml.files[0].text, 'application/xml');
    expect(gml.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(gml.documentElement.nodeName).toBe('graphml');
    expect(gml.getElementsByTagName('node')).toHaveLength(4);
    expect(gml.getElementsByTagName('edge')).toHaveLength(3);
    expect(out.graphml.files[0].text).toMatch(/<data key="e_status">proposed<\/data>/);
  });

  it('escapt HTML aus einem Dokumenttitel in allen Textformaten', async () => {
    const m = await buildReport('case1', { now: NOW });
    const html = (await render(m, 'html')).files[0].text;
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('Vertrag &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('script, img')).toHaveLength(0);
    const md = (await render(m, 'markdown')).files[0].text;
    expect(md).not.toMatch(/<script|<img/);
    const gml = (await render(m, 'graphml')).files[0].text;
    expect(gml).not.toMatch(/<script/);
  });

  it('enthält in keinem Export Schlüssel oder lokale Pfade', async () => {
    const m = await buildReport('case1', { now: NOW });
    expect(m.stats.redactions).toBeGreaterThanOrEqual(5);
    for (const format of REPORT_FORMATS) {
      for (const f of (await render(m, format)).files) {
        for (const secret of SECRETS) expect(f.text.includes(secret), `${format}: ${secret}`).toBe(false);
        expect(findLeaks(f.text), `${format} ${f.name}`).toEqual([]);
      }
    }
    // auch nicht im gespeicherten Bericht
    const saved = await saveReport(m);
    const row = core.table('reports').get(saved.id!)!;
    for (const secret of SECRETS) expect(JSON.stringify(row).includes(secret)).toBe(false);
  });

  it('speichert den Bericht mit Bezug zum Fall und liest ihn wieder', async () => {
    const m = await buildReport('case1', { now: NOW });
    const saved = await saveReport(m);
    expect(saved.id).toBeTruthy();
    expect(core.table('reports').get(saved.id!)).toMatchObject({ case_id: 'case1', title: 'Werft Kiel test' });
    expect(core.rows('case_items').some((i) => i.kind === 'report' && i.ref_id === saved.id)).toBe(true);
    expect(await loadReport(saved.id!)).toEqual(saved);
    await saveReport(saved); // zweite Fassung: kein zweiter Akteneintrag
    expect(core.rows('case_items').filter((i) => i.kind === 'report')).toHaveLength(1);
  });

  it('speichert Exporte über den Kern; PDF nur in der Desktop-App', async () => {
    const m = await buildReport('case1', { now: NOW });
    rpc.mockImplementation(core.rpc({ 'export.save': ({ fileName }) => ({ path: `/exports/${fileName}` }) }));
    expect(await exportReport(m, 'csv')).toHaveLength(3);
    const saves = core.calls.filter((c) => c.cmd === 'export.save');
    expect(saves.map((c) => c.args.fileName)).toEqual([expect.stringMatching(/chronologie\.csv$/), expect.stringMatching(/quellen\.csv$/), expect.stringMatching(/organisationen\.csv$/)]);
    expect(saves[0].args.text.startsWith('\uFEFF')).toBe(true); // BOM für Excel
    // Ohne Tauri liefert savePdf null und meldet „nur in der Desktop-App“
    expect(await exportReport(m, 'pdf')).toEqual([null]);
  });
});
