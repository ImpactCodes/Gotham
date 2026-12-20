/**
 * Live-TV und Webcams: AK 8 (Webcam-Standorte auf der Karte), AK 9 (Kamerabild öffnen, Testbild), AK 10 (Objekterkennung auf
 * einem Testbild, lokal im Browser), AK 11 nur mit lokalem Test-HLS. Fremde Streams, Bilder und YouTube lädt der Browser nie:
 * Die Umleitung liefert `tests/e2e/fixtures/hls` (beschriftet „TESTVIDEO“), `testbild-800x600.jpg` und einen YouTube-Platzhalter.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { core } from './support/core.ts';
import { ROOT, SAMPLES } from './support/env.ts';
import { expect, test, type GothamApp } from './support/fixtures.ts';
import { chipCount, jumpTo, mapReady, toScreen, toggleLayer } from './support/map.ts';

const stage = (app: GothamApp) => app.page.locator('.tv-stage').first();
const deck = (app: GothamApp) => app.page.locator('.tv-deck').first();
const video = (app: GothamApp) => app.page.locator('.tv-stage video').first();
const tvTab = (app: GothamApp, id: string) => app.page.locator(`.tv-strip [role=tab][data-id="${id}"]`).first();
const videoState = (app: GothamApp) => video(app).evaluate((v: HTMLVideoElement) => ({ muted: v.muted, paused: v.paused, time: v.currentTime, height: v.videoHeight, src: v.getAttribute('src') }));

const TFL = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'tfl_jamcams.json'), 'utf8')) as { id: string; commonName: string; lat: number; lon: number }[];
const tflId = (raw: string) => `tfl-${raw.replace(/^JamCams_/, '')}`;

async function dashboardTv(app: GothamApp) {
  await app.open();
  await expect(stage(app), 'Live-TV im Dashboard').toBeVisible();
  await expect(stage(app), 'erster Sender spielt (lokales Testvideo)').toHaveAttribute('data-tv-state', 'playing', { timeout: 60_000 });
}

test.describe('Live-TV', () => {
  test('AK 11 (Testvideo): Start stumm, Bild läuft, Senderwechsel spielt den neuen Sender', async ({ app, page, harness }) => {
    await dashboardTv(app);
    const first = await deck(app).getAttribute('data-tv-channel');
    let v = await videoState(app);
    expect(v.muted, 'Start ist stumm').toBe(true);
    expect(v.paused, 'Video läuft').toBe(false);
    expect([240, 360], 'Bild aus dem lokalen Test-HLS').toContain(v.height);
    await expect.poll(async () => (await videoState(app)).time, { message: 'Wiedergabezeit steigt' }).toBeGreaterThan(v.time + 0.5);
    await expect(page.locator('[data-tv=status]'), 'Kopfzeile zeigt LIVE mit Bildhöhe').toContainText(/Live\s*·\s*\d+p/i);

    await page.locator('[data-tv=mute]').click();
    expect((await videoState(app)).muted, 'Ton lässt sich einschalten').toBe(false);
    await page.locator('[data-tv=mute]').click();
    expect((await videoState(app)).muted, 'und wieder stumm').toBe(true);

    const streams = () => harness.external.filter((e) => e.answer.startsWith('hls/')).map((e) => new URL(e.url).host);
    const before = new Set(streams());
    await tvTab(app, 'tagesschau24').click();
    await expect(deck(app), 'Senderwechsel per Reiter').toHaveAttribute('data-tv-channel', 'tagesschau24');
    expect(first).not.toBe('tagesschau24');
    await expect(stage(app), 'neuer Sender spielt').toHaveAttribute('data-tv-state', 'playing', { timeout: 60_000 });
    v = await videoState(app);
    expect(v.muted, 'nach dem Wechsel weiterhin stumm').toBe(true);
    expect([...new Set(streams())].filter((h) => !before.has(h)).length, 'Stream kommt vom Host des neuen Senders (umgeleitet auf das Testvideo)').toBeGreaterThan(0);
    await app.mouseAway();
    await app.evidence('tv-testvideo');
  });

  test('Externer Sender als Verweis, YouTube erst nach Zustimmung', async ({ app, page }) => {
    await dashboardTv(app);
    await tvTab(app, 'phoenix').click();
    await expect(stage(app), 'externer Sender: nur Verweis').toHaveAttribute('data-tv-state', 'external');
    await expect(page.locator('.tv-stage video, .tv-stage iframe'), 'kein Player für externe Sender').toHaveCount(0);
    await page.locator('.tv-info').getByRole('button', { name: 'Beim Sender öffnen' }).click();
    await expect.poll(() => app.opened(), { message: 'Verweis öffnet die Seite des Senders' }).toEqual([expect.stringMatching(/phoenix\.de/)]);

    await tvTab(app, 'welt').click();
    await expect(stage(app), 'YouTube-Sender verlangt zuerst die Zustimmung').toHaveAttribute('data-tv-state', 'consent');
    await expect(page.locator('.tv-stage iframe'), 'vor der Zustimmung kein eingebetteter Player').toHaveCount(0);
    expect(app.h.external.filter((e) => /youtube/.test(e.url)), 'vor der Zustimmung keine Verbindung zu YouTube').toEqual([]);
    await page.locator('.tv-info').getByRole('button', { name: 'Zustimmen und abspielen' }).click();
    const frame = page.locator('.tv-stage iframe');
    await expect(frame, 'nach der Zustimmung lädt der offizielle Player').toHaveAttribute('src', /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//);
    await expect(frame, 'Player startet stumm').toHaveAttribute('src', /mute=1/);
    await expect(stage(app), 'Player meldet „spielt“ (Platzhalter des Tests)').toHaveAttribute('data-tv-state', 'playing', { timeout: 30_000 });
    await expect.poll(() => core('settings.get', { key: 'privacy.embedConsent' }).then((c: any) => c?.youtube ?? null), { message: 'Zustimmung ist im Kern gespeichert' }).toBe(true);
  });

  test('Abbruch des Streams zeigt „Getrennt“ mit Versuchszähler und verbindet wieder; unsichtbarer Player hält an', async ({ app, page, harness }) => {
    await dashboardTv(app);
    harness.switches.hlsDown = true;
    await expect(stage(app), 'Abbruch: Zustand „getrennt“ oder „abgelehnt“').toHaveAttribute('data-tv-state', /^(reconnecting|refused)$/, { timeout: 90_000 });
    await expect(page.locator('[data-tv=status]'), 'Kopfzeile sagt GETRENNT').toContainText(/Getrennt|Abgelehnt/i);
    await expect(page.locator('.tv-info .tv-progress'), 'Versuchszähler sichtbar').toContainText(/Versuch \d+/);
    await app.mouseAway();
    await app.evidence('tv-getrennt');
    harness.switches.hlsDown = false;
    await expect(stage(app), 'verbindet sich selbst wieder').toHaveAttribute('data-tv-state', 'playing', { timeout: 90_000 });

    await app.area('map').getByRole('button', { name: 'Maximieren' }).click();
    await expect(stage(app), 'neben maximierter Karte: angehalten').toHaveAttribute('data-tv-state', 'hidden', { timeout: 15_000 });
    await expect.poll(() => videoState(app).then((v) => v.paused && !v.src), { message: 'Video angehalten und Stream freigegeben' }).toBe(true);
    // Ein angehaltenes Video ohne Quelle läuft nicht weiter: nach weiteren gezeichneten Bildern ist die Wiedergabezeit gleich
    const t = (await videoState(app)).time;
    await page.evaluate(() => new Promise<void>((r) => { let n = 0; const step = () => (++n >= 20 ? r() : requestAnimationFrame(step)); requestAnimationFrame(step); }));
    expect((await videoState(app)).time, 'Zeit steht').toBe(t);
    await app.area('map').getByRole('button', { name: 'Verkleinern' }).click();
    await expect(stage(app), 'wieder sichtbar: spielt weiter').toHaveAttribute('data-tv-state', 'playing', { timeout: 60_000 });
  });
});

test.describe('Webcams', () => {
  test('AK 9 (Testbild): Kamera aus dem Panel öffnet ein Fenster mit dem Bild und den Angaben aus 08.4', async ({ app, page, harness }) => {
    await app.open();
    const panel = app.area('webcams');
    await panel.locator('.cam-strip [role=tab]', { hasText: 'Europa' }).click();
    await panel.getByRole('combobox', { name: /^Stadt:/ }).click();
    await page.getByRole('option', { name: /^London/ }).click();
    const cam = TFL[1];
    const tile = panel.locator(`.cam-tile[data-cam="${tflId(cam.id)}"]`);
    await expect(tile, 'TfL-Kamera aus der Probe im Raster').toBeVisible();
    await expect.poll(() => tile.locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth).catch(() => 0), { message: 'Kachel zeigt das Testbild' }).toBe(800);
    await tile.click();
    const win = page.locator(`[data-cam-window="${tflId(cam.id)}"]`);
    await expect(win, 'Kamerafenster öffnet').toBeVisible();
    await expect(page.locator('.ui-window').filter({ has: win }).locator('h2'), 'Titel ist der Kameraname').toContainText(cam.commonName);
    await expect.poll(() => win.locator('img').first().evaluate((i: HTMLImageElement) => (i.complete ? `${i.naturalWidth}x${i.naturalHeight}` : '')).catch(() => ''), { message: 'Fenster zeigt das Testbild 800 × 600' }).toBe('800x600');
    for (const label of ['Ort', 'Betreiber', 'Ortszeit', 'UTC', 'Aufnahme laut Anbieter', 'In der App geladen', 'Auflösung', 'Art', 'Verbindung']) {
      await expect(win.locator('dt', { hasText: label }).first(), `Angabe „${label}“ vorhanden`).toBeVisible();
    }
    await expect(win, 'Betreiber laut Probe').toContainText('Transport for London');
    expect(harness.external.some((e) => e.url.includes(cam.id.replace(/^JamCams_/, '')) && e.answer === 'testbild'), 'Bild kam aus der Testdatei, nicht aus dem Netz').toBe(true);
    await app.evidence('kamerafenster-testbild');
  });

  test('AK 8: Webcam-Standorte aus der Probe erscheinen auf der Karte und öffnen ihr Kamerafenster', async ({ app, page }) => {
    await app.open();
    await app.nav('WORLD MAP');
    await mapReady(app);
    await expect.poll(() => app.evalApp(({ runtime }) => runtime.getLayer('webcams').status), { message: 'Ebene Webcams (Grundauswahl) geladen' }).toBe('ok');
    const base = await chipCount(app, 'webcams');
    expect(base?.total ?? 0, 'Grundauswahl öffentlicher Webcams liegt mit Standort auf der Karte').toBeGreaterThan(0);
    expect(await app.evalApp(({ engine }) => engine.state.getState().layers.webcams?.drawn ?? 0), 'Webcams sind gezeichnet').toBeGreaterThan(0);
    // Londoner Verkehrskameras (TfL) aus der Probe: eigene Ebene
    await toggleLayer(app, 'webcams-london', 'london');
    await expect.poll(() => app.evalApp(({ runtime }) => runtime.getLayer('webcams-london').status), { message: 'Ebene London lädt aus der Probe' }).toBe('ok');
    await expect.poll(() => chipCount(app, 'webcams-london').then((c) => c?.total), { message: 'Ebene London führt die Kameras der Probe' }).toBe(TFL.length);
    await jumpTo(app, [-0.005, 51.57], 11);
    const found: string[] = [];
    for (const cam of TFL) {
      const p = await toScreen(app, [cam.lon, cam.lat]);
      const hits = await app.evalApp(({ engine }, p) => {
        const r = engine.map.getContainer().getBoundingClientRect();
        return engine.hitsAt({ x: p.x - r.left, y: p.y - r.top }, 10).map((h: any) => h.item?.id ?? h.kind);
      }, p);
      if (hits.some((id: string) => id.includes(tflId(cam.id)))) found.push(cam.commonName);
    }
    expect(found, 'beide TfL-Kameras der Probe liegen als Marker an ihrer Position').toEqual(TFL.map((c) => c.commonName));
    const p = await toScreen(app, [TFL[0].lon, TFL[0].lat]);
    await page.mouse.click(p.x, p.y);
    await expect(page.locator(`[data-cam-window="${tflId(TFL[0].id)}"]`), 'Klick auf den Marker öffnet das Kamerafenster').toBeVisible();
    await app.mouseAway();
    await app.evidence('karte-webcams-proben');
  });

  test('AK 10 (Testbild): lokale Objekterkennung zeichnet Rahmen mit Klasse und Konfidenz', async ({ app, page, harness }) => {
    test.slow();
    // Testquelle: Ausschnitt der Referenz (assets/reference/worldmonitor.png) mit einer Person im TV-Bild, zur Laufzeit erzeugt
    const crop = await sharp(path.join(ROOT, 'assets', 'reference', 'worldmonitor.png')).extract({ left: 1254, top: 208, width: 552, height: 308 }).resize(1280, 720, { fit: 'fill' }).jpeg({ quality: 90 }).toBuffer();
    const cam = TFL[1];
    harness.images.set(`${cam.id.replace(/^JamCams_/, '')}.jpg`, crop);
    await app.open();
    await page.evaluate(`import('/src/modules/webcams/state.ts').then((m) => m.openCamera(${JSON.stringify(tflId(cam.id))}))`);
    const win = page.locator(`[data-cam-window="${tflId(cam.id)}"]`);
    await expect.poll(() => win.locator('img').first().evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0)).catch(() => 0), { message: 'Testbild geladen' }).toBe(1280);
    const cv = win.locator('[data-cam=cv]');
    await expect(cv, 'Erkennung ist für die freigegebene Quelle verfügbar').toBeEnabled();
    const t0 = Date.now();
    await cv.click();
    const box = win.locator('.cv-box[data-cv-box="person"]').first();
    await expect(box, 'Rahmen um die Person im Testbild').toBeVisible({ timeout: 90_000 });
    await expect(box.locator('.cv-tag'), 'Rahmen trägt Klasse und Konfidenz').toHaveText(/^PERSON · \d{1,3}\s%$/);
    test.info().annotations.push({ type: 'Erkennung', description: `erster Rahmen nach ${Date.now() - t0} ms` });
    await expect(win.locator('.cv-overlay'), 'Erkennung meldet ein Ergebnis').toHaveAttribute('data-cv-state', 'ok');
    expect(harness.external.filter((e) => e.method !== 'GET'), 'keine Bilddaten nach außen (kein Upload an fremde Hosts)').toEqual([]);
    expect(harness.rpc.filter((c) => c.startsWith('ai.')), 'Erkennung läuft lokal, ohne KI-Dienst').toEqual([]);
    await app.evidence('erkennung-testbild');
  });

  test('Kamerawand: Layout wählen, Plätze belegen, Ansicht speichern und nach dem Neuladen wiederherstellen', async ({ app, page }) => {
    await app.open();
    await app.nav('LIVE CAMERAS');
    const layout = page.getByRole('radiogroup', { name: 'Anzahl der Kameras' });
    await layout.getByRole('radio', { name: '4', exact: true }).click();
    await expect(page.locator('.cams-view [data-cam-wall]'), 'Wand mit vier Plätzen').toHaveAttribute('data-cam-wall', '4');
    await expect(page.locator('.cams-view [data-wall-slot]'), 'vier Plätze').toHaveCount(4);
    const picked: string[] = [];
    for (const slot of [0, 1]) {
      await page.locator(`.cams-view [data-wall-slot="${slot}"] .cam-cell-add`).click();
      const option = page.getByRole('listbox', { name: 'Kameras' }).getByRole('option').first();
      await expect(option, 'Auswahlliste bietet Kameras an').toBeVisible();
      await option.click();
      await expect(page.locator(`.cams-view [data-wall-slot="${slot}"][data-cam]`), `Platz ${slot + 1} belegt`).toHaveCount(1);
      picked.push((await page.locator(`.cams-view [data-wall-slot="${slot}"]`).getAttribute('data-cam'))!);
    }
    await page.locator('.cams-view [data-cam=wall-save]').click();
    const dialog = page.getByRole('dialog', { name: 'Kameraansicht speichern' });
    await dialog.getByRole('textbox').fill('T1 Wand Nord');
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect.poll(async () => (await core<{ name: string }[]>('repo.list', { table: 'camera_walls' })).map((w) => w.name), { message: 'Ansicht liegt im Kern' }).toContain('T1 Wand Nord');

    await layout.getByRole('radio', { name: '9', exact: true }).click();
    await expect(page.locator('.cams-view [data-cam-wall]')).toHaveAttribute('data-cam-wall', '9');
    await app.reload();
    await app.nav('LIVE CAMERAS');
    const select = page.getByRole('combobox', { name: /^Gespeicherte Kameraansicht:/ });
    await select.click();
    await page.getByRole('option', { name: 'T1 Wand Nord' }).click();
    await expect(page.locator('.cams-view [data-cam-wall]'), 'gespeicherte Ansicht stellt vier Plätze her').toHaveAttribute('data-cam-wall', '4');
    for (const [slot, id] of picked.entries()) {
      await expect(page.locator(`.cams-view [data-wall-slot="${slot}"]`), `Platz ${slot + 1} wieder mit derselben Kamera`).toHaveAttribute('data-cam', id);
    }
  });
});
