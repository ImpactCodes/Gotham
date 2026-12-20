/**
 * Watchlists (Anforderung 24): Treffer und Nicht-Treffer (Stichwort, Ausschlussbegriff, Region, Quelle, Zeitraum), gleiche
 * Agenturmeldung löst einmal aus, Änderungserkennung zwischen Läufen, `explain` nennt die auslösende Information, gedrosselte
 * Benachrichtigungen, Vorlagen. Meldungen stammen aus den Feed-Proben in `docs/research/samples/` (Parser, `toArticle` und
 * Gruppierung der Nachrichtenlogik); nur die Übernahmen für die Agenturfälle sind als solche benannte Testeingaben.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/core/actions', async (original) => ({ ...(await original<typeof import('@/core/actions')>()), notify, askAi: vi.fn() }));

import type { Row } from '@/core/contracts';
import { loadGazetteer, parseFeed } from '@/core/parse';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore } from '@/core/testing';
import { feedById } from '@/modules/news/logic';
import { ClusterIndex } from '@/modules/news/logic/cluster';
import { toArticle, toClusterInput } from '@/modules/news/logic/ingest';
import type { ArticleRow } from '@/modules/news/logic/types';
import { MemoryCore } from './memory-core.test-util';
import {
  createFromTemplate, explain, listAlerts, NotificationThrottle, runWatchlist, saveWatchlist, validateWatchlist, WATCHLIST_TEMPLATES,
  type AlertRow, type ThrottleConfig, type WatchlistInput,
} from './index';
import { setWatchlistNotifier } from './notifier';
import services from './service';

const FETCHED = Date.UTC(2026, 11, 17, 21, 10);
const NOW = Date.UTC(2026, 11, 17, 22, 0);
const H = 3_600_000;

const SAMPLES: [string, string][] = [
  ['tagesschau_sh', 'ts-sh'], ['ndr_sh_rdf', 'ndr-sh'], ['presseportal_polizei_sh', 'pp-pol-land11'], ['tagesschau_inland', 'ts-inland'],
  ['dlf', 'dlf-nach'], ['zdfheute', 'zdf-top'], ['dw_en_top', 'dw-en-top'], ['guardian_world', 'guardian-world'], ['un_news', 'un-world'],
];
let sampleRows: ArticleRow[] = [];
let index: ClusterIndex;
let core: MemoryCore;
let n = 0;

beforeAll(async () => {
  await loadGazetteer();
  const seen = new Set<string>();
  for (const [file, id] of SAMPLES) {
    const feed = feedById(id)!;
    const items = parseFeed(readFileSync(`docs/research/samples/feed_${file}.xml`, 'utf8'), { baseUrl: feed.url });
    for (const d of await Promise.all(items.map((i) => toArticle(i, feed, FETCHED)))) {
      if (d && !seen.has(d.row.id)) { seen.add(d.row.id); sampleRows.push(d.row); } // gleiche Adresse = dieselbe Meldung (NDR im tagesschau-Feed)
    }
  }
});

/** Speichert Meldungen wie die Nachrichtenlogik: Gruppe über den laufenden Index */
function store(rows: ArticleRow[]) {
  for (const r of rows) {
    const cluster = r.cluster_id ?? index.assign(toClusterInput(r), r.fetched_at);
    core.insert('news_articles', { ...r, cluster_id: cluster });
  }
}
/** Übernahme einer Meldung durch einen anderen Verlag (Testeingabe) */
function copy(of: ArticleRow, feedId: string, p: Partial<ArticleRow> = {}): ArticleRow {
  const feed = feedById(feedId)!;
  return { ...of, id: `copy-${++n}`, feed_id: feedId, publisher: feed.publisher, url: `https://example.org/kopie/${n}`, cluster_id: null, fetched_at: of.fetched_at + 60_000, ...p };
}
const byTitle = (re: RegExp) => sampleRows.find((r) => re.test(r.title))!;

async function watchlist(p: Partial<WatchlistInput> & { include: string[] }) {
  return saveWatchlist({ name: 'Test', windowHours: 48, ...p } as WatchlistInput);
}

beforeEach(() => {
  n = 0;
  rpc.mockReset();
  notify.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  resetCore();
  index = new ClusterIndex();
  core = new MemoryCore();
  core.now = () => NOW;
  rpc.mockImplementation(core.rpc());
  setWatchlistNotifier(new NotificationThrottle(() => ({ enabled: true, minPriority: 'low', maxPerHour: 6, digestAfter: 3, quiet: { enabled: false, from: '22:00', to: '07:00' } }), (note) => notify(note.title, note.body), () => NOW));
  store(sampleRows);
});

describe('Treffer und Nicht-Treffer', () => {
  it('trifft per Stichwort mit Wortanfang und Region aus dem Regionalfeed', async () => {
    const wl = await watchlist({ include: ['Baumaschine*'], regions: ['DE-SH'] });
    const run = await runWatchlist(wl.id, { now: NOW });
    expect(run.diff.new.map((s) => s.title)).toEqual(['POL-IZ: 261217.3 Wesselburen: Tonnenschwere Baumaschine unzureichend gesichert']);
    expect(run.scanned.articles).toBe(sampleRows.length);
  });

  it('wertet keine Meldung mit Ausschlussbegriff', async () => {
    const all = await runWatchlist((await watchlist({ include: ['Veto'] })).id, { now: NOW });
    expect(all.matched).toBeGreaterThanOrEqual(2); // DLF, ZDF, DW berichten
    const none = await runWatchlist((await watchlist({ include: ['Veto'], exclude: ['Epstein*'] })).id, { now: NOW });
    expect(none.matched).toBe(0);
    expect(none.alerts).toEqual([]);
  });

  it('beschränkt auf die Region: Land laut Titel, nicht das Berichtsgebiet', async () => {
    const us = await runWatchlist((await watchlist({ include: ['Veto'], regions: ['US'] })).id, { now: NOW });
    expect(us.matched).toBeGreaterThanOrEqual(1);
    const sh = await runWatchlist((await watchlist({ include: ['Veto'], regions: ['DE-SH'] })).id, { now: NOW });
    expect(sh.matched).toBe(0);
    // Polizeimeldung aus Dithmarschen gehört zu Schleswig-Holstein, nicht zu Niedersachsen
    const ni = await runWatchlist((await watchlist({ include: ['vermisst'], regions: ['DE-NI'] })).id, { now: NOW });
    expect(ni.matched).toBe(0);
    const sh2 = await runWatchlist((await watchlist({ include: ['vermisst'], regions: ['DE-SH'] })).id, { now: NOW });
    expect(sh2.matched).toBe(1);
  });

  it('beschränkt auf Quellen', async () => {
    const zdf = await runWatchlist((await watchlist({ include: ['Veto'], sources: ['publisher:ZDF'] })).id, { now: NOW });
    expect(zdf.diff.new.map((s) => s.title)).toEqual(['US-Kongress kippt Trumps Veto gegen Epstein-Gesetz']);
    const events = await runWatchlist((await watchlist({ include: ['Veto'], sources: ['layer:dwd-warnings'] })).id, { now: NOW });
    expect(events.matched).toBe(0);
    expect(validateWatchlist({ name: 'x', include: ['a'], sources: ['quatsch'] })).toEqual(['Unbekannter Quellenfilter „quatsch“']);
  });

  it('beschränkt auf den Zeitraum', async () => {
    const wl = await watchlist({ include: ['Veto'], windowHours: 3 });
    expect((await runWatchlist(wl.id, { now: NOW + 48 * H })).matched).toBe(0);
    expect((await runWatchlist(wl.id, { now: NOW })).matched).toBeGreaterThanOrEqual(1);
  });
});

describe('Deduplizierung', () => {
  it('löst bei gleicher Agenturmeldung in mehreren Redaktionen nur einmal aus', async () => {
    const lead = byTitle(/Sterbehilfe-Vereine/);
    // gleiche Meldung bei shz und KN mit wortgleichem Titel (Übernahme), dritte Kopie in eigener Gruppe
    store([copy(lead, 'shz'), copy(lead, 'kn')]);
    store([copy(lead, 'ndr-sh', { cluster_id: 'eigene-gruppe', id: 'copy-anders', url: 'https://example.org/anders' })]);
    const wl = await watchlist({ include: ['Sterbehilfe*'], regions: ['DE-SH'] });
    const run = await runWatchlist(wl.id, { now: NOW });
    expect(run.alerts).toHaveLength(1);
    expect(run.diff.duplicates.map((d) => d.key)).toEqual(['news:eigene-gruppe']);
    const facts = explain(run.alerts[0]).facts!;
    expect(facts.story.independent).toBe(1);
    expect(facts.story.copies.map((c) => c.publisher)).toEqual(expect.arrayContaining(['Schleswig-Holsteinischer Zeitungsverlag', 'Madsack/KN', 'NDR']));
    // erneuter Lauf: nichts Neues
    const again = await runWatchlist(wl.id, { now: NOW + H });
    expect(again.alerts).toEqual([]);
    expect(core.rows('alerts')).toHaveLength(1);
  });
});

describe('Änderungserkennung', () => {
  it('erkennt neu, geändert (weitere unabhängige Quelle) und keine Meldung bei bloßer Übernahme', async () => {
    const lead = byTitle(/Milliarden-Rüstungsdeal/);
    const wl = await watchlist({ include: ['Rüstung*', '*deal'] });
    const first = await runWatchlist(wl.id, { now: NOW });
    expect(first.diff.new.map((s) => s.title)).toContain(lead.title);
    // eine andere Redaktion berichtet mit eigenem Text (zweite unabhängige Herkunft)
    store([copy(lead, 'zdf-top', { title: 'Bundeswehr kauft Raketenabwehr: Milliarden-Rüstungsdeal mit Israel unterzeichnet', summary: 'Das Verteidigungsministerium hat den Vertrag am Mittwoch in Berlin unterschrieben, berichtet das ZDF.', cluster_id: lead.cluster_id ?? lead.id })]);
    const second = await runWatchlist(wl.id, { now: NOW + H });
    expect(second.diff.new).toEqual([]);
    expect(second.diff.changed).toHaveLength(1);
    expect(second.diff.changed[0].changes[0]).toMatch(/Unabhängige Herkünfte: 1 → 2 \(neu: ZDF\)/);
    // Auslöser ist die neue Information, nicht die erste Meldung
    expect(second.alerts.map((a) => a.title)).toEqual(['Aktualisiert: Bundeswehr kauft Raketenabwehr: Milliarden-Rüstungsdeal mit Israel unterzeichnet']);
    expect(explain(second.alerts[0]).facts!.trigger.source).toBe('ZDF');
    // wortgleiche Übernahme derselben Meldung: keine weitere Herkunft, kein Alarm
    store([copy(lead, 'spiegel-top', { cluster_id: lead.cluster_id ?? lead.id })]);
    const third = await runWatchlist(wl.id, { now: NOW + 2 * H });
    expect(third.alerts).toEqual([]);
  });

  it('meldet höhere Warnstufe und das Ende einer amtlichen Warnung; Ablauf des Zeitraums ist kein Alarm', async () => {
    const warning: Row = {
      id: 'dwd-warnings:test-1', layer_id: 'dwd-warnings', source_id: 'dwd-warnings', type: 'STURMBÖEN', title: 'Amtliche WARNUNG vor STURMBÖEN – Kreis Nordfriesland',
      severity: 2, event_time: NOW - 2 * H, published_at: NOW - 2 * H, fetched_at: NOW - 2 * H, last_seen_at: NOW - 10 * 60_000, lat: 54.6, lon: 8.9, country: 'DE',
      region: 'Kreis Nordfriesland', status: 'active', props_json: { state: 'SH', $: { sourceName: 'Deutscher Wetterdienst' } },
    };
    core.insert('events', warning);
    const wl = await watchlist({ include: ['Sturmböen', 'Sturmflut*'], regions: ['DE-SH'], windowHours: 24 });
    const a = await runWatchlist(wl.id, { now: NOW });
    expect(a.diff.new.map((s) => s.key)).toEqual(['event:dwd-warnings:test-1']);
    expect(explain(a.alerts[0]).facts!.region).toMatchObject({ basis: 'event', region: 'DE-SH' });

    core.insert('events', { ...warning, severity: 3, title: 'Amtliche UNWETTERWARNUNG vor ORKANARTIGEN BÖEN und STURMBÖEN – Kreis Nordfriesland' });
    const b = await runWatchlist(wl.id, { now: NOW + H });
    expect(b.diff.changed[0].changes).toEqual(expect.arrayContaining(['Stufe 2 → 3']));
    expect(b.alerts[0].priority).toBe('high');

    core.insert('events', { ...warning, severity: 3, ended_at: NOW + 90 * 60_000 });
    const c = await runWatchlist(wl.id, { now: NOW + 2 * H });
    expect(c.diff.removed).toEqual([expect.objectContaining({ key: 'event:dwd-warnings:test-1', reason: 'ended' })]);
    expect(c.alerts.map((x) => x.title)).toEqual([expect.stringMatching(/^Beendet: /)]);
    expect(c.alerts[0].priority).toBe('low');

    // Meldung, die nur aus dem Zeitraum fällt: entfallen ohne Alarm
    const news = await watchlist({ include: ['Sportlerwahl'], windowHours: 6 });
    await runWatchlist(news.id, { now: NOW });
    const later = await runWatchlist(news.id, { now: NOW + 12 * H });
    expect(later.diff.removed).toEqual([expect.objectContaining({ reason: 'expired' })]);
    expect(later.alerts).toEqual([]);
  });
});

describe('Erklärung', () => {
  it('nennt Stichwort und Fundstelle, Meldung und Quelle, Region, Ausschluss und Änderung', async () => {
    const wl = await watchlist({ name: 'Polizei SH', include: ['Baumaschine*'], exclude: ['Unfall'], regions: ['DE-SH'] });
    const run = await runWatchlist(wl.id, { now: NOW });
    const [alert] = await listAlerts({ watchlistId: wl.id });
    expect(alert.id).toBe(run.alerts[0].id);
    const { lines, facts } = explain(alert);
    const text = lines.join('\n');
    expect(facts!.keywords[0]).toMatchObject({ term: 'Baumaschine*', field: 'title', matched: 'Baumaschine' });
    expect(text).toContain('Stichwort „Baumaschine*“ im Titel: „Baumaschine“');
    expect(text).toContain('Auslöser: Meldung „POL-IZ: 261217.3 Wesselburen: Tonnenschwere Baumaschine unzureichend gesichert“ von Presseportal');
    expect(text).toMatch(/Region Schleswig-Holstein: (Ort im Titel: Wesselburen, liegt in Schleswig-Holstein|Berichtsgebiet der Redaktion: Schleswig-Holstein)/);
    expect(text).toContain('Nicht ausgeschlossen: Keiner der Ausschlussbegriffe „Unfall“ kommt in Titel oder Anriss der auslösenden Meldung vor.');
    expect(text).toContain('Erster Lauf dieser Watchlist');
    expect(text).toMatch(/Zeitraum: letzte 48 h/);
    expect(alert.ref_kind).toBe('article');
    expect(alert.url).toMatch(/^https:\/\/www\.presseportal\.de\//);
  });

  it('erklärt einen Alarm ohne lesbare Begründung mit seinem Text', () => {
    expect(explain({ title: 'x', explanation: 'freier Text' }).lines).toEqual(['freier Text']);
  });
});

describe('Benachrichtigungen', () => {
  const cfg = (p: Partial<ThrottleConfig> = {}): ThrottleConfig => ({ enabled: true, minPriority: 'normal', maxPerHour: 6, digestAfter: 3, quiet: { enabled: false, from: '22:00', to: '07:00' }, ...p });
  const alert = (i: number, priority: AlertRow['priority'] = 'normal', change = 'new'): AlertRow => ({
    id: `a${i}`, watchlist_id: 'w', title: `Treffer ${i}`, explanation: JSON.stringify({ v: 1, change, trigger: {}, story: {} }), ref_kind: null, ref_id: null, url: null,
    priority, dedupe_key: `k${i}`, created_at: NOW, read_at: null,
  });
  const wl = { id: 'w', name: 'Unwetter', notify: true };

  it('fasst einen Feed-Schub zu einer Meldung zusammen und hält sich an die Stundengrenze', () => {
    let now = NOW;
    const sent: string[] = [];
    const t = new NotificationThrottle(() => cfg(), (n) => { sent.push(n.title); }, () => now);
    expect(t.offer(wl, Array.from({ length: 12 }, (_, i) => alert(i)))).toBe(1);
    expect(sent).toEqual(['Watchlist „Unwetter“: 12 neue Treffer']);
    for (let i = 0; i < 9; i++) { now += 60_000; t.offer(wl, [alert(100 + i)]); }
    expect(sent).toHaveLength(6); // höchstens 6 je Stunde
    expect(t.pending).toBe(4);
    expect(t.flush()).toBe(0); // Stunde noch nicht um
    now += H;
    expect(t.flush()).toBe(1);
    expect(sent[6]).toBe('Watchlists: 4 zurückgehaltene Treffer');
    // Schub, der nicht mehr ganz passt: was fehlt, kommt als eine Sammelmeldung
    const burst = new NotificationThrottle(() => cfg({ maxPerHour: 2, digestAfter: 5 }), (x) => { sent.push(x.title); }, () => now);
    expect(burst.offer(wl, [alert(301), alert(302), alert(303)])).toBe(2);
    expect(sent.slice(-2)).toEqual(['Watchlist „Unwetter“', 'Watchlist „Unwetter“: 2 weitere Treffer']);
  });

  it('schweigt in der Ruhezeit (außer kritisch) und reicht danach eine Zusammenfassung nach', () => {
    const night = new Date(2026, 11, 17, 23, 30).getTime();
    let now = night;
    const sent: string[] = [];
    const t = new NotificationThrottle(() => cfg({ quiet: { enabled: true, from: '22:00', to: '07:00' } }), (n) => { sent.push(n.title); }, () => now);
    expect(t.offer(wl, [alert(1), alert(2)])).toBe(0);
    expect(t.offer(wl, [alert(3, 'critical')])).toBe(1);
    expect(t.flush()).toBe(0);
    now = new Date(2026, 11, 18, 7, 5).getTime();
    expect(t.flush()).toBe(1);
    expect(sent).toEqual(['Watchlist „Unwetter“ (kritisch)', 'Watchlists: 2 zurückgehaltene Treffer']);
  });

  it('meldet nichts, wenn abgeschaltet, unter der Mindestpriorität oder bei „Beendet“', () => {
    const sent: string[] = [];
    const t = new NotificationThrottle(() => cfg({ minPriority: 'high' }), (n) => { sent.push(n.title); }, () => NOW);
    expect(t.offer(wl, [alert(1, 'normal'), alert(2, 'high', 'ended')])).toBe(0);
    expect(t.offer({ ...wl, notify: false }, [alert(3, 'critical')])).toBe(0);
    expect(new NotificationThrottle(() => cfg({ enabled: false }), () => {}, () => NOW).offer(wl, [alert(4, 'critical')])).toBe(0);
    expect(sent).toEqual([]);
  });

  it('meldet einen Lauf mit vielen Treffern als eine Desktop-Meldung', async () => {
    const wl2 = await watchlist({ include: [], regions: [] }); // ohne Stichwörter: jede gespeicherte Meldung zählt
    const run = await runWatchlist(wl2.id, { now: NOW });
    expect(run.alerts.length).toBeGreaterThan(10);
    expect(run.notified).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatch(/\d+ neue Treffer/);
  });
});

describe('Vorlagen und Dienst', () => {
  it('bietet die acht Beispielthemen als gültige Vorlagen, keine ist von selbst aktiv', async () => {
    expect(WATCHLIST_TEMPLATES.map((t) => t.de)).toEqual([
      'Infrastrukturprojekte in Schleswig-Holstein', 'Internationale Konfliktentwicklungen', 'Deutsche Energiepolitik', 'Öffentliche Ausschreibungen',
      'Metall- und Maschinenbau', 'Unwetter in Norddeutschland', 'Internationale Handelsbeziehungen', 'Neue KI-Modelle und Technologieentwicklungen',
    ]);
    for (const t of WATCHLIST_TEMPLATES) expect(validateWatchlist({ name: t.de, ...t.input } as WatchlistInput), t.id).toEqual([]);
    expect(core.rows('watchlists')).toEqual([]);
    const wl = await createFromTemplate('storms-north-de');
    expect(wl).toMatchObject({ name: 'Unwetter in Norddeutschland', enabled: true, regions: ['DE-SH', 'DE-HH', 'DE-HB', 'DE-NI', 'DE-MV'], aiBriefing: false });
  });

  it('Vorlage „Internationale Konfliktentwicklungen“ trifft keine Sport- oder Alltagsmeldung, aber Kriegsmeldungen (U10)', async () => {
    const base = sampleRows[0];
    const at = { published_at: NOW - 2 * H, fetched_at: NOW - H };
    // Testeingaben: Titel aus dem Befund von U10, Text erfunden in der üblichen Sprache der Sportberichte
    store([
      copy(base, 'ts-inland', { ...at, title: 'FC Bayern macht gegen Werder Schritt aus dem Tief', summary: 'Der FC Bayern war in der Offensive stark, Werder war am 15. Spieltag chancenlos.' }),
      copy(base, 'ts-inland', { ...at, title: 'Haushaltsausschuss tagt bis in die Nacht', summary: 'Die Sitzung war lang, der Ausschuss war sich am Ende einig.' }),
      copy(base, 'zdf-top', { ...at, title: 'Neue Bodenoffensive: Truppen rücken im Norden vor', summary: 'Die Armee meldet heftige Gefechte.' }),
      copy(base, 'dw-en-top', { ...at, title: 'Ceasefire collapses as shelling resumes near the border', summary: 'Officials said the war had entered a new phase.' }),
    ]);
    const t = WATCHLIST_TEMPLATES.find((x) => x.id === 'conflicts')!;
    const wl = await saveWatchlist({ name: t.de, ...t.input } as WatchlistInput);
    const titles = (await runWatchlist(wl.id, { now: NOW, notify: false })).diff.new.map((s) => s.title);
    expect(titles).toEqual(expect.arrayContaining(['Neue Bodenoffensive: Truppen rücken im Norden vor', 'Ceasefire collapses as shelling resumes near the border']));
    expect(titles).not.toContain('FC Bayern macht gegen Werder Schritt aus dem Tief');
    expect(titles).not.toContain('Haushaltsausschuss tagt bis in die Nacht');
  });

  it('ein Lauf je Watchlist zur Zeit: „Jetzt prüfen“ während des Hintergrundlaufs findet nichts doppelt als neu (U10)', async () => {
    const wl = await watchlist({ include: ['Veto'] });
    const [background, now] = await Promise.all([runWatchlist(wl.id, { now: NOW }), runWatchlist(wl.id, { now: NOW, notify: false })]);
    expect(background.diff.new.length).toBeGreaterThanOrEqual(2);
    expect(background.alerts.length).toBe(background.diff.new.length);
    expect(background.afterConcurrentRun).toBeUndefined();
    expect(now).toMatchObject({ afterConcurrentRun: true, previousRunAt: NOW, alerts: [] });
    expect(now.diff.new).toEqual([]);
    // danach wieder ohne Warten
    expect((await runWatchlist(wl.id, { now: NOW + H })).afterConcurrentRun).toBeUndefined();
  });

  it('läuft nur im führenden Fenster und nur für aktive Watchlists', async () => {
    expect(services).toEqual([expect.objectContaining({ id: 'watchlists', leaderOnly: true })]);
    const off = await watchlist({ include: ['Veto'], enabled: false });
    expect((await runWatchlist(off.id, { now: NOW, onlyEnabled: true })).skipped).toBe('disabled');
    expect((await runWatchlist('fehlt', { now: NOW })).skipped).toBe('not_found');
  });
});
