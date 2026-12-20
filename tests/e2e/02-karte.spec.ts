/**
 * Karte: AK 4 (Deutschland beim Erststart), AK 5 (weltweit navigieren), AK 6 (Ebenen unabhängig), AK 7 (Zähler gegen die Probe),
 * AK 28 (defekte und gesperrte Ebenen), Objektfenster, Messen, Ausschnitte, PNG-Export, Modus ohne Netz.
 * Ebenendaten kommen aus den Proben in docs/research/samples (Erdbeben: usgs_all_day.json, Pegel: pegelonline_…json).
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { core } from './support/core.ts';
import { SAMPLES } from './support/env.ts';
import { expect, test, type GothamApp } from './support/fixtures.ts';
import {
  activeLayers, chip, chipCount, haversine, inBBox, jumpTo, layerStatus, mapIdle, mapReady, runtimeBBox, toScreen, toggleLayer, view, type LngLat,
} from './support/map.ts';

interface Quake { id: string; lon: number; lat: number; time: number; place: string }
const QUAKES: Quake[] = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'usgs_all_day.json'), 'utf8')).features
  .map((f: any) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], time: f.properties.time, place: f.properties.place }));
const GAUGES: { name: string; lon: number; lat: number }[] = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'pegelonline_stations_includeTimeseries.json'), 'utf8'))
  .filter((s: any) => Number.isFinite(s.longitude) && Number.isFinite(s.latitude))
  .map((s: any) => ({ name: s.shortname, lon: s.longitude, lat: s.latitude }));

const PRESET_MS: Record<string, number> = { '1H': 3600e3, '24H': 86400e3, '7D': 7 * 86400e3, Alle: Infinity };

async function openMap(app: GothamApp) {
  await app.open();
  await app.nav('WORLD MAP');
  await mapReady(app);
}
const timeRadio = (app: GothamApp, label: string) => app.page.getByRole('radiogroup', { name: 'Zeitraum' }).getByRole('radio', { name: label, exact: true });

test.describe('Karte', () => {
  test('AK 4: Deutschland ist beim Erststart vollständig und unverdeckt im Bild', async ({ app, page }) => {
    await app.open();
    await mapReady(app);
    const cities: [string, LngLat][] = [['Flensburg', [9.44, 54.79]], ['Rostock', [12.1, 54.09]], ['Görlitz', [14.99, 51.15]], ['Aachen', [6.08, 50.78]],
      ['Saarbrücken', [6.99, 49.24]], ['Konstanz', [9.17, 47.66]], ['Berlin', [13.405, 52.52]], ['München', [11.58, 48.14]], ['Hamburg', [9.99, 53.55]], ['Köln', [6.96, 50.94]]];
    const canvas = (await page.locator('[data-area="map"] .maplibregl-canvas').boundingBox())!;
    const covers = await page.locator('.mp-layers, .mp-nav-group, .mp-time, .mp-legend, .mp-foot').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return { cls: e.className, l: r.left, t: r.top, r: r.right, b: r.bottom };
    }));
    const problems: string[] = [];
    for (const [name, ll] of cities) {
      const p = await toScreen(app, ll);
      if (p.x <= canvas.x || p.x >= canvas.x + canvas.width || p.y <= canvas.y || p.y >= canvas.y + canvas.height) problems.push(`${name} außerhalb`);
      const under = covers.find((c) => p.x >= c.l && p.x <= c.r && p.y >= c.t && p.y <= c.b);
      if (under) problems.push(`${name} unter ${under.cls}`);
    }
    const v = await view(app);
    expect(v.zoom, 'Startzoom zeigt Deutschland in Mitteleuropa').toBeGreaterThan(3.5);
    expect(v.zoom).toBeLessThan(6.5);
    // Befund AK4-B1 (Legende verdeckte bei 1366×768 Konstanz) ist seit U16 behoben: Die Legende startet bei kleiner Kartenhöhe eingeklappt
    expect(problems, 'zehn Städte von Flensburg bis Konstanz liegen in der Karte und unter keiner Bedienfläche').toEqual([]);
  });

  test('AK 5: Weltweit navigieren mit Zoomknöpfen, Ziehen, Mausrad und Koordinatensuche bis über die Datumsgrenze', async ({ app, page }) => {
    await openMap(app);
    const z0 = (await view(app)).zoom;
    await page.getByRole('button', { name: 'Hineinzoomen' }).click();
    await expect.poll(async () => (await view(app)).zoom, { message: 'Hineinzoomen: eine Stufe größer' }).toBeGreaterThan(z0 + 0.9);
    await page.getByRole('button', { name: 'Herauszoomen' }).click();
    await expect.poll(async () => (await view(app)).zoom, { message: 'Herauszoomen: zurück' }).toBeLessThan(z0 + 0.1);

    const canvas = (await page.locator('[data-area="map"] .maplibregl-canvas').boundingBox())!;
    const at = { x: Math.round(canvas.x + canvas.width * 0.6), y: Math.round(canvas.y + canvas.height * 0.4) };
    const c0 = (await view(app)).center;
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 160, at.y + 50, { steps: 8 });
    await page.mouse.up();
    await mapIdle(app);
    expect(Math.abs((await view(app)).center[0] - c0[0]), 'Ziehen verschiebt die Karte').toBeGreaterThan(0.5);
    const zw = (await view(app)).zoom;
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -500);
    await expect.poll(async () => (await view(app)).zoom, { message: 'Mausrad zoomt hinein' }).toBeGreaterThan(zw + 0.3);

    const places: [string, string, LngLat][] = [['Tokio', '35.6762, 139.6503', [139.65, 35.68]], ['New York', '40.7128, -74.0060', [-74.01, 40.71]],
      ['Sydney', '-33.8688, 151.2093', [151.21, -33.87]], ['Suva (Fidschi, nahe der Datumsgrenze)', '18°08′S 178°26′E', [178.43, -18.13]]];
    for (const [name, query, want] of places) {
      await page.getByRole('button', { name: 'Ort suchen' }).click();
      const input = page.locator('.mp-pop .ui-search input');
      await input.fill(query);
      await input.press('Enter');
      await expect.poll(async () => {
        const c = (await view(app)).center;
        return Math.abs(c[0] - want[0]) < 0.6 && Math.abs(c[1] - want[1]) < 0.6;
      }, { message: `Koordinatensuche erreicht ${name}`, timeout: 30_000 }).toBe(true);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('button', { name: /^Startansicht/ }).click();
    await expect.poll(async () => { const c = (await view(app)).center; return Math.abs(c[0] - 10.4) < 0.2 && Math.abs(c[1] - 51.2) < 0.2; }, { message: 'Startansicht führt zurück nach Deutschland', timeout: 30_000 }).toBe(true);
  });

  test('AK 6: Ebenen lassen sich einzeln schalten, die übrigen bleiben unverändert', async ({ app }) => {
    await openMap(app);
    const before = await activeLayers(app);
    expect(before.length, 'beim Erststart sind Ebenen aktiv').toBeGreaterThan(0);
    await toggleLayer(app, 'water-levels', 'wasserst');
    const on = await activeLayers(app);
    expect(on.sort(), 'Einschalten fügt genau diese Ebene hinzu').toEqual([...before, 'water-levels'].sort());
    await toggleLayer(app, 'earthquakes', 'erdbeben');
    const off = await activeLayers(app);
    expect(off.sort(), 'Ausschalten entfernt genau diese Ebene').toEqual(on.filter((id) => id !== 'earthquakes').sort());
    await expect(chip(app, 'water-levels'), 'Chip zeigt den Zustand an').toHaveAttribute('aria-pressed', 'true');
    await expect(chip(app, 'earthquakes')).toHaveAttribute('aria-pressed', 'false');
    // Der Zustand gilt auch für die Laufzeit
    await expect.poll(() => layerStatus(app, 'earthquakes'), { message: 'ausgeschaltete Ebene ist aus' }).toBe('off');
    await expect.poll(() => layerStatus(app, 'water-levels'), { message: 'eingeschaltete Ebene lädt aus der Probe' }).toBe('ok');
  });

  test('AK 7: Zähler im Ebenenmenü stimmen mit der Probe, auch nach Zoomen und Wechsel des Zeitraums', async ({ app }) => {
    await openMap(app);
    await toggleLayer(app, 'water-levels', 'wasserst');
    await expect.poll(() => layerStatus(app, 'water-levels')).toBe('ok');
    await expect.poll(() => layerStatus(app, 'earthquakes')).toMatch(/^(ok|empty)$/);
    const checks: string[] = [];
    /** Erwartung aus der Probe für den aktuellen Ausschnitt und Zeitraum, verglichen mit dem Zähler am Chip. */
    const compare = async (where: string, presetMs: number) => {
      await mapIdle(app);
      const bbox = await runtimeBBox(app);
      const expectQuakes = (now: number) => QUAKES.filter((q) => q.time >= now - presetMs && inBBox(bbox, q.lon, q.lat)).length;
      const expectGauges = GAUGES.filter((g) => inBBox(bbox, g.lon, g.lat)).length;
      const t0 = Date.now();
      await expect.poll(() => chipCount(app, 'water-levels'), { message: `${where}: Pegel sichtbar/geladen = Probe` }).toEqual({ visible: expectGauges, total: GAUGES.length });
      const got = await chipCount(app, 'earthquakes');
      const allowed = new Set([expectQuakes(t0), expectQuakes(Date.now())]); // Probe kann während der Messung über die Grenze des Zeitraums rutschen
      expect(got, `${where}: Erdbeben haben einen Zähler`).not.toBeNull();
      expect(got!.total, `${where}: Erdbeben geladen = Features der Probe`).toBe(QUAKES.length);
      expect(allowed.has(got!.visible), `${where}: Erdbeben sichtbar ${got!.visible}, aus der Probe erwartet ${[...allowed].join(' oder ')}`).toBe(true);
      checks.push(`${where}: Pegel ${expectGauges}/${GAUGES.length}, Erdbeben ${got!.visible}/${got!.total}`);
    };
    await compare('Deutschland, 24H', PRESET_MS['24H']);
    await jumpTo(app, [9.99, 53.55], 9);
    await compare('Hamburg Zoom 9, 24H', PRESET_MS['24H']);
    await jumpTo(app, [-152, 61], 4);
    await compare('Alaska Zoom 4, 24H', PRESET_MS['24H']);
    await jumpTo(app, [-148.1, 64.3], 7.5);
    await compare('Fairbanks Zoom 7,5, 24H', PRESET_MS['24H']);
    await jumpTo(app, [0, 20], 0.6);
    for (const preset of ['1H', '7D', 'Alle', '24H']) {
      await timeRadio(app, preset).click();
      await expect(timeRadio(app, preset)).toHaveAttribute('aria-checked', 'true');
      await compare(`Welt, ${preset}`, PRESET_MS[preset]);
    }
    test.info().annotations.push({ type: 'Zähler', description: checks.join(' · ') });
  });

  test('AK 28: defekte und gesperrte Ebenen nennen ihren Grund und stören keine andere Ebene', async ({ app, page }) => {
    await openMap(app);
    // DWD-Warnungen brauchen drei Abrufe, nur einer hat eine Probe; NINA braucht KATWARN ohne Probe: beide scheitern ehrlich
    await expect.poll(() => layerStatus(app, 'dwd-warnings'), { message: 'DWD-Warnungen melden Fehler' }).toBe('error');
    await expect(chip(app, 'dwd-warnings'), 'Chip trägt den Fehlerzustand').toHaveClass(/st-error/);
    await expect(chip(app, 'dwd-warnings'), 'zugänglicher Name nennt den Fehler').toHaveAttribute('aria-label', /Fehler/);
    await chip(app, 'dwd-warnings').hover();
    await expect(page.locator('.ui-tooltip').first(), 'Kurzinfo nennt den Grund').toContainText('Keine Verbindung');
    // gesperrte Ebene: GPS-Störungen (Quelle bewusst nicht verwendet)
    await toggleLayer(app, 'gnss-interference', 'gnss');
    await expect.poll(() => layerStatus(app, 'gnss-interference'), { message: 'GNSS-Ebene ist gesperrt' }).toBe('blocked');
    await expect(chip(app, 'gnss-interference')).toHaveClass(/st-blocked/);
    await chip(app, 'gnss-interference').locator('xpath=..').getByRole('button', { name: /^Informationen zu/ }).click();
    await expect(page.locator('.mp-info'), 'Infofenster nennt den Grund der Sperre').toContainText('GPSJam');
    await page.keyboard.press('Escape');
    // Andere Ebenen laufen weiter, die Karte bleibt bedienbar
    await toggleLayer(app, 'water-levels', 'wasserst');
    await expect.poll(() => layerStatus(app, 'water-levels'), { message: 'Pegel laden trotzdem' }).toBe('ok');
    expect(await layerStatus(app, 'webcams'), 'Webcams laufen trotzdem').toBe('ok');
    const z = (await view(app)).zoom;
    await page.getByRole('button', { name: 'Hineinzoomen' }).click();
    await expect.poll(async () => (await view(app)).zoom, { message: 'Karte bleibt bedienbar' }).toBeGreaterThan(z + 0.9);
    await expect(page.locator('.sh-status'), 'Statusleiste zählt gestörte Ebenen').toContainText(/EBENEN\s*\d+\s*·\s*\d+\s*GESTÖRT/);
  });

  test('Objektfenster zeigt Quelle und getrennte Ereignis-, Veröffentlichungs- und Abrufzeit', async ({ app, page }) => {
    await openMap(app);
    await timeRadio(app, 'Alle').click();
    const q = QUAKES[0];
    await jumpTo(app, [q.lon, q.lat], 7);
    await expect.poll(() => chipCount(app, 'earthquakes').then((c) => c?.visible ?? 0), { message: 'Erdbeben im Ausschnitt' }).toBeGreaterThan(0);
    const p = await toScreen(app, [q.lon, q.lat]);
    const hit = await app.evalApp(({ engine }, p) => {
      const r = engine.map.getContainer().getBoundingClientRect();
      return engine.hitsAt({ x: p.x - r.left, y: p.y - r.top }, 12).map((h: any) => h.item?.id ?? h.kind);
    }, p);
    expect(hit, 'Treffer an der Stelle des Erdbebens').toContain(`usgs:${q.id}`);
    await page.mouse.click(p.x, p.y);
    const win = page.locator('.ui-window').filter({ hasText: q.place });
    await expect(win, 'Objektfenster öffnet mit dem Ort aus der Probe').toBeVisible();
    for (const label of ['Quelle', 'Ereignis', 'Veröffentlicht', 'Abgerufen', 'Kennung']) await expect(win, `Objektfenster nennt „${label}“`).toContainText(label);
    await expect(win, 'Quelle ist USGS').toContainText('USGS');
    // Zeiten wie die Oberfläche sie schreibt (Europe/Berlin): Ereignis aus der Probe, Abruf jetzt
    const berlin = (t: number) => `${new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }).format(t)} ${new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(t)}`;
    const row = (label: string) => win.locator('.ui-kv > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');
    await expect(row('Ereignis'), 'Ereigniszeit stammt aus der Probe').toContainText(berlin(q.time));
    await expect(row('Abgerufen'), 'Abrufzeit ist getrennt und aktuell').toContainText(berlin(Date.now()).slice(0, 10));
    await expect(row('Veröffentlicht'), 'Veröffentlichungszeit getrennt (in der Probe nicht angegeben)').toContainText(/nicht angegeben|\d\d\.\d\d\.\d{4}/);
    await app.evidence('objektfenster-proben');
    await win.getByRole('button', { name: 'Fenster schließen' }).click();
    await expect(win).toHaveCount(0);
  });

  test('Messen: Entfernung Bremen–Berlin entspricht der Großkreisentfernung', async ({ app, page }) => {
    await openMap(app);
    const bremen: LngLat = [8.8, 53.08];
    const berlin: LngLat = [13.4, 52.52];
    await page.getByRole('button', { name: 'Entfernung messen' }).click();
    const a = await toScreen(app, bremen);
    const b = await toScreen(app, berlin);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.dblclick(b.x, b.y);
    const want = haversine(bremen, berlin);
    await expect.poll(() => app.evalApp(({ engine }) => engine.state.getState().draw.result?.lengthM ?? null), { message: 'Messung liefert eine Länge' }).not.toBeNull();
    const got = await app.evalApp(({ engine }) => engine.state.getState().draw.result.lengthM as number);
    expect(Math.abs(got - want) / want, `gemessen ${(got / 1000).toFixed(1)} km, Großkreis ${(want / 1000).toFixed(1)} km`).toBeLessThan(0.01);
    await expect(page.locator('.mp-draw'), 'Werkzeugleiste zeigt das Ergebnis in km').toContainText(/\d+([,.]\d+)?\s*km/);
    await page.getByRole('button', { name: 'Werkzeug beenden' }).click();
    await expect(page.locator('.mp-draw'), 'Werkzeug geschlossen').toHaveCount(0);
  });

  test('Ausschnitt speichern und nach dem Neuladen wiederfinden und öffnen', async ({ app, page }) => {
    await openMap(app);
    await jumpTo(app, [9.99, 53.55], 8.4);
    await page.getByRole('button', { name: 'Gespeicherte Ausschnitte' }).click();
    await page.getByRole('textbox', { name: 'Name des Ausschnitts' }).fill('T1 Hamburg');
    await page.locator('.mp-pop').getByRole('button', { name: 'Speichern' }).click();
    await expect(page.locator('.mp-pop-item').filter({ hasText: 'T1 Hamburg' }), 'Ausschnitt steht in der Liste').toHaveCount(1);
    await expect.poll(async () => (await core<any[]>('repo.list', { table: 'map_layouts', where: [['name', '=', 'T1 Hamburg']] })).length, { message: 'Ausschnitt liegt im Kern' }).toBe(1);
    await page.keyboard.press('Escape');
    await jumpTo(app, [11.58, 48.14], 6);

    await app.reload();
    await app.nav('WORLD MAP');
    await mapReady(app);
    await page.getByRole('button', { name: 'Gespeicherte Ausschnitte' }).click();
    const item = page.locator('.mp-pop-item').filter({ hasText: 'T1 Hamburg' });
    await expect(item, 'nach Neuladen wiedergefunden').toHaveCount(1);
    await item.locator('.mp-pop-open').click();
    await expect.poll(async () => {
      const v = await view(app);
      return Math.abs(v.center[0] - 9.99) < 0.05 && Math.abs(v.center[1] - 53.55) < 0.05 && Math.abs(v.zoom - 8.4) < 0.1;
    }, { message: 'gespeicherter Ausschnitt wird geöffnet', timeout: 30_000 }).toBe(true);
  });

  test('PNG-Export der Karte ist ein echtes, nicht leeres Bild in Kartengröße', async ({ app, page, harness }) => {
    await openMap(app);
    await page.getByRole('button', { name: 'Export und Import' }).click();
    await page.locator('.mp-pop').getByRole('button', { name: 'PNG', exact: true }).click();
    await expect.poll(() => harness.exports.filter((e) => /\.png$/i.test(e.fileName)).length, { message: 'PNG kommt beim Kern an', timeout: 30_000 }).toBe(1);
    const png = harness.exports.find((e) => /\.png$/i.test(e.fileName))!;
    const { data, info } = await sharp(png.bytes).raw().toBuffer({ resolveWithObject: true });
    const colors = new Set<number>();
    for (let i = 0; i < data.length; i += info.channels * 97) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    const canvas = (await page.locator('[data-area="map"] .maplibregl-canvas').boundingBox())!;
    expect(png.bytes.length, 'Datei ist nicht leer').toBeGreaterThan(15_000);
    expect(colors.size, 'Bild enthält Karteninhalt, keine einfarbige Fläche').toBeGreaterThan(20);
    expect(Math.abs(info.width - Math.round(canvas.width)), `Breite ${info.width} entspricht der Karte`).toBeLessThanOrEqual(2);
    expect(Math.abs(info.height - Math.round(canvas.height)), `Höhe ${info.height} entspricht der Karte`).toBeLessThanOrEqual(2);
    await expect(page.locator('.ui-toast-text').filter({ hasText: 'Gespeichert:' }), 'Oberfläche meldet den Speicherort').toBeVisible();
  });

  test('Modus ohne Netz: Satellit zeigt „nur lokal“ mit Grund, Karte und Ebenen bleiben bedienbar', async ({ app, page }) => {
    await openMap(app);
    await page.locator('.mp-mode-btn').click();
    const modes = page.getByRole('radiogroup', { name: 'Kartenmodus' });
    await expect(modes.getByRole('radio'), 'sechs Kartenmodi').toHaveCount(6);
    await modes.getByRole('radio', { name: /Satellite/ }).click();
    await expect.poll(() => app.evalApp(({ engine }) => engine.state.getState().basemap.status), { message: 'Satellit fällt auf die lokale Grundkarte zurück', timeout: 60_000 }).toBe('fallback');
    await expect(page.locator('.mp-modes-warn'), 'Auswahl nennt den Grund').toContainText(/nicht erreichbar|keine Verbindung|nicht geladen/i);
    await expect(modes.getByRole('radio', { name: /Satellite/ }), 'Modus trägt „nur lokal“').toContainText('nur lokal');
    await expect(page.locator('.mp-foot-warn'), 'Fußzeile der Karte nennt die lokale Grundkarte').toContainText(/lokale Grundkarte/i);
    await app.mouseAway();
    await app.evidence('karte-fallback-proben');
    await page.keyboard.press('Escape');
    const z = (await view(app)).zoom;
    await page.getByRole('button', { name: 'Hineinzoomen' }).click();
    await expect.poll(async () => (await view(app)).zoom, { message: 'Karte bleibt bedienbar' }).toBeGreaterThan(z + 0.9);
    expect(await layerStatus(app, 'webcams'), 'Ebenen bleiben geladen').toBe('ok');
  });
});
