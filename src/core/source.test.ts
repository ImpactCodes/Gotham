import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc }));

import { bus } from './bus';
import { getQuota, noteRequest } from './quota';
import { CoreError } from './rpc';
import { fetchSource, inspectPage, loadSources, PAGE_PATTERNS, resetSourceChoice, setSourceEnabled, testSource, useSources, type SourceRequest } from './source';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from './testing';

const json: SourceRequest<number[]> = {
  url: 'https://example.org/data', expect: 'json',
  validate: (b) => { if (!Array.isArray(b?.items)) throw new Error('items fehlt'); return b.items; },
};
const xml: SourceRequest<string> = { url: 'https://example.org/feed', expect: 'xml', validate: (b) => b };
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fails = (code: string, detail?: unknown) => core({ 'net.fetch': () => { throw new CoreError({ code, message: code, detail }); } });
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([
    sourceDef('free'),
    sourceDef('keyed', { access: 'key', defaultEnabled: true, secrets: ['windy'] }),
    sourceDef('paid', { access: 'paid' }),
    sourceDef('gone', { access: 'unavailable', accessNote: { de: 'Anbieter sperrt', en: 'blocked' } }),
    sourceDef('limited', { dailyQuota: 500 }),
  ]);
});

describe('Zugangsprüfung vor dem Abruf', () => {
  it('ruft deaktivierte, nicht verfügbare und unbekannte Quellen nicht ab', async () => {
    core({ 'net.fetch': () => netResponse({ items: [1] }) });
    expect(await kindOf(fetchSource('paid', json))).toBe('disabled');
    expect(await kindOf(fetchSource('gone', json))).toBe('disabled');
    expect(await kindOf(fetchSource('tippfehler', json))).toBe('disabled');
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(0);
  });
  it('legt Quellenzeilen vor dem ersten Abruf mit der richtigen Freigabe an', async () => {
    core({});
    await loadSources();
    const rows = rpc.mock.calls.find(([c]) => c === 'repo.upsert_many')![1].rows;
    expect(rows).toContainEqual({ id: 'paid', enabled: 0 });
    expect(rows).toContainEqual({ id: 'free', enabled: 1 });
  });
  it('meldet fehlende Schlüssel und lädt, sobald einer vorhanden ist', async () => {
    core({ 'net.fetch': () => netResponse({ items: [1] }) });
    expect(await kindOf(fetchSource('keyed', json))).toBe('missing_secret');
    core({ 'net.fetch': () => netResponse({ items: [1] }), 'secrets.status': () => [{ name: 'windy', present: true, hint: null, hosts: [] }] });
    await loadSources();
    expect((await fetchSource('keyed', json)).data).toEqual([1]);
  });
  it('erlaubt den Verbindungstest vor dem Aktivieren', async () => {
    resetCore([sourceDef('paid', { access: 'paid', test: async () => ({ ok: true, message: 'ok', count: (await fetchSource('paid', json)).data.length }) })]);
    core({ 'net.fetch': () => netResponse({ items: [1, 2] }) });
    expect(await testSource('paid')).toMatchObject({ ok: true, count: 2 });
    expect(await kindOf(fetchSource('paid', json))).toBe('disabled');
  });
  it('zwei gleichzeitige Verbindungstests derselben Quelle nehmen sich die Freigabe nicht weg (Review Punkt 13)', async () => {
    const gates: (() => void)[] = [];
    const test = async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return { ok: true, message: 'ok', count: (await fetchSource('paid', json)).data.length };
    };
    resetCore([sourceDef('paid', { access: 'paid', test })]);
    core({ 'net.fetch': () => netResponse({ items: [1, 2] }) });
    const first = testSource('paid');
    const second = testSource('paid');
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    expect(await first).toMatchObject({ ok: true, count: 2 });
    gates[1]();
    expect(await second).toMatchObject({ ok: true, count: 2 });
    // danach ist die Quelle wieder gesperrt wie vorher
    expect(await kindOf(fetchSource('paid', json))).toBe('disabled');
  });
});

describe('Standard oder Wahl des Nutzers (sources.enabled_by, Schema 4)', () => {
  /** Tabelle `sources` wie im Kern: `enabled` ohne `enabled_by` vermerkt den Schreiber (Aufruf ohne actor = Nutzer) */
  function table(rows: Record<string, any>[]) {
    const db = new Map<string, Record<string, any>>(rows.map((r) => [r.id as string, { enabled_by: null, ...r }]));
    const write = (row: Record<string, any>, actor = 'user') => {
      const next = { ...(db.get(row.id) ?? { enabled: 1, enabled_by: null }), ...row };
      if ('enabled' in row && !('enabled_by' in row)) next.enabled_by = actor;
      db.set(row.id, next);
      return next;
    };
    core({
      'repo.list': () => [...db.values()].map((r) => ({ ...r })),
      'repo.upsert': ({ row, actor }) => write(row, actor),
      'repo.upsert_many': ({ rows: list, actor }) => { list.forEach((r) => write(r, actor)); return { count: list.length }; },
    });
    return db;
  }
  const writes = () => rpc.mock.calls.filter(([c]) => c === 'repo.upsert_many' || c === 'repo.upsert');
  const enabled = (id: string) => useSources.getState().byId[id]?.enabled;

  beforeEach(() => resetCore([
    sourceDef('free'),
    sourceDef('paid', { access: 'paid' }),
    sourceDef('gone', { access: 'unavailable' }),
    sourceDef('foto-webcam'),
    sourceDef('tv-zdf'),
    sourceDef('windy', { access: 'key', secrets: ['windy'] }),
    sourceDef('keyless', { access: 'key', secrets: ['x'] }),
  ]));

  it('Quellen, die niemand gewählt hat, folgen ihrem aktuellen Standard', async () => {
    const db = table([
      { id: 'free', enabled: 0, enabled_by: 'system' }, // früher anders angelegt
      { id: 'paid', enabled: 1, enabled_by: null },     // vom Kern beim Verbuchen angelegt
      { id: 'gone', enabled: 1, enabled_by: 'system' },
      { id: 'foto-webcam', enabled: 1, enabled_by: 'system' },
    ]);
    await loadSources();
    expect([enabled('free'), enabled('paid'), enabled('gone'), enabled('foto-webcam')]).toEqual([true, false, false, true]);
    expect([db.get('free')!.enabled, db.get('paid')!.enabled, db.get('gone')!.enabled]).toEqual([1, 0, 0]);
    // als Entscheidung der App, nie als Wahl des Nutzers
    expect(writes().every(([, a]) => a.actor === 'system')).toBe(true);
    expect(db.get('free')!.enabled_by).toBe('system');
    // stimmt alles, schreibt ein zweiter Start nichts
    rpc.mockClear();
    await loadSources();
    expect(writes()).toHaveLength(0);
  });

  it('eine Wahl des Nutzers bleibt, auch gegen den Standard', async () => {
    const db = table([
      { id: 'free', enabled: 0, enabled_by: 'user' },
      { id: 'windy', enabled: 1, enabled_by: 'user' },
    ]);
    await loadSources();
    expect([enabled('free'), enabled('windy')]).toEqual([false, true]);
    expect([db.get('free')!.enabled, db.get('windy')!.enabled]).toEqual([0, 1]);
    expect(writes().flatMap(([, a]) => a.rows ?? [a.row]).filter((r) => r.id === 'free' || r.id === 'windy')).toEqual([]);
  });

  it('Altzeilen vor Schema 4: nur ein früherer Standard wird ersetzt, jede andere Abweichung gilt als Wahl des Nutzers', async () => {
    const db = table([
      { id: 'foto-webcam', enabled: 0, enabled_by: 'legacy' }, // bis 19.12. „nicht nutzbar“
      { id: 'tv-zdf', enabled: 0, enabled_by: 'legacy' },      // bis 18.12. nur auf der Seite des Senders
      { id: 'windy', enabled: 1, enabled_by: 'legacy' },       // Schlüsselquelle, vom Nutzer eingeschaltet
      { id: 'free', enabled: 0, enabled_by: 'legacy' },        // nie ein anderer Standard: Nutzer hat ausgeschaltet
      { id: 'paid', enabled: 0, enabled_by: 'legacy' },        // gleich dem Standard: niemand hat gewählt
      { id: 'keyless', enabled: 0, enabled_by: 'legacy' },
    ]);
    await loadSources();
    expect([enabled('foto-webcam'), enabled('tv-zdf'), enabled('windy'), enabled('free'), enabled('paid'), enabled('keyless')])
      .toEqual([true, true, true, false, false, false]);
    expect(Object.fromEntries([...db.values()].map((r) => [r.id, [r.enabled, r.enabled_by]]))).toEqual({
      'foto-webcam': [1, 'system'], 'tv-zdf': [1, 'system'], windy: [1, 'user'], free: [0, 'user'], paid: [0, null], keyless: [0, null],
      gone: [0, 'system'],
    });
    // danach folgen die übernommenen Zeilen dem Standard, die Wahl des Nutzers bleibt
    rpc.mockClear();
    await loadSources();
    expect(writes()).toHaveLength(0);
  });

  it('Schalten im Quellenmanager ist eine Wahl des Nutzers', async () => {
    const db = table([{ id: 'free', enabled: 1, enabled_by: 'system' }]);
    await loadSources();
    await setSourceEnabled('free', false);
    expect(db.get('free')).toMatchObject({ enabled: 0, enabled_by: 'user' });
    await loadSources();
    expect(enabled('free')).toBe(false);
  });

  it('älterer Kern ohne Spalte: nichts wird umgeschaltet', async () => {
    core({ 'repo.list': () => [{ id: 'free', enabled: 0 }, { id: 'paid', enabled: 1 }] });
    await loadSources();
    expect([enabled('free'), enabled('paid')]).toEqual([false, true]);
    expect(writes().flatMap(([, a]) => a.rows ?? [a.row]).map((r) => r.id)).not.toContain('free');
    // wer geschaltet hat, ist dann unbekannt
    expect([by('free'), by('paid')]).toEqual(['legacy', 'legacy']);
  });

  const by = (id: string) => useSources.getState().byId[id]?.enabledBy;

  it('zeigt je Quelle, wer den Schalter gesetzt hat, wie es der Kern danach speichert', async () => {
    const db = table([
      { id: 'free', enabled: 0, enabled_by: 'user' },
      { id: 'paid', enabled: 1, enabled_by: 'system' },  // folgt jetzt dem Standard → system
      { id: 'foto-webcam', enabled: 1, enabled_by: null },
      { id: 'tv-zdf', enabled: 0, enabled_by: 'legacy' }, // früherer Standard → system
      { id: 'windy', enabled: 1, enabled_by: 'legacy' },  // nie ein Standard → user
      { id: 'keyless', enabled: 0, enabled_by: 'legacy' }, // gleich dem Standard → niemand
    ]);
    await loadSources(); // `gone` fehlt und wird angelegt → system
    const shown = Object.fromEntries(Object.keys(useSources.getState().byId).map((id) => [id, by(id)]));
    expect(shown).toEqual({ free: 'user', paid: 'system', 'foto-webcam': null, 'tv-zdf': 'system', windy: 'user', keyless: null, gone: 'system' });
    expect(Object.fromEntries([...db.values()].map((r) => [r.id, r.enabled_by]))).toEqual(shown);
  });

  it('Schalten im Quellenmanager zeigt sofort „vom Nutzer gewählt“', async () => {
    table([{ id: 'free', enabled: 1, enabled_by: null }]);
    await loadSources();
    expect(by('free')).toBeNull();
    await setSourceEnabled('free', false);
    expect(useSources.getState().byId.free).toMatchObject({ enabled: false, enabledBy: 'user' });
  });

  it('resetSourceChoice hebt die Wahl auf und schaltet auf den aktuellen Standard', async () => {
    const db = table([
      { id: 'free', enabled: 0, enabled_by: 'user' },  // Standard an
      { id: 'windy', enabled: 1, enabled_by: 'user' }, // Schlüsselquelle, Standard aus
      { id: 'paid', enabled: 0, enabled_by: 'user' },  // gleich dem Standard, trotzdem Wahl
    ]);
    await loadSources();
    const changed = vi.fn();
    const off = bus.on('data:changed', changed);
    rpc.mockClear();
    await resetSourceChoice('free');
    await resetSourceChoice('windy');
    await resetSourceChoice('paid');
    off();
    // genau ein Schreibvorgang je Quelle, mit ausdrücklich leerem `enabled_by` (sonst vermerkt der Kern den Schreiber)
    expect(writes().map(([, a]) => a.row)).toEqual([
      { id: 'free', enabled: 1, enabled_by: null }, { id: 'windy', enabled: 0, enabled_by: null }, { id: 'paid', enabled: 0, enabled_by: null },
    ]);
    expect([db.get('free'), db.get('windy'), db.get('paid')].map((r) => [r!.enabled, r!.enabled_by])).toEqual([[1, null], [0, null], [0, null]]);
    expect([enabled('free'), enabled('windy'), enabled('paid')]).toEqual([true, false, false]);
    expect([by('free'), by('windy'), by('paid')]).toEqual([null, null, null]);
    expect(changed).toHaveBeenCalledWith({ table: 'sources', id: 'free' });
    // danach folgt die Quelle dem Standard; ein neuer Start schreibt nichts
    await vi.waitFor(() => expect(rpc.mock.calls.filter(([c]) => c === 'repo.list').length).toBeGreaterThan(0));
    rpc.mockClear();
    await loadSources();
    expect(writes()).toHaveLength(0);
    expect([enabled('free'), by('free')]).toEqual([true, null]);
  });

  it('resetSourceChoice: eine nicht nutzbare Quelle bleibt aus, eine unbekannte wird nicht geschrieben', async () => {
    const db = table([{ id: 'gone', enabled: 1, enabled_by: 'user' }]);
    await loadSources();
    await resetSourceChoice('gone');
    expect([db.get('gone')!.enabled, db.get('gone')!.enabled_by, enabled('gone'), by('gone')]).toEqual([0, null, false, null]);
    rpc.mockClear();
    await expect(resetSourceChoice('tippfehler')).rejects.toThrow('tippfehler');
    expect(writes()).toHaveLength(0);
  });

  it('eine Änderung während eines laufenden Lesevorgangs geht im Zustand nicht verloren', async () => {
    table([{ id: 'free', enabled: 1, enabled_by: 'user' }]);
    await loadSources();
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const real = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (cmd: string, args: unknown) => {
      const result = await real(cmd, args);  // Stand beim Aufruf
      if (cmd === 'repo.list') await gate; // Antwort kommt erst nach der Änderung an
      return result;
    });
    const first = loadSources();
    await vi.waitFor(() => expect(rpc.mock.calls.some(([c]) => c === 'repo.list')).toBe(true));
    await setSourceEnabled('free', false);
    release();
    await first;
    await vi.waitFor(() => expect(useSources.getState().byId.free).toMatchObject({ enabled: false, enabledBy: 'user' }));
  });

  it('resetSourceChoice: scheitert das Schreiben, bleibt der Zustand', async () => {
    table([{ id: 'free', enabled: 0, enabled_by: 'user' }]);
    await loadSources();
    rpc.mockImplementation(rpcMock({ 'repo.upsert': () => { throw new CoreError({ code: 'io', message: 'Datenbank gesperrt' }); } }));
    await expect(resetSourceChoice('free')).rejects.toThrow('Datenbank gesperrt');
    expect([enabled('free'), by('free')]).toEqual([false, 'user']);
  });
});

describe('Fehlerarten', () => {
  it.each([
    ['network', undefined, 'offline'],
    ['timeout', undefined, 'timeout'],
    ['http_status', { status: 500, body: '<html><body>Error</body></html>' }, 'http'],
    ['http_status', { status: 403, body: '{"message":"Invalid API key"}' }, 'http'],
    ['http_status', { status: 400, body: '<html><title>Enodia Verification</title></html>' }, 'blocked'],
    ['http_status', { status: 403, body: '<!DOCTYPE html><title>Just a moment...</title>' }, 'blocked'],
    ['rate_limited', { status: 429, headers: { 'retry-after': '60' } }, 'rate_limited'],
    ['missing_secret', undefined, 'missing_secret'],
    ['invalid', { excerpt: '<!DOCTYPE html><title>Just a moment...</title>' }, 'blocked'],
    ['invalid', { excerpt: '<html><h1>Wartung</h1></html>' }, 'bad_payload'],
  ])('%s %j wird %s', async (code, detail, kind) => {
    fails(code, detail);
    expect(await kindOf(fetchSource('free', json))).toBe(kind);
  });
  it('unterscheidet leere Liste und unbrauchbare Antwort', async () => {
    core({ 'net.fetch': () => netResponse({ items: [] }) });
    expect((await fetchSource('free', json)).data).toEqual([]);
    core({ 'net.fetch': () => netResponse({ error: 'x' }) });
    expect(await kindOf(fetchSource('free', json))).toBe('bad_payload');
    core({ 'net.fetch': () => netResponse(null) });
    expect(await kindOf(fetchSource('free', json))).toBe('bad_payload');
  });
  it('wartet nach 429, ohne erneut anzufragen', async () => {
    fails('rate_limited', { status: 429, headers: { 'retry-after': '60' } });
    await kindOf(fetchSource('free', json));
    expect(await kindOf(fetchSource('free', json))).toBe('rate_limited');
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(1);
  });
});

describe('Sperrseiten trotz HTTP 200', () => {
  it.each([
    ['<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>', 'blocked'],
    ['<html><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></html>', 'blocked'],
    ['<html><title>Wetter</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>', 'bad_payload'],
    ['<?xml version="1.0"?><!DOCTYPE html><html><h1>Access Denied</h1></html>', 'blocked'],
    ['<html><title>Wartungsarbeiten</title></html>', 'bad_payload'],
    ['{"error":"nope"}', 'bad_payload'],
    ['', 'bad_payload'],
  ])('%s', async (body, kind) => {
    core({ 'net.fetch': () => netResponse(body) });
    expect(await kindOf(fetchSource('free', xml))).toBe(kind);
  });
  it('hält einen Feed nicht für gesperrt, weil eine Meldung von Captchas handelt', () => {
    expect(inspectPage('<?xml version="1.0"?><rss><item><title>Captcha: Just a moment</title></item></rss>')).toBeNull();
  });
  // Befund N5: dieselben Fälle prüft der Kern (net.rs, `pages_shared_with_the_frontend`)
  const pages: { name: string; body: string; headers: Record<string, string>; expect: 'blocked' | 'html' | null }[] =
    JSON.parse(readFileSync('crates/gotham-core/tests/fixtures/pages.json', 'utf8'));
  it.each(pages.map((p) => [p.name, p] as const))('unterscheidet wie der Kern: %s', (_, p) => {
    expect(inspectPage(p.body, p.headers)).toBe(p.expect);
  });
  it('führt dieselben Muster wie der Kern', () => {
    const rust = readFileSync('crates/gotham-core/src/net.rs', 'utf8');
    const pattern = (name: string) => {
      const m = new RegExp(`static ${name}: LazyLock<Regex> = LazyLock::new\\(\\|\\| \\{\\s*Regex::new\\(r#?"\\(\\?i\\)(.*?)"#?\\)\\.unwrap\\(\\)`, 's').exec(rust);
      expect(m, `${name} in net.rs nicht gefunden`).not.toBeNull();
      // Wortgrenzen sind im Kern ausdrücklich die von ASCII, wie in JavaScript
      return m![1].replaceAll('(?-u:\\b)', '\\b');
    };
    expect(pages.length).toBeGreaterThan(24);
    expect(PAGE_PATTERNS.challenge.replaceAll('\\/', '/')).toBe(pattern('CHALLENGE_RE'));
    expect(PAGE_PATTERNS.blockTitle.replaceAll('\\/', '/')).toBe(pattern('BLOCK_TITLE_RE'));
  });
  it('erkennt HTML in Binärantworten', async () => {
    core({ 'net.fetch': () => netResponse(btoa('<!DOCTYPE html><title>Attention Required!</title>')) });
    expect(await kindOf(fetchSource('free', { ...xml, expect: 'bytes' }))).toBe('blocked');
  });
  it('umgeht eine zwischengespeicherte Fehlerseite mit genau einem echten Abruf', async () => {
    core({ 'net.fetch': (r) => (r.cacheTtlSec ? netResponse('<html><title>Wartung</title></html>', { fromCache: true }) : netResponse('<rss/>')) });
    expect((await fetchSource('free', xml)).data).toBe('<rss/>');
  });
});

describe('Prüfung im Kern (Befunde 6 bis 8)', () => {
  it('gibt die Erwartung an den Kern weiter, damit dieser Sperrseiten weder speichert noch als Erfolg bucht', async () => {
    const seen: unknown[] = [];
    core({ 'net.fetch': (r) => { seen.push(r.expect); return netResponse(r.responseType === 'json' ? { items: [] } : r.responseType === 'base64' ? btoa('x') : '<rss/>'); } });
    await fetchSource('free', xml);
    await fetchSource('free', json);
    await fetchSource('free', { ...xml, url: 'https://example.org/bild', expect: 'bytes' });
    expect(seen).toEqual(['xml', 'json', 'bytes']);
  });
  it.each([
    ['blocked', { status: 200, reason: 'challenge' }, 'blocked'],
    ['invalid', { status: 200, reason: 'html', excerpt: '<html><title>Wartungsarbeiten</title></html>' }, 'bad_payload'],
    ['invalid', { status: 200, reason: 'html', excerpt: '<html><title>Access Denied</title></html>' }, 'blocked'],
    ['invalid', { status: 200, reason: 'empty', excerpt: '' }, 'bad_payload'],
    ['invalid', { reason: 'json', excerpt: '{"a":' }, 'bad_payload'],
    ['invalid', { status: 200, reason: 'xml', excerpt: 'Too many requests' }, 'bad_payload'],
    ['invalid', { status: 200, reason: 'csv', excerpt: '{"error":"quota"}' }, 'bad_payload'],
    ['invalid', { status: 200, reason: 'image', excerpt: 'Too many requests' }, 'bad_payload'],
  ])('übersetzt %s %j in %s', async (code, detail, kind) => {
    fails(code, detail);
    expect(await kindOf(fetchSource('free', json))).toBe(kind);
  });
  it.each([['xml', 'kein XML'], ['csv', 'kein CSV'], ['image', 'kein Bild'], ['json', 'kein gültiges JSON'], ['html', 'HTML-Seite']])(
    'nennt den Grund, wenn der Kern eine Antwort als %s ablehnt (Befund N4)', async (reason, text) => {
      fails('invalid', { status: 200, reason, excerpt: 'Too many requests' });
      await expect(fetchSource('free', json)).rejects.toThrow(text);
    });
  it('nennt bei veralteten Daten den Grund und merkt ihn an der Quelle', async () => {
    core({ 'net.fetch': () => netResponse({ items: [1] }, { fromCache: true, stale: true, fetchedAt: 1000, staleReason: { code: 'http_status', status: 503, message: 'x answered HTTP 503' } }) });
    const r = await fetchSource('free', json);
    expect(r).toMatchObject({ stale: true, fetchedAt: 1000, staleReason: { kind: 'http', status: 503 } });
    expect(r.staleReason?.message).toContain('503');
    expect(useSources.getState().byId.free).toMatchObject({ lastStale: true, lastKind: 'http', lastOkAt: null });
    expect(useSources.getState().byId.free.lastErrAt).toBeGreaterThan(0);
    expect(useSources.getState().byId.free.lastError).toContain('503');
    core({ 'net.fetch': () => netResponse({ items: [1] }, { fromCache: true, stale: true, fetchedAt: 1000, staleReason: { code: 'blocked', status: 200, message: 'block page' } }) });
    expect((await fetchSource('free', json)).staleReason?.kind).toBe('blocked');
    core({ 'net.fetch': () => netResponse({ items: [1] }) });
    const fresh = await fetchSource('free', { ...json, url: 'https://example.org/neu' });
    expect(fresh.staleReason).toBeUndefined();
    expect(useSources.getState().byId.free).toMatchObject({ lastStale: false, lastKind: null, lastError: null });
  });
  it('reicht Weiterleitungen durch, damit eine Anmeldeseite nicht als Fund gilt', async () => {
    core({ 'net.fetch': () => netResponse('<rss/>', { redirected: true, finalUrl: 'https://example.org/login' }) });
    const meta = vi.fn((b: string, _info: { finalUrl: string; redirected: boolean }) => b);
    const r = await fetchSource('free', { ...xml, validate: meta });
    expect(r).toMatchObject({ redirected: true, finalUrl: 'https://example.org/login' });
    expect(meta.mock.calls[0][1]).toMatchObject({ redirected: true, finalUrl: 'https://example.org/login' });
  });
});

describe('Frische', () => {
  it('gibt abgelaufene Treffer nie als frisch aus', async () => {
    core({ 'net.fetch': () => netResponse({ items: [1] }, { fromCache: true, stale: true, fetchedAt: 1000 }) });
    expect(await fetchSource('free', json)).toMatchObject({ stale: true, fetchedAt: 1000 });
    expect(useSources.getState().byId.free.lastStale).toBe(true);
    core({ 'net.fetch': () => netResponse({ items: [1] }, { fromCache: true, stale: false, fetchedAt: Date.now() - 3_600_000 }) });
    expect((await fetchSource('free', json)).stale).toBe(true);
  });
  it('teilt gleichzeitige gleiche Anfragen und bricht einzeln ab', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    core({ 'net.fetch': async () => { await gate; return netResponse({ items: [7] }); } });
    await loadSources();
    const ctrl = new AbortController();
    const a = fetchSource('free', { ...json, signal: ctrl.signal });
    const b = fetchSource('free', json);
    await Promise.resolve();
    ctrl.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    release();
    expect((await b).data).toEqual([7]);
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(1);
  });
});

describe('Kontingent', () => {
  it('zählt selbst, bis echte Header kommen', () => {
    const t = Date.UTC(2026, 11, 17, 12);
    noteRequest('limited', {}, t);
    expect(getQuota('limited', t)).toMatchObject({ limit: 500, used: 1, remaining: 499, resetsAt: Date.UTC(2026, 11, 18) });
    noteRequest('limited', { 'x-ratelimit-limit': '1000, 1000;w=86400', 'x-ratelimit-remaining': '940', 'x-ratelimit-reset': '3600' }, t);
    expect(getQuota('limited', t)).toMatchObject({ limit: 1000, used: 60, remaining: 940, resetsAt: t + 3_600_000 });
  });
  it('berechnet die Laufzeit: 500 Abrufe bei 90 s sind 12,5 Stunden', () => {
    expect(getQuota('limited').runtimeLeftSec(90)).toBe(12.5 * 3600);
    expect(getQuota('free').runtimeLeftSec(90)).toBeNull();
  });
  it('verwechselt Minutenlimits nicht mit dem Tageskontingent', () => {
    noteRequest('limited', { 'x-ratelimit-limit': '10, 10;w=60', 'x-ratelimit-remaining': '9' });
    expect(getQuota('limited')).toMatchObject({ limit: 500, remaining: 499 });
  });
  it('beginnt am nächsten UTC-Tag neu', () => {
    const t = Date.UTC(2026, 11, 17, 23, 59);
    noteRequest('limited', {}, t);
    expect(getQuota('limited', t + 120_000).used).toBe(0);
  });
  it('fragt bei verbrauchtem Kontingent nicht mehr an; Cache-Treffer zählen nicht', async () => {
    core({ 'net.fetch': () => netResponse({ items: [] }, { fromCache: true }) });
    await fetchSource('limited', json);
    expect(getQuota('limited').used).toBe(0);
    noteRequest('limited', { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '0' });
    rpc.mockClear();
    expect(await kindOf(fetchSource('limited', json))).toBe('quota');
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('Ereignisbus', () => {
  it('hält Aufträge, bis das Modul geladen ist, und isoliert Fehler', async () => {
    const got: string[] = [];
    bus.emit('ai:ask', { prompt: 'Frage' });
    const off = bus.on('ai:ask', (p) => got.push(p.prompt));
    await Promise.resolve();
    expect(got).toEqual(['Frage']);
    const offBad = bus.on('ai:ask', () => { throw new Error('defekt'); });
    const offNext = bus.on('ai:ask', (p) => got.push(`2:${p.prompt}`));
    bus.emit('ai:ask', { prompt: 'B' });
    expect(got).toEqual(['Frage', 'B', '2:B']);
    off(); offBad(); offNext();
  });
});
