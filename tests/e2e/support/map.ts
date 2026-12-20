/**
 * Hilfen für die Karte. Die Karte ist eine WebGL-Fläche: Lage, Ausschnitt und Treffer lassen sich nur über die Engine der
 * laufenden App lesen (`useMapUi.getState().engine`). Bedient wird sie trotzdem über die echten Bedienelemente und die Maus.
 */
import { expect, type GothamApp } from './fixtures.ts';

export type LngLat = [number, number];
export interface View { center: LngLat; zoom: number; bearing: number; pitch: number }

/** Wartet, bis die Karte im sichtbaren Bereich bereit ist und ruht (Software-Rendering braucht dafür einige Sekunden). */
export async function mapReady(app: GothamApp): Promise<void> {
  await expect(app.page.locator('[data-area="map"] .maplibregl-canvas'), 'Kartenfläche erscheint').toBeVisible({ timeout: 90_000 });
  await expect.poll(() => app.evalApp(({ engine }) => !!engine?.state.getState().ready), { message: 'Karten-Engine meldet „bereit“', timeout: 90_000 }).toBe(true);
  await mapIdle(app);
}

/** Wartet auf das Ereignis `idle` der Karte (alle Kacheln und Ebenen gezeichnet, keine Bewegung). */
export async function mapIdle(app: GothamApp, ms = 20_000): Promise<void> {
  await app.evalApp(({ engine }, ms) => new Promise<void>((res) => {
    const map = engine?.map;
    if (!map) return res();
    const timer = setTimeout(res, ms);
    const done = () => { clearTimeout(timer); res(); };
    if (map.loaded() && !map.isMoving()) {
      // ein Bild abwarten, damit gerade gesetzte Daten gezeichnet sind
      map.once('render', () => { if (!map.isMoving()) done(); });
      map.triggerRepaint();
      setTimeout(() => { if (map.loaded() && !map.isMoving()) done(); }, 400);
      return;
    }
    map.once('idle', done);
  }), ms);
}

export const view = (app: GothamApp) => app.evalApp(({ engine }) => {
  const v = engine.state.getState().view;
  return { center: v.center, zoom: v.zoom, bearing: v.bearing, pitch: v.pitch } as View;
});

/** Setzt den Ausschnitt sofort (ohne Animation) und wartet, bis die Karte ruht. */
export async function jumpTo(app: GothamApp, center: LngLat, zoom: number): Promise<void> {
  await app.evalApp(({ engine }, a) => engine.map.jumpTo({ center: a.center, zoom: a.zoom, bearing: 0, pitch: 0 }), { center, zoom });
  await mapIdle(app);
  // Laufzeit und Ebenenmenü rechnen den Ausschnitt nach dem Ende der Bewegung neu
  // (verglichen mit dem tatsächlichen Ausschnitt: MapLibre begrenzt Zoom und Breite selbst)
  await expect.poll(() => app.evalApp(({ store, engine }) => {
    const m = store.useMap.getState();
    const c = engine.map.getCenter();
    return !!m.bbox && Math.abs(m.center[0] - c.lng) < 0.01 && Math.abs(m.center[1] - c.lat) < 0.01 && Math.abs(m.zoom - engine.map.getZoom()) < 0.01;
  }), { message: 'Ausschnitt ist bei der Ebenenlaufzeit angekommen' }).toBe(true);
}

/** Bildschirmkoordinaten eines Ortes auf der Karte. */
export const toScreen = (app: GothamApp, lngLat: LngLat) => app.evalApp(({ engine }, p) => {
  const pt = engine.map.project(p);
  const r = engine.map.getContainer().getBoundingClientRect();
  return { x: Math.round(r.left + pt.x), y: Math.round(r.top + pt.y) };
}, lngLat);

/** Ausschnitt, mit dem die Ebenenlaufzeit zählt (`useMap.bbox`: West, Süd, Ost, Nord). */
export const runtimeBBox = (app: GothamApp) => app.evalApp(({ store }) => store.useMap.getState().bbox as [number, number, number, number]);

export function inBBox(b: [number, number, number, number], lon: number, lat: number): boolean {
  const [w, s, e, n] = b;
  if (lat < s || lat > n) return false;
  if (e - w >= 360) return true;
  return e >= w ? lon >= w && lon <= e : lon >= w || lon <= e;
}

/** Chip einer Ebene im Ebenenmenü (erscheint auch im Abschnitt „Aktiv“; der erste reicht). */
export const chip = (app: GothamApp, layerId: string) => app.page.locator(`.mp-chip[data-layer="${layerId}"]`).first();

/** Zähler am Chip: „sichtbar/geladen“ laut zugänglicher Beschriftung, oder null ohne Zähler. */
export async function chipCount(app: GothamApp, layerId: string): Promise<{ visible: number; total: number } | null> {
  const count = chip(app, layerId).locator('xpath=..').locator('.mp-chip-count');
  if (!(await count.count())) return null;
  const label = (await count.getAttribute('aria-label')) ?? '';
  const m = label.match(/([\d.]+) sichtbar, ([\d.]+) geladen/);
  return m ? { visible: Number(m[1].replace(/\./g, '')), total: Number(m[2].replace(/\./g, '')) } : null;
}

/** Zustand einer Ebene laut Laufzeit (zum Warten, nicht als Prüfwert). */
export const layerStatus = (app: GothamApp, id: string) => app.evalApp(({ runtime }, id) => runtime.getLayer(id).status as string, id);

/** Schaltet eine Ebene über das Suchfeld und ihren Chip im Menü. */
export async function toggleLayer(app: GothamApp, layerId: string, query: string): Promise<void> {
  const search = app.page.locator('.mp-layers-search input');
  await search.fill(query);
  const c = chip(app, layerId);
  await expect(c, `Chip der Ebene ${layerId} gefunden`).toBeVisible();
  const was = await c.getAttribute('aria-pressed');
  await c.click();
  await expect(chip(app, layerId), `Ebene ${layerId} umgeschaltet`).toHaveAttribute('aria-pressed', was === 'true' ? 'false' : 'true');
  await search.fill('');
}

export const activeLayers = (app: GothamApp) => app.evalApp(({ settings }) => [...settings.getSetting('map.activeLayers')] as string[]);

/** Großkreisentfernung in Metern (mittlerer Erdradius wie MapLibre/Turf). */
export function haversine(a: LngLat, b: LngLat): number {
  const R = 6371008.8, rad = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
