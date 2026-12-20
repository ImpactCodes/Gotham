/** Quellenverwaltung: Zustände, Filter, Einstellungen, Schlüssel ohne Wert, Verbindungstests, Sammelprüfung, Protokoll, Anbietertabelle. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { noteRequest, pauseSource } from '@/core/quota';
import { register } from '@/core/registry-store';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, SourceError, useSources } from '@/core/source';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import type { LayerDef, SourceDef } from '@/core/types';
import { fakeDb, type FakeDb } from '@/modules/objects/logic/test-db';
import {
  checkAll, checkSource, createBackup, filterSources, groupByCategory, listSources, PROVIDERS, providerTable, providerTableMarkdown, resetSourceChoice, restoreBackup, saveSecret, scrub,
  secretOverview, setEnabled, setIntervalSec, setTimeoutMs, sourceLog, sourceStats, type SourceView,
} from './index';

const NOW = Date.UTC(2026, 11, 18, 12);
const ok = (count: number) => async () => ({ ok: true, message: `${count} Einträge`, count });
const DEFS: SourceDef[] = [
  sourceDef('usgs', { name: 'USGS', category: 'nature', intervalSec: 300, minIntervalSec: 60, license: 'Public Domain', test: ok(12) }),
  sourceDef('gdacs', { name: 'GDACS', category: 'events', intervalSec: 600, test: ok(0) }),
  sourceDef('adsblol', { name: 'adsb.lol', category: 'aviation', intervalSec: 10, dailyQuota: 500, optionalSecrets: ['adsblol'], timeoutMs: 8000, test: ok(3) }),
  sourceDef('geoapify', { name: 'Geoapify', category: 'geo', access: 'key', secrets: ['geoapify'], test: ok(5) }),
  sourceDef('vesselapi', { name: 'Bezahl-AIS', category: 'maritime', access: 'paid', secrets: ['vesselfinder'], test: ok(1) }),
  sourceDef('gpsjam', { name: 'GPSJam', category: 'aviation', access: 'unavailable', accessNote: { de: 'Keine Lizenzangabe; Erlaubnis des Betreibers fehlt.', en: 'No licence statement; permission missing.' }, intervalSec: 0, test: async () => { throw new Error('darf nie laufen'); } }),
  sourceDef('kaputt', { name: 'Kaputt', category: 'weather', test: async () => { throw new SourceError('blocked', 'kaputt', 'Sperrseite'); } }),
  sourceDef('news-ndr', { name: 'NDR', category: 'news', test: ok(20) }),
];

let db: FakeDb;
const core = (seed: Record<string, Row[]> = {}, extra: RpcHandlers = {}) => {
  db = fakeDb(seed);
  rpc.mockImplementation(rpcMock({
    ...db.handlers,
    'secrets.status': () => [
      { name: 'geoapify', present: false, hint: null, hosts: ['api.geoapify.com'] },
      { name: 'adsblol', present: true, hint: 'x9z1', hosts: ['api.adsb.lol'] },
      { name: 'vesselfinder', present: true, hint: 'abcd', hosts: ['api.vesselfinder.com'] },
      { name: 'custom1', present: false, hint: null, hosts: [] },
    ],
    ...extra,
  }));
  return db;
};
const by = (views: SourceView[], id: string) => views.find((v) => v.id === id)!;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore(DEFS);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('listSources', () => {
  it('zeigt jede registrierte Quelle mit Zustand; nur freie Quellen sind von sich aus aktiv', async () => {
    core({ sources: [
      { id: 'usgs', enabled: 1, last_ok_at: NOW - 60_000, last_duration_ms: 420, imported_count: 1234, requests_today: 7 },
      { id: 'kaputt', enabled: 1, last_ok_at: NOW - 900_000, last_err_at: NOW - 30_000, last_error: 'blocked: Sperrseite' },
      { id: 'gdacs', enabled: 0, interval_sec: 1800, timeout_ms: 30_000 },
    ] });
    const views = await listSources(NOW);
    expect(views).toHaveLength(DEFS.length);
    expect(by(views, 'usgs')).toMatchObject({
      enabled: true, health: 'ok', healthLabel: { de: 'In Ordnung' }, access: 'free', accessLabel: { de: 'Frei nutzbar' }, categoryLabel: { de: 'Natur und Umwelt' }, license: 'Public Domain',
      lastOkAt: NOW - 60_000, lastErrAt: null, lastDurationMs: 420, importedCount: 1234,
      interval: { defaultSec: 300, minSec: 60, userSec: null, effectiveSec: 300 }, timeout: { defaultMs: 20_000, userMs: null, effectiveMs: 20_000 },
      retries: { count: 1, configurable: false }, cache: { defaultTtlSec: 60 },
    });
    expect(by(views, 'usgs').rateLimit).toMatchObject({ dailyQuota: null, usedToday: 7, remaining: null });
    expect(by(views, 'kaputt')).toMatchObject({ health: 'error', lastError: 'blocked: Sperrseite', lastErrAt: NOW - 30_000, lastOkAt: NOW - 900_000 });
    expect(by(views, 'gdacs')).toMatchObject({ enabled: false, health: 'disabled', interval: { userSec: 1800, effectiveSec: 1800 }, timeout: { userMs: 30_000, effectiveMs: 30_000 } });
    // nie zuvor gesehene Quellen: frei = aktiv, Schlüssel und kostenpflichtig = aus, nicht nutzbar = aus
    expect(by(views, 'news-ndr')).toMatchObject({ enabled: true, health: 'idle', defaultEnabled: true });
    expect(by(views, 'geoapify')).toMatchObject({ enabled: false, health: 'disabled', defaultEnabled: false });
    expect(by(views, 'vesselapi')).toMatchObject({ enabled: false, health: 'disabled', access: 'paid' });
    expect(by(views, 'gpsjam')).toMatchObject({ enabled: false, health: 'unavailable', accessNote: { de: 'Keine Lizenzangabe; Erlaubnis des Betreibers fehlt.' } });
    expect(db.rows('sources').find((s) => s.id === 'geoapify')).toMatchObject({ enabled: 0 });
    expect(by(views, 'adsblol').timeout.defaultMs).toBe(8000);
  });

  it('zeigt Schlüssel nur als hinterlegt ja/nein: Wert und Endziffern kommen in keiner Ansicht vor', async () => {
    core({ sources: [{ id: 'geoapify', enabled: 1 }] });
    const views = await listSources(NOW);
    expect(by(views, 'geoapify')).toMatchObject({ health: 'needs_key', secrets: [{ name: 'geoapify', required: true, present: false, hosts: ['api.geoapify.com'] }] });
    expect(by(views, 'adsblol').secrets).toEqual([{ name: 'adsblol', required: false, present: true, hosts: ['api.adsb.lol'] }]);
    const overview = await secretOverview();
    expect(overview.map((s) => [s.name, s.present, s.custom, s.sources.map((x) => x.id)])).toEqual([
      ['adsblol', true, false, ['adsblol']], ['geoapify', false, false, ['geoapify']], ['vesselfinder', true, false, ['vesselapi']], ['custom1', false, true, []],
    ]);
    const everything = JSON.stringify([views, overview]);
    expect(everything).not.toContain('x9z1');
    expect(everything).not.toContain('abcd');
    expect(everything).not.toContain('hint');
  });

  it('Kontingent, Pause und ältere Daten sind eigene Zustände', async () => {
    core({ sources: DEFS.map((d) => ({ id: d.id, enabled: 1 })) });
    await listSources(NOW);
    for (let i = 0; i < 500; i++) noteRequest('adsblol');
    pauseSource('usgs', Date.now() + 60_000);
    useSources.setState((s) => ({ byId: { ...s.byId, gdacs: { ...s.byId.gdacs, lastStale: true, lastKind: 'timeout', lastErrAt: Date.now(), lastError: 'Zeitüberschreitung' } } }));
    const views = await listSources();
    expect(by(views, 'adsblol')).toMatchObject({ health: 'quota', rateLimit: { dailyQuota: 500, usedToday: 500, remaining: 0 } });
    expect(by(views, 'usgs')).toMatchObject({ health: 'paused' });
    expect(by(views, 'usgs').rateLimit.pausedUntil).toBeGreaterThan(Date.now());
    // loadSources liest den Zustand neu aus dem Kern; was nur im Speicher stand, bleibt für die Art des Fehlers erhalten
    expect(by(views, 'gdacs').lastStale).toBe(true);
  });

  it('Fehler des Kerns wird geworfen und nicht als leere Liste gezeigt', async () => {
    core({}, { 'repo.list': () => { throw new CoreError({ code: 'db', message: 'gesperrt' }); } });
    await expect(listSources()).rejects.toMatchObject({ code: 'db' });
  });
});

describe('Filter, Gruppen, Zähler', () => {
  it('filtert nach Zugang, Kategorie, Zustand und Text; gruppiert in fester Reihenfolge; zählt je Zugangsart', async () => {
    core({ sources: [{ id: 'kaputt', enabled: 1, last_err_at: 5, last_error: 'x' }, { id: 'usgs', enabled: 1, imported_count: 10 }, { id: 'news-ndr', enabled: 1, imported_count: 5 }] });
    const views = await listSources(NOW);
    expect(filterSources(views, { access: ['free'] }).map((v) => v.id).sort()).toEqual(['adsblol', 'gdacs', 'kaputt', 'news-ndr', 'usgs']);
    expect(filterSources(views, { access: ['key'] }).map((v) => v.id)).toEqual(['geoapify']);
    expect(filterSources(views, { access: ['paid'] }).map((v) => v.id)).toEqual(['vesselapi']);
    expect(filterSources(views, { access: ['unavailable'] }).map((v) => v.id)).toEqual(['gpsjam']);
    expect(filterSources(views, { health: ['error'] }).map((v) => v.id)).toEqual(['kaputt']);
    expect(filterSources(views, { text: 'public domain' }).map((v) => v.id)).toEqual(['usgs']);
    expect(filterSources(views, { categories: ['aviation'], enabled: true }).map((v) => v.id)).toEqual(['adsblol']);
    const groups = groupByCategory(views);
    expect(groups.map((g) => g.category)).toEqual(['news', 'events', 'nature', 'weather', 'aviation', 'maritime', 'geo']);
    expect(groups.find((g) => g.category === 'aviation')).toMatchObject({ enabled: 1, problems: 0, label: { de: 'Luftfahrt' } });
    expect(groups.find((g) => g.category === 'aviation')!.sources.map((s) => s.id)).toEqual(['adsblol', 'gpsjam']);
    expect(groups.find((g) => g.category === 'weather')!.problems).toBe(1);
    expect(sourceStats(views)).toMatchObject({ total: 8, byAccess: { free: 5, key: 1, paid: 1, unavailable: 1 }, enabled: 5, imported: 15 });
  });
});

describe('Einstellungen je Quelle', () => {
  it('schaltet ein und aus; nicht nutzbare Quellen bleiben aus und nennen den Grund', async () => {
    core();
    await listSources(NOW);
    expect(await setEnabled('gpsjam', true)).toEqual({ ok: false, reason: { de: 'Keine Lizenzangabe; Erlaubnis des Betreibers fehlt.', en: 'No licence statement; permission missing.' } });
    expect(await setEnabled('vesselapi', true)).toEqual({ ok: true });
    expect(db.rows('sources').find((s) => s.id === 'vesselapi')).toMatchObject({ enabled: 1 });
    expect(await setEnabled('usgs', false)).toEqual({ ok: true });
    expect(useSources.getState().byId.usgs.enabled).toBe(false);
    expect(await setEnabled('gibtsnicht', true)).toMatchObject({ ok: false });
  });

  it('zeigt, wer geschaltet hat, und hebt eine Wahl wieder auf (enabled_by, FIX4)', async () => {
    core({ sources: [
      { id: 'usgs', enabled: 0, enabled_by: 'user' },
      { id: 'gdacs', enabled: 1, enabled_by: null },
      { id: 'geoapify', enabled: 1, enabled_by: 'user' },
    ] });
    let views = await listSources(NOW);
    expect([by(views, 'usgs'), by(views, 'gdacs'), by(views, 'geoapify')].map((v) => [v.enabled, v.enabledBy, v.defaultEnabled]))
      .toEqual([[false, 'user', true], [true, null, true], [true, 'user', false]]);
    await resetSourceChoice('usgs');
    await resetSourceChoice('geoapify');
    expect(db.rows('sources').filter((r) => r.id === 'usgs' || r.id === 'geoapify').map((r) => [r.id, r.enabled, r.enabled_by]))
      .toEqual([['usgs', 1, null], ['geoapify', 0, null]]);
    views = await listSources(NOW);
    expect([by(views, 'usgs'), by(views, 'geoapify')].map((v) => [v.enabled, v.enabledBy])).toEqual([[true, null], [false, null]]);
  });

  it('eine kostenpflichtige Quelle fragt erst nach Aktivierung und mit Schlüssel ab', async () => {
    let fetches = 0;
    core({}, { 'net.fetch': () => { fetches++; return netResponse({ ok: 1 }); }, 'secrets.status': () => [] });
    const call = () => fetchSource('vesselapi', { url: 'https://api.vesselfinder.com/x', expect: 'json', validate: (b) => b }).then(() => 'ok', (e) => e.kind);
    expect(await call()).toBe('disabled');
    await setEnabled('vesselapi', true);
    expect(await call()).toBe('missing_secret');
    expect(fetches).toBe(0);
  });

  it('prüft Intervall und Zeitlimit gegen die Grenzen der Quelle', async () => {
    core();
    await listSources(NOW);
    expect(await setIntervalSec('usgs', 30)).toMatchObject({ ok: false, reason: { de: expect.stringContaining('mindestens 60 Sekunden') } });
    expect(await setIntervalSec('usgs', 90.5)).toMatchObject({ ok: false });
    expect(await setIntervalSec('usgs', 8 * 86_400)).toMatchObject({ ok: false });
    expect(await setIntervalSec('gpsjam', 60)).toMatchObject({ ok: false, reason: { de: expect.stringContaining('nur auf Anforderung') } });
    expect(await setIntervalSec('usgs', 600)).toEqual({ ok: true });
    expect(db.rows('sources').find((s) => s.id === 'usgs')).toMatchObject({ interval_sec: 600 });
    expect(await setIntervalSec('usgs', null)).toEqual({ ok: true });
    expect(await setTimeoutMs('usgs', 500)).toMatchObject({ ok: false });
    expect(await setTimeoutMs('usgs', 200_000)).toMatchObject({ ok: false });
    expect(await setTimeoutMs('usgs', 45_000)).toEqual({ ok: true });
    expect((await listSources(NOW)).find((v) => v.id === 'usgs')!.timeout).toEqual({ defaultMs: 20_000, userMs: 45_000, effectiveMs: 45_000 });
  });

  it('Schlüssel: prüft Namen und Wert, gibt nichts zurück', async () => {
    const sent: unknown[] = [];
    core({}, { 'secrets.set': (a) => { sent.push(a); return null; } });
    expect(await saveSecret('Geoapify!', 'abc')).toMatchObject({ ok: false });
    expect(await saveSecret('geoapify', '   ')).toMatchObject({ ok: false });
    expect(await saveSecret('geoapify', 'abc\ndef')).toMatchObject({ ok: false });
    expect(await saveSecret('geoapify', '  geheim-123  ')).toEqual({ ok: true });
    expect(sent).toEqual([{ name: 'geoapify', value: 'geheim-123' }]);
  });
});

describe('Verbindungstests', () => {
  it('checkSource: Daten, keine Treffer, Störung, fehlender Schlüssel und nicht nutzbar sind fünf Ausgänge', async () => {
    core({ sources: DEFS.map((d) => ({ id: d.id, enabled: 1 })) });
    expect(await checkSource('usgs')).toMatchObject({ id: 'usgs', name: 'USGS', state: 'ok', count: 12, kind: null });
    expect(await checkSource('gdacs')).toMatchObject({ state: 'empty', count: 0 });
    expect(await checkSource('kaputt')).toMatchObject({ state: 'failed', kind: 'blocked', kindLabel: 'Vom Anbieter gesperrt', message: 'Sperrseite' });
    expect(await checkSource('geoapify')).toMatchObject({ state: 'skipped', kind: 'missing_secret', message: expect.stringContaining('geoapify') });
    expect(await checkSource('gpsjam')).toMatchObject({ state: 'skipped', kind: 'disabled', message: 'Keine Lizenzangabe; Erlaubnis des Betreibers fehlt.' });
    expect(await checkSource('gibtsnicht')).toMatchObject({ state: 'skipped' });
  });

  it('ein Test, der nie endet, wird als Zeitüberschreitung gemeldet', async () => {
    core();
    register('sources', [sourceDef('haengt', { test: () => new Promise(() => {}) })]);
    expect(await checkSource('haengt', { timeoutMs: 20 })).toMatchObject({ state: 'failed', kind: 'timeout' });
  });

  it('checkAll: begrenzte Parallelität, Fortschritt, Zusammenfassung; ausgeschaltete Schlüsselquellen nur auf Wunsch', async () => {
    core({ sources: [{ id: 'gdacs', enabled: 0 }] });
    let running = 0;
    let peak = 0;
    const slow = (id: string, n: number) => sourceDef(id, { category: 'news', test: async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 15)); running--; return { ok: true, message: 'ok', count: n }; } });
    register('sources', Array.from({ length: 9 }, (_, i) => slow(`feed-${i}`, i)));
    const progress: [number, number, string][] = [];
    const r = await checkAll({ concurrency: 3, onProgress: (done, total, last) => progress.push([done, total, last.id]) });
    expect(peak).toBe(3);
    expect(r.summary).toEqual({ total: 17, ok: 11, empty: 1, failed: 1, skipped: 4 });
    expect(r.results.map((x) => x.id).slice(0, 8)).toEqual(DEFS.map((d) => d.id));
    expect(r.results.find((x) => x.id === 'gdacs')).toMatchObject({ state: 'skipped', message: 'Die Quelle ist ausgeschaltet.' });
    expect(r.results.find((x) => x.id === 'vesselapi')).toMatchObject({ state: 'skipped', kind: 'disabled' });
    expect(r.results.find((x) => x.id === 'gpsjam')).toMatchObject({ state: 'skipped', message: expect.stringContaining('Lizenzangabe') });
    expect(progress.at(-1)!.slice(0, 2)).toEqual([17, 17]);
    expect(r.aborted).toBe(false);
    // „frei“ nimmt die ausgeschaltete freie Quelle dazu, „alle“ auch die kostenpflichtige mit hinterlegtem Schlüssel
    expect((await checkAll({ scope: 'free', ids: ['gdacs', 'vesselapi'] })).results.map((x) => x.state)).toEqual(['empty', 'skipped']);
    expect((await checkAll({ scope: 'all', ids: ['gdacs', 'vesselapi', 'geoapify'] })).results.map((x) => [x.state, x.kind])).toEqual([['empty', null], ['ok', null], ['skipped', 'missing_secret']]);
  });

  it('checkAll: Abbruch beendet die Prüfung und sagt es', async () => {
    core();
    const stop = new AbortController();
    const r = await checkAll({ concurrency: 1, signal: stop.signal, onProgress: (done) => { if (done >= 5) stop.abort(); } });
    expect(r.aborted).toBe(true);
    expect(r.results.length).toBeLessThan(DEFS.length);
    expect(r.summary.total).toBe(DEFS.length);
  });
});

describe('Protokoll und Sicherungen', () => {
  it('liest das Fehlerprotokoll neueste zuerst und macht versehentlich protokollierte Schlüssel unkenntlich', async () => {
    core({ source_log: [
      { id: 1, source_id: 'usgs', at: 10, level: 'info', status: 200, duration_ms: 120, message: 'ok' },
      { id: 2, source_id: 'usgs', at: 20, level: 'error', status: 503, duration_ms: 900, message: 'http_status 503 for https://x.example/?api_key=GEHEIM123&q=1' },
      { id: 3, source_id: 'kaputt', at: 30, level: 'error', status: null, duration_ms: null, message: 'blocked: Sperrseite' },
    ] });
    expect((await sourceLog()).map((e) => e.id)).toEqual([3, 2, 1]);
    const usgs = await sourceLog({ sourceId: 'usgs', problemsOnly: true });
    expect(usgs).toEqual([{ id: 2, sourceId: 'usgs', sourceName: 'USGS', at: 20, level: 'error', status: 503, durationMs: 900, count: null, message: 'http_status 503 for https://x.example/?api_key=•••&q=1' }]);
    expect(scrub('Authorization: Bearer abc.def.ghi')).toBe('Authorization: •••');
    expect(scrub('url {{secret:geoapify}} token=xyz')).toBe('url ••• token=•••');
    expect(scrub('Zeitüberschreitung nach 20 s')).toBe('Zeitüberschreitung nach 20 s');
  });

  it('Sicherung: zu kurze Passphrase geht nicht hinaus; falsche Passphrase ist „abgelehnt“, kein Absturz', async () => {
    const calls: unknown[] = [];
    core({}, {
      'backup.create': (a) => { calls.push(a); return { fileName: 'b.gbak', path: '/x/b.gbak', size: 10, createdAt: 1, encrypted: !!a.passphrase }; },
      'backup.restore': ({ passphrase }) => { if (passphrase !== 'richtig-lang') throw new CoreError({ code: 'invalid', message: 'wrong passphrase or damaged backup' }); return { restored: true }; },
    });
    await expect(createBackup({ passphrase: 'kurz' })).rejects.toThrow(/mindestens 8 Zeichen/);
    expect(await createBackup({ passphrase: '  ' })).toMatchObject({ encrypted: false });
    expect(calls).toEqual([{ passphrase: undefined, note: undefined }]);
    expect(await restoreBackup('b.gbak', 'falsch')).toMatchObject({ status: 'refused', code: 'invalid', hint: { de: expect.stringContaining('unverändert') } });
    expect(await restoreBackup('b.gbak', 'richtig-lang')).toEqual({ status: 'ok' });
  });
});

describe('Anbieter aus Anforderung 29', () => {
  it('führt alle 36 Anbieter und löst sie gegen die registrierten Quellen auf', () => {
    expect(PROVIDERS).toHaveLength(36);
    expect(new Set(PROVIDERS.map((p) => p.provider)).size).toBe(36);
    const layer = { id: 'quakes', de: 'Erdbeben', en: 'Earthquakes', sourceIds: ['usgs'] } as LayerDef;
    register('layers', [layer]);
    const rows = Object.fromEntries(providerTable().map((r) => [r.provider, r]));
    expect(rows.USGS).toMatchObject({ status: 'free', sources: [{ id: 'usgs', name: 'USGS', access: 'free' }], reason: null });
    expect(rows.GDACS.status).toBe('free');
    expect(rows.Geoapify).toMatchObject({ status: 'key' });
    expect(rows.GPSJam).toMatchObject({ status: 'unavailable', reason: { de: 'Keine Lizenzangabe; Erlaubnis des Betreibers fehlt.' } });
    expect(rows['RSS und Atom']).toMatchObject({ status: 'free', sources: [{ id: 'news-ndr' }] });
    expect(rows.Anthropic).toMatchObject({ status: 'missing', reason: { de: expect.stringContaining('L-AI') } });
    expect(rows.GLEIF).toMatchObject({ status: 'missing', reason: { de: 'Keine Quelle registriert.' } });
    const md = providerTableMarkdown().split('\n');
    expect(md).toHaveLength(38);
    expect(md[0]).toBe('| Anbieter | Zweck | Stand | Quelle(n) in der App | Grund oder Einschränkung |');
    expect(md.find((l) => l.startsWith('| GPSJam'))).toBe('| GPSJam | Regionale Navigationsstörungen | Nicht nutzbar | `gpsjam` (Nicht nutzbar) | Keine Lizenzangabe; Erlaubnis des Betreibers fehlt. |');
  });
});

describe('Sammelprüfung ohne lesbaren Quellenstatus', () => {
  it('meldet den Ausfall, statt alle Quellen als ausgeschaltet zu zeigen', async () => {
    core({}, { 'repo.list': () => { throw new CoreError({ code: 'db', message: 'gesperrt' }); } });
    const r = await checkAll();
    expect(r.summary).toEqual({ total: DEFS.length, ok: 0, empty: 0, failed: DEFS.length, skipped: 0 });
    expect(r.results[0].message).toContain('Quellenstatus nicht lesbar');
  });
});
