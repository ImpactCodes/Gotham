/**
 * Nachrichten (AK 12 mit Proben, ausdrücklich nicht live): Die 16 Feed-Proben vom 17.12.2026 laufen über den echten Abrufweg
 * der Oberfläche (net.fetch → Umleitung), den Parser, die Gruppierung und `news.upsert_many` im echten Kern in beide Laufbänder
 * und den Intelligence Feed. Alle übrigen Feeds scheitern wie ohne Netz. Dazu: keine Dubletten, Pause bei Mouseover,
 * Original per Klick, Feedfehler gegenüber „keine Meldungen“, Newsroom mit Lage, Archiv und Feeds.
 */
import fs from 'node:fs';
import path from 'node:path';
import { core } from './support/core.ts';
import { ROOT, SAMPLES } from './support/env.ts';
import { expect, test, type GothamApp } from './support/fixtures.ts';
import { FEED_SAMPLES, networkError, sampleFor } from './support/net-samples.ts';

interface Row { id: string; feed_id: string; url: string; title: string; scope: string; cluster_id: string | null }
const FEEDS: { id: string; url: string }[] = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'modules', 'news', 'logic', 'feeds.data.json'), 'utf8'));
const feedUrl = new Map(FEEDS.map((f) => [f.id, f.url]));

const ticker = (app: GothamApp, scope: 'de' | 'world') => app.page.locator(`.sh-ticker.is-ticker-${scope}`);
/** Meldungen eines Bandes ohne die Kopie für den Endlosumlauf */
const ticks = (app: GothamApp, scope: 'de' | 'world') => ticker(app, scope).locator('.nw-ticker-seq:not([aria-hidden]) .nw-tick');
const offset = (app: GothamApp, scope: 'de' | 'world') => ticker(app, scope).locator('.nw-ticker-track').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
const articles = () => core<Row[]>('repo.list', { table: 'news_articles', limit: 5000 });
const groups = (rows: Row[], scope: string) => new Set(rows.filter((r) => r.scope === scope).map((r) => r.cluster_id ?? r.id));
const clearNews = () => core('repo.delete_where', { table: 'news_articles', where: [['id', 'notnull']] });

/** Wartet, bis alle Feeds einmal abgerufen sind (Proben und Netzfehler) und die Bänder gefüllt sind. */
async function newsLoaded(app: GothamApp) {
  await expect(ticks(app, 'de').first(), 'Deutschland-Band zeigt Meldungen').toBeVisible({ timeout: 90_000 });
  await expect(ticks(app, 'world').first(), 'Welt-Band zeigt Meldungen').toBeVisible({ timeout: 90_000 });
  await expect.poll(() => app.h.net.filter((n) => n.sourceId?.startsWith('news-')).length, { message: 'alle Feeds einmal abgerufen', timeout: 120_000 }).toBeGreaterThanOrEqual(FEEDS.length);
  await expect(app.page.locator('.nw-feed-foot'), 'Feed meldet den Stand aller Feeds').toContainText(/von \d+ gestört|gestört/i, { timeout: 60_000 });
}

test.describe('Nachrichten', () => {
  test('AK 12 (Proben): Feeds laufen über Abruf, Parser, Gruppierung und Kern in beide Laufbänder und den Feed, ohne Dublette', async ({ app, page }) => {
    await clearNews();
    await app.open();
    await newsLoaded(app);
    await expect.poll(async () => (await articles()).length, { message: 'Meldungen liegen im Kern' }).toBeGreaterThan(0);
    // nach dem letzten Abruf kurz ruhen lassen: Die Bänder lesen gesammelt nach
    await expect.poll(async () => {
      const rows = await articles();
      const de = await ticks(app, 'de').count();
      const world = await ticks(app, 'world').count();
      return de === Math.min(40, groups(rows, 'DE').size) && world === Math.min(40, groups(rows, 'WORLD').size);
    }, { message: 'jedes Band zeigt jede Meldungsgruppe seines Bereichs genau einmal (höchstens 40)', timeout: 30_000 }).toBe(true);

    const rows = await articles();
    // Herkunft: Jede gespeicherte Meldung stammt aus einer Probe, ihre Adresse steht in der Probe ihres Feeds
    const foreign = rows.filter((r) => {
      const url = feedUrl.get(r.feed_id);
      const rule = url ? sampleFor(url) : undefined;
      if (!rule) return true;
      const text = fs.readFileSync(path.join(SAMPLES, rule.file), 'utf8');
      const u = new URL(r.url);
      return !text.includes(`${u.host}${u.pathname}`.replace(/\/$/, ''));
    });
    expect(foreign.map((r) => `${r.feed_id}: ${r.url}`), 'jede Meldung im Kern stammt aus der Probe ihres Feeds').toEqual([]);
    const feedsWithItems = new Set(rows.map((r) => r.feed_id));
    expect(feedsWithItems.size, 'Meldungen aus mehreren Proben-Feeds').toBeGreaterThan(5);
    expect(feedsWithItems.size).toBeLessThanOrEqual(FEED_SAMPLES.length);

    for (const scope of ['de', 'world'] as const) {
      const ids = await ticks(app, scope).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id!));
      const titles = await ticks(app, scope).locator('.nw-tick-title').allTextContents();
      const want = groups(rows, scope === 'de' ? 'DE' : 'WORLD');
      expect(new Set(ids).size, `${scope}: keine doppelte Meldung (Kennung)`).toBe(ids.length);
      expect(new Set(titles.map((x) => x.trim().toLowerCase())).size, `${scope}: keine doppelte Überschrift`).toBe(titles.length);
      expect(ids.filter((id) => !want.has(id)), `${scope}: jede Meldung im Band ist eine Gruppe aus dem Kern`).toEqual([]);
      for (const part of ['.nw-when', '.nw-src', '.nw-cat', '.nw-tick-title']) {
        expect(await ticks(app, scope).locator(part).count(), `${scope}: jede Meldung hat ${part}`).toBe(ids.length);
      }
    }
    // Intelligence Feed: Artikel und Redaktionen wie im Kern
    const foot = page.locator('.nw-feed-foot');
    const publishers = new Set((await core<{ publisher: string }[]>('repo.list', { table: 'news_articles', limit: 5000 })).map((r) => r.publisher));
    await expect(foot, 'Feed zählt die Artikel des Kerns').toContainText(`${rows.length} Artikel`);
    await expect(foot, 'Feed zählt die Redaktionen des Kerns').toContainText(`${publishers.size} Redaktion`);
    await expect(page.locator('.nw-feed [data-report]').first(), 'Feed listet Meldungen').toBeVisible();
    await expect(foot, `Feed nennt die gestörten Feeds (${FEEDS.length - FEED_SAMPLES.length} ohne Probe)`).toContainText(`${FEEDS.length - FEED_SAMPLES.length} von ${FEEDS.length} gestört`);
    await app.mouseAway();
    await app.evidence('dashboard-proben');
  });

  test('Laufband hält bei Mouseover an, das andere läuft weiter; Klick öffnet das Original', async ({ app, page, context }) => {
    await app.open();
    await expect(ticks(app, 'de').first(), 'Deutschland-Band zeigt Meldungen').toBeVisible({ timeout: 90_000 });
    await expect(ticks(app, 'world').first(), 'Welt-Band zeigt Meldungen').toBeVisible({ timeout: 90_000 });
    await app.mouseAway();
    const a0 = [await offset(app, 'de'), await offset(app, 'world')];
    await expect.poll(async () => a0[0] - (await offset(app, 'de')), { message: 'Deutschland-Band läuft', timeout: 10_000 }).toBeGreaterThan(20);
    await expect.poll(async () => a0[1] - (await offset(app, 'world')), { message: 'Welt-Band läuft', timeout: 10_000 }).toBeGreaterThan(20);

    const box = (await ticker(app, 'world').locator('.nw-ticker').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await expect(ticker(app, 'world').locator('.nw-ticker'), 'Mouseover hält das Welt-Band an').toHaveAttribute('data-state', 'paused');
    const b0 = [await offset(app, 'de'), await offset(app, 'world')];
    // Das Deutschland-Band dient als Uhr: Während es sich um mehr als 15 px bewegt, darf das Welt-Band nicht laufen
    await expect.poll(async () => b0[0] - (await offset(app, 'de')), { message: 'Deutschland-Band läuft unabhängig weiter', timeout: 10_000 }).toBeGreaterThan(15);
    expect(await offset(app, 'world'), 'Welt-Band steht unter dem Zeiger').toBe(b0[1]);
    await expect(page.locator('.nw-peek'), 'Vorschau nennt Abrufzeit').toContainText('Abgerufen');
    await app.mouseAway();
    await expect(ticker(app, 'world').locator('.nw-ticker'), 'nach dem Verlassen läuft es weiter').toHaveAttribute('data-state', 'running');

    // Klick auf eine Meldung im Deutschland-Band
    const de = (await ticker(app, 'de').locator('.nw-ticker').boundingBox())!;
    const at = { x: Math.round(de.x + de.width * 0.45), y: Math.round(de.y + de.height / 2) };
    await page.mouse.move(at.x, at.y);
    await expect(ticker(app, 'de').locator('.nw-ticker')).toHaveAttribute('data-state', 'paused');
    const id = await page.evaluate((p) => (document.elementFromPoint(p.x, p.y)?.closest('[data-id]') as HTMLElement | null)?.dataset.id, at);
    expect(id, 'unter dem Zeiger liegt eine Meldung').toBeTruthy();
    const urls = (await articles()).filter((r) => (r.cluster_id ?? r.id) === id).map((r) => r.url);
    const popup = context.waitForEvent('page');
    await page.mouse.click(at.x, at.y);
    await popup;
    await expect.poll(() => app.opened(), { message: 'Klick öffnet genau ein neues Fenster' }).toHaveLength(1);
    expect(urls, 'geöffnete Adresse ist das Original dieser Meldung').toContain((await app.opened())[0]);
  });

  test('Feedfehler und „keine Meldungen“ sind unterscheidbar', async ({ app, page, harness }) => {
    await clearNews();
    // 1) Kein Feed erreichbar
    harness.intercept = (cmd, args) => (cmd === 'net.fetch' && String(args.sourceId ?? '').startsWith('news-') ? networkError(args.url) : undefined);
    await app.open();
    for (const scope of ['de', 'world'] as const) {
      const state = ticker(app, scope).locator('.nw-ticker-state');
      await expect(state, `${scope}: Band meldet „Abruf fehlgeschlagen“`).toContainText('Abruf fehlgeschlagen', { timeout: 90_000 });
      await expect(state, `${scope}: Band nennt die Fehlerart`).toContainText('Keine Verbindung');
    }
    await expect(page.locator('.nw-feed-body'), 'Feed meldet den Fehler').toContainText('Abruf fehlgeschlagen');
    await expect(page.locator('.nw-feed-body'), 'Feed nennt, wie viele Feeds nicht erreichbar sind').toContainText(`${FEEDS.length} von ${FEEDS.length}`);
    await app.mouseAway();
    await app.evidence('nachrichten-feedfehler');

    // 2) Alle Feeds erreichbar, aber ohne Einträge (gültiges, leeres RSS als Testantwort)
    const EMPTY_RSS = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>leer</title><link>https://example.invalid/</link><description>Testantwort ohne Einträge</description></channel></rss>';
    harness.intercept = (cmd, args) => (cmd === 'net.fetch' && String(args.sourceId ?? '').startsWith('news-')
      ? { ok: true, result: { status: 200, headers: { 'content-type': 'application/rss+xml' }, body: EMPTY_RSS, fromCache: false, stale: false, fetchedAt: Date.now(), durationMs: 1, finalUrl: args.url, redirected: false } }
      : undefined);
    await app.reload();
    for (const scope of ['de', 'world'] as const) {
      const state = ticker(app, scope).locator('.nw-ticker-state');
      await expect(state, `${scope}: Band meldet „Keine Meldungen“`).toContainText('Keine Meldungen', { timeout: 90_000 });
      await expect(state, `${scope}: kein Fehler, wenn die Feeds leer sind`).not.toContainText('Abruf fehlgeschlagen');
      await expect(state, `${scope}: nennt die abgerufenen Feeds`).toContainText('Feeds abgerufen');
    }
    await expect(page.locator('.nw-feed-body'), 'Feed meldet „Keine Meldungen“').toContainText('Keine Meldungen');
  });

  test('Newsroom: Lage, Archiv mit Volltextsuche des Kerns, Feedzustände je Feed', async ({ app, page }) => {
    await app.open();
    await newsLoaded(app);
    await app.nav('NEWSROOM');
    const room = page.locator('.nw-room');
    await expect(room.locator('.nw-col').first(), 'Lage zeigt Spalten').toBeVisible();
    await expect(room.locator('.nw-col [data-report]').first(), 'Spalten enthalten Meldungen').toBeVisible();

    await room.getByRole('tab', { name: /Archiv/ }).click();
    const rows = await articles();
    // Suchwort: ein seltenes, langes Wort aus einem gespeicherten Titel
    const words = rows.flatMap((r) => r.title.split(/[^\p{L}]+/u)).filter((w) => w.length >= 9);
    const word = words.find((w) => rows.filter((r) => r.title.toLowerCase().includes(w.toLowerCase())).length === 1) ?? words[0];
    const hit = rows.find((r) => r.title.toLowerCase().includes(word.toLowerCase()))!;
    await page.locator('[data-archive] .ui-search input').fill(word);
    await page.locator('[data-archive] .ui-search input').press('Enter');
    await expect(page.locator('.nw-archive-table'), `Archivsuche „${word}“ findet die Meldung`).toContainText(hit.title.slice(0, 40));

    await room.getByRole('tab', { name: /Feeds/ }).click();
    const tally = (s: string) => page.locator(`[data-tally="${s}"] b`);
    await expect(tally('ok'), 'Feeds mit Probe: Abruf ok').toHaveText(String(FEED_SAMPLES.length));
    await expect(tally('error'), 'Feeds ohne Probe: Fehler').toHaveText(String(FEEDS.length - FEED_SAMPLES.length));
    await expect(page.locator('[data-feed-status]'), 'Fehlerart je Feed sichtbar').toContainText('Keine Verbindung');
    await app.mouseAway();
    await app.evidence('newsroom-feeds-proben');
  });
});
