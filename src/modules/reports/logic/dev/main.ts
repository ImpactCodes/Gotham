/**
 * Integrationstest der Berichte gegen den echten Kern (Dev-Brücke 1421), nur Entwicklung, Paket L-ANA:
 * http://127.0.0.1:1420/src/modules/reports/logic/dev/index.html
 *
 * Legt eine Testakte an (Titel beginnt mit „L-ANA test“): vier Objekte, eine bestätigte und eine vorgeschlagene Beziehung,
 * ein importiertes Textdokument mit Beleg auf Seite 2, Aussagen, Notizen, einen Ort und Verweise auf eine bereits gespeicherte
 * Meldung und ein gespeichertes Ereignis. Baut den Bericht, erzeugt alle sieben Formate, speichert ihn in `reports`, liest ihn
 * wieder und räumt danach alles Eigene wieder ab (auch die Einträge in `audit_logs`). Schreibt mit `actor: 'system'`, damit
 * Rückgängig anderer Tests nichts davon wiederherstellt. Ergebnis in `window.__lana`.
 *
 * `?keep=1` lässt die Testakte stehen (zum Ansehen), `?cleanup=1` räumt nur auf.
 *
 * Danach, nur lesend bzw. mit eigener Test-Watchlist: Hotspots über die gespeicherten echten Meldungen (`computeHotspots`,
 * Ebene `intel-hotspots`) und eine Watchlist „L-ANA test …“ mit zwei Läufen und Erklärung; die Watchlist samt Alarmen
 * und Protokollzeilen wird danach gelöscht. Ergebnis in `window.__lana.hotspots` und `window.__lana.watchlists`.
 */
import type { Row, TableName } from '@/core/contracts';
import { register } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { useSettings } from '@/core/settings';
import type { SourceDef } from '@/core/types';
import hotspotLayers from '@/layers/hotspots.layers';
import { computeHotspots } from '@/modules/hotspots/logic';
import { deleteWatchlist, explain, listWatchlists, runWatchlist, saveWatchlist, setBriefingHandler } from '@/modules/watchlists/logic';
import { buildReport, deleteReport, findLeaks, listReports, loadReport, render, REPORT_FORMATS, saveReport } from '../index';

const params = new URLSearchParams(location.search);
const log = (s: string) => { document.getElementById('log')!.textContent += `${s}\n`; };
const MARK = 'L-ANA test';
const actor = 'system' as const;
const w = window as unknown as { __lana: Record<string, unknown> };
w.__lana = { done: false };

// Quellennamen und Lizenzen für das Quellenverzeichnis (wie in der App, ohne Oberflächenmodule)
for (const [path, mod] of Object.entries(import.meta.glob('/src/sources/*.source.ts', { eager: true }) as Record<string, { default?: SourceDef[] }>)) {
  if (Array.isArray(mod.default)) register('sources', mod.default, path);
}

const save = (table: TableName, row: Row) => rpc('repo.upsert', { table, row, actor });
const list = (table: TableName, where: [string, any, any?][], limit = 10_000) => rpc('repo.list', { table, where: where as never, limit });
const del = (table: TableName, id: string) => rpc('repo.delete', { table, id, actor });

/** Entfernt alle Testakten mit Kennzeichen und alles, was daran hängt. Liefert die Zahl entfernter Zeilen. */
async function cleanup(): Promise<number> {
  let removed = 0;
  const touched: string[] = [];
  const kill = async (table: TableName, rows: Row[]) => {
    for (const r of rows) { removed += (await del(table, r.id)).deleted; touched.push(String(r.id)); }
  };
  const cases = (await list('cases', [['title', 'like', `${MARK}%`]])).filter((c) => String(c.title).startsWith(MARK));
  for (const k of cases) {
    for (const r of await listReports(k.id)) { await deleteReport(r.id); touched.push(r.id); removed++; }
    const items = await list('case_items', [['case_id', '=', k.id]]);
    const entityIds = items.filter((i) => i.kind === 'entity').map((i) => i.ref_id);
    const docIds = items.filter((i) => i.kind === 'document').map((i) => i.ref_id);
    const claims = await list('claims', [['case_id', '=', k.id]]);
    if (claims.length) await kill('evidence', await list('evidence', [['claim_id', 'in', claims.map((c) => c.id)]]));
    await kill('claims', claims);
    if (entityIds.length) {
      const rels = [...await list('relationships', [['from_id', 'in', entityIds]]), ...await list('relationships', [['to_id', 'in', entityIds]])];
      const relIds = [...new Set(rels.map((r) => r.id))];
      if (relIds.length) await kill('evidence', await list('evidence', [['relationship_id', 'in', relIds]]));
      await kill('evidence', await list('evidence', [['entity_id', 'in', entityIds]]));
      await kill('relationships', relIds.map((id) => ({ id })));
      await kill('entities', entityIds.map((id) => ({ id })));
    }
    await kill('notes', await list('notes', [['case_id', '=', k.id]]));
    await kill('locations', await list('locations', [['case_id', '=', k.id]]));
    await kill('documents', docIds.map((id) => ({ id })));
    await kill('case_items', items);
    await kill('cases', [k]);
  }
  // Protokoll der eigenen Zeilen, damit „Rückgängig“ nichts wiederherstellt: über die Kennungen und, für mitgelöschte Zeilen
  // (Dokumentseiten, Akteneintrag des Berichts), über das Kennzeichen im Protokolltext
  for (let i = 0; i < touched.length; i += 400) {
    const part = touched.slice(i, i + 400);
    removed += (await rpc('repo.delete_where', { table: 'audit_logs', where: [['row_id', 'in', part]] })).deleted;
  }
  removed += (await rpc('repo.delete_where', { table: 'audit_logs', where: [['label', 'like', `%${MARK}%`]] })).deleted;
  return removed;
}

async function seed(): Promise<{ caseId: string; documentId: string; documentSha: string | null }> {
  const kase = await rpc('cases.create', {
    title: `${MARK}: Werft Kiel (Testdaten)`, question: 'Wer finanziert den Ausbau der Testwerft?', description: 'Testakte des Pakets L-ANA, wird nach dem Lauf gelöscht.',
    priority: 'high', tags: ['Test', 'L-ANA'],
  });
  const caseId = kase.id;
  const entity = async (name: string, type: string, extra: Row = {}) => {
    const e = await save('entities', { name: `${name} (${MARK})`, type, origin: 'manual', country: 'DE', ...extra });
    await save('case_items', { case_id: caseId, kind: 'entity', ref_id: e.id, label: e.name });
    return e.id as string;
  };
  const werft = await entity('Testwerft GmbH', 'company', { description: 'Schiffbau, Sitz in Kiel (Testangabe).' });
  const bank = await entity('Förderbank Test', 'organization');
  const amt = await entity('Hafenamt Test', 'authority', { description: 'Hafenbehörde (Testangabe ohne Beleg).' });
  const kiel = await entity('Kiel', 'place', { lat: 54.3233, lon: 10.1228 });
  const pages = [
    'Seite 1. Testvertrag zwischen der Testwerft GmbH und der Förderbank Test. Nur Testdaten des Pakets L-ANA.',
    'Seite 2. Die Förderbank Test finanziert den Ausbau der Testwerft mit 40 Mio. Euro. Laufzeit bis 2030.',
  ];
  const text = pages.join('\n\f');
  const dataBase64 = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const doc = await rpc('docs.import', { fileName: 'L-ANA-test-vertrag.txt', mime: 'text/plain', dataBase64, title: `${MARK}: Vertrag <script>alert(1)</script>`, pages, caseId });
  const docRow = await rpc('repo.get', { table: 'documents', id: doc.documentId });
  await save('case_items', { case_id: caseId, kind: 'document', ref_id: doc.documentId, label: 'Testvertrag' }).catch(() => null);
  const rel = await save('relationships', { from_id: bank, to_id: werft, type: 'funds', label: 'finanziert', status: 'confirmed', origin: 'manual', valid_from: Date.UTC(2025, 0, 1) });
  await save('relationships', { from_id: werft, to_id: amt, type: 'contracts_with', label: 'Vertrag mit', status: 'proposed', origin: 'ai', rationale: 'Testvorschlag' });
  await save('relationships', { from_id: werft, to_id: kiel, type: 'located_in', label: 'Sitz in', status: 'confirmed', origin: 'manual' });
  await save('evidence', { relationship_id: rel.id, document_id: doc.documentId, version: doc.version, page: 2, quote: 'Die Förderbank Test finanziert den Ausbau der Testwerft' });
  const c1 = await save('claims', { case_id: caseId, subject_id: werft, predicate: 'Finanzierung', value: '40 Mio. Euro', status: 'supported', origin: 'manual' });
  await save('evidence', { claim_id: c1.id, document_id: doc.documentId, version: doc.version, page: 2, quote: 'mit 40 Mio. Euro' });
  await save('claims', { case_id: caseId, subject_id: werft, predicate: 'Beschäftigte', value: '850', status: 'supported', origin: 'manual' });
  await save('claims', { case_id: caseId, subject_id: bank, predicate: 'Laufzeit', value: 'bis 2030', status: 'open', origin: 'manual' });
  // Eine bereits gespeicherte echte Meldung als zweiter, unabhängiger Beleg (die Meldung selbst bleibt unverändert)
  const [article] = await list('news_articles', [['feed_id', 'in', ['ts-sh', 'ndr-sh', 'ts-inland']]], 1);
  if (article) {
    await save('case_items', { case_id: caseId, kind: 'article', ref_id: article.id, label: article.title });
    await save('evidence', { claim_id: c1.id, article_id: article.id });
  }
  const [event] = await rpc('events.query', { limit: 1 });
  if (event) await save('case_items', { case_id: caseId, kind: 'event', ref_id: event.id, label: event.title });
  await save('notes', { case_id: caseId, kind: 'assessment', title: 'Zusammenfassung', body: 'Testzusammenfassung: Die Finanzierung ist durch den Vertrag belegt, die Beschäftigtenzahl nicht.' });
  await save('notes', { case_id: caseId, kind: 'note', title: 'Telefonnotiz', body: 'Ablage unter C:\\Users\\Test\\Documents\\akte.docx, Schlüssel sk-ant-api03-TESTTESTTESTTEST (darf nie im Export stehen).' });
  await save('notes', { case_id: caseId, kind: 'question', body: 'Wer hält die Mehrheit an der Testwerft?' });
  await save('locations', { case_id: caseId, name: 'Testwerft Tor 3', lat: 54.33, lon: 10.18, kind: 'marker' });
  return { caseId, documentId: doc.documentId, documentSha: docRow?.sha256 ?? null };
}

/** Schlüsselreihenfolge unabhängig (der Kern speichert JSON mit sortierten Schlüsseln) */
const canonical = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

async function main() {
  try {
    await useSettings.getState().load(); // nur lesen; die Seite schreibt keine Einstellungen
    const before = await cleanup();
    if (before) log(`Vorher aufgeräumt: ${before} Zeilen aus einem früheren Lauf`);
    if (params.get('cleanup') === '1') { w.__lana = { done: true, cleanedOnly: true }; return; }
    const t0 = performance.now();
    const seeded = await seed();
    log(`Testakte angelegt: ${seeded.caseId}`);
    const t1 = performance.now();
    const model = await buildReport(seeded.caseId);
    const t2 = performance.now();
    log(`Bericht gebaut in ${Math.round(t2 - t1)} ms: ${model.stats.statements} Aussagen, ${model.stats.sources} Quellen, ${model.stats.unsourced} unbelegt, ${model.stats.redactions} Ersetzungen`);
    const outputs: Record<string, { name: string; length: number; leaks: string[] }[]> = {};
    for (const f of REPORT_FORMATS) outputs[f] = (await render(model, f)).files.map((x) => ({ name: x.name, length: x.text.length, leaks: findLeaks(x.text) }));
    const html = (await render(model, 'html')).files[0].text;
    const markdown = (await render(model, 'markdown')).files[0].text;
    const graphml = (await render(model, 'graphml')).files[0].text;
    const geojson = (await render(model, 'geojson')).files[0].text;
    const saved = await saveReport(model);
    const reread = await loadReport(saved.id!);
    const storedRow = await rpc('repo.get', { table: 'reports', id: saved.id! });
    const search = await rpc('search.query', { text: '"Testwerft GmbH"', kinds: ['report'], limit: 5 });
    log(`Gespeichert als ${saved.id}; wieder gelesen: ${reread ? 'ja' : 'nein'}; Suche findet Bericht: ${search.hits.some((h) => h.refId === saved.id)}`);
    w.__lana = {
      caseId: seeded.caseId, reportId: saved.id, documentSha: seeded.documentSha, html, markdown, graphml, geojson, outputs,
      stats: model.stats, sections: model.sections.map((s) => ({ n: s.n, id: s.id, empty: !!s.empty })),
      sources: model.sources.map((s) => ({ n: s.n, kind: s.kind, page: s.page, url: s.url, fetchedAt: s.fetchedAt })),
      rereadEqual: canonical(reread) === canonical(saved), storedCaseId: storedRow?.case_id ?? null,
      searchFindsReport: search.hits.some((h) => h.refId === saved.id), timings: { seedMs: Math.round(t1 - t0), buildMs: Math.round(t2 - t1) },
      done: false,
    };
    if (params.get('keep') !== '1') {
      const removed = await cleanup();
      const left = await Promise.all([
        rpc('repo.get', { table: 'cases', id: seeded.caseId }), rpc('repo.get', { table: 'reports', id: saved.id! }),
        rpc('repo.get', { table: 'documents', id: seeded.documentId }),
        rpc('repo.count', { table: 'audit_logs', where: [['label', 'like', `%${MARK}%`]] }),
      ]);
      log(`Aufgeräumt: ${removed} Zeilen; übrig: Akte ${left[0] ? 'ja' : 'nein'}, Bericht ${left[1] ? 'ja' : 'nein'}, Dokument ${left[2] ? 'ja' : 'nein'}, Protokoll ${left[3]}`);
      w.__lana.cleanup = { removed, caseLeft: !!left[0], reportLeft: !!left[1], documentLeft: !!left[2], auditLeft: left[3] };
    }
    w.__lana.hotspots = await hotspotsCheck();
    w.__lana.watchlists = await watchlistCheck();
    w.__lana.done = true;
  } catch (e) {
    log(`FEHLER: ${e instanceof Error ? `${e.message}\n${e.stack}` : JSON.stringify(e)}`);
    w.__lana = { ...w.__lana, error: e instanceof Error ? e.message : String(e), done: true };
    await cleanup().catch(() => undefined);
  }
}

/** Hotspots über die echten gespeicherten Meldungen (nur lesend) */
async function hotspotsCheck(): Promise<Record<string, unknown>> {
  try {
    const now = Date.now();
    const t0 = performance.now();
    const r = await computeHotspots({ from: now - 3 * 86_400_000, to: now });
    const ms = Math.round(performance.now() - t0);
    const layer = hotspotLayers.find((l) => l.id === 'intel-hotspots')!;
    const items = await layer.load!({ bbox: [-180, -85, 180, 85], zoom: 3, from: now - 3 * 86_400_000, to: now, live: true, signal: new AbortController().signal });
    log(`Hotspots: ${r.hotspots.length} Regionen aus ${r.totals.articles} Meldungen in ${ms} ms; Baseline ${r.baseline.status}`);
    return {
      ms, totals: r.totals, baseline: r.baseline, hotspots: r.hotspots.slice(0, 8).map((h) => ({ id: h.id, label: h.label, attention: h.attention.score, level: h.attention.level, unusual: h.attention.unusual, hazard: h.hazard.level, counts: h.counts })),
      layerItems: items.length, layerGeometry: [...new Set(items.map((i) => i.geometry?.type ?? 'keine'))], explanation: r.hotspots[0]?.explanation ?? [],
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Test-Watchlist gegen die echten gespeicherten Meldungen; wird danach mit Alarmen und Protokoll gelöscht */
async function watchlistCheck(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  let id: string | null = null;
  setBriefingHandler(null);
  try {
    for (const old of (await listWatchlists()).filter((x) => x.name.startsWith(MARK))) await deleteWatchlist(old.id);
    const wl = await saveWatchlist({ name: `${MARK}: Weltlage`, include: ['US', 'Israel*', 'Syria*', 'Trump*', 'Bundestag', 'Bundeswehr'], exclude: ['Sport*'], windowHours: 720, notify: false });
    id = wl.id;
    const first = await runWatchlist(wl.id, { notify: false });
    const second = await runWatchlist(wl.id, { notify: false });
    out.first = { matched: first.matched, new: first.diff.new.length, duplicates: first.diff.duplicates.length, alerts: first.alerts.length, scanned: first.scanned };
    out.second = { matched: second.matched, new: second.diff.new.length, changed: second.diff.changed.length, alerts: second.alerts.length };
    out.explain = first.alerts[0] ? explain(first.alerts[0]).lines : [];
    log(`Watchlist: ${first.matched} Treffer, ${first.alerts.length} Alarme im ersten Lauf, ${second.alerts.length} im zweiten`);
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (id) {
      const alerts = (await list('alerts', [['watchlist_id', '=', id]])).map((a) => String(a.id));
      await deleteWatchlist(id);
      const touched = [id, ...alerts];
      const audit = (await rpc('repo.delete_where', { table: 'audit_logs', where: [['row_id', 'in', touched]] })).deleted
        + (await rpc('repo.delete_where', { table: 'audit_logs', where: [['label', 'like', `%${MARK}%`]] })).deleted;
      out.cleanup = { watchlistLeft: !!(await rpc('repo.get', { table: 'watchlists', id })), alertsLeft: (await list('alerts', [['watchlist_id', '=', id]])).length, auditRemoved: audit };
    }
  }
  return out;
}

void main();
