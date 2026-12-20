/**
 * Testseite der Karten-Engine (nur Entwicklung, Paket L-MAP): http://127.0.0.1:1420/src/modules/map/logic/dev/index.html
 * Startet Einstellungen, Quellen und Ebenen-Laufzeit gegen den echten Kern (Dev-Brücke) und registriert neben den eigenen Ebenen
 * einige Testebenen mit erzeugten Objekten. Die Testobjekte sind als solche benannt und verlassen diese Seite nicht.
 *
 * Einstellungen werden standardmäßig nicht in die gemeinsame Datenbank geschrieben (andere Pakete testen gleichzeitig);
 * mit `?persist=1` schreibt die Seite sie wirklich. `?heat=ohne` entfernt den Standardwert von `map.heatLayers` vor dem Start
 * der Engine (Prüfung, dass sie mit und ohne Standardwert gleich arbeitet).
 */
import '@/ui/fonts.css';
import '@/ui/tokens.css';
import { bus } from '@/core/bus';
import { getLayer, setLayer, startLayerRuntime, subscribeLayers } from '@/core/layer-runtime';
import { register, registry } from '@/core/registry-store';
import { DEV_BRIDGE, rpc } from '@/core/rpc';
import { getSetting, setSetting, useSettings } from '@/core/settings';
import { loadSources, testSource, useSources } from '@/core/source';
import { useMap, useSelection } from '@/core/store';
import type { GeoItem, LayerDef, Severity } from '@/core/types';
import ownLayers from '@/layers/own.layers';
import basemapSources from '@/sources/basemaps.source';
import * as logic from '../index';
import { ICON_NAMES } from '../icons';
import services from '../service';

const params = new URLSearchParams(location.search);
const persist = params.get('persist') === '1';
const w = window as any;
w.settingsWrites = [] as { key: string; value: unknown }[];

if (!persist) {
  // Schreibzugriffe auf Einstellungen abfangen, alles andere geht unverändert an den Kern
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    if (String(input) === `${DEV_BRIDGE}/rpc` && typeof init?.body === 'string') {
      const body = JSON.parse(init.body);
      if (body.cmd === 'settings.set' || body.cmd === 'settings.delete') {
        w.settingsWrites.push(body.args);
        return new Response(JSON.stringify({ ok: true, result: null }), { headers: { 'content-type': 'application/json' } });
      }
    }
    return realFetch(input, init);
  };
}

/* ── Testebenen ───────────────────────────────────────────────────────── */
/** fester Zufallsgenerator, damit jeder Lauf dieselben Punkte erzeugt */
function mulberry(seed: number) {
  return () => { let t = (seed += 0x6d2b79f5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const item = (layerId: string, n: number, lon: number, lat: number, p: Partial<GeoItem> = {}): GeoItem => ({
  id: `${layerId}:${n}`, layerId, lon, lat, title: `Testobjekt ${n}`, fetchedAt: Date.now(), sourceId: 'dev', sourceName: 'Testseite', ...p,
});
const count = Number(params.get('n') ?? 10_000);

function manyMarkers(): GeoItem[] {
  const rnd = mulberry(7);
  const out: GeoItem[] = [];
  for (let n = 0; n < count; n++) {
    const europe = n % 10 < 6;
    const lon = europe ? -10 + rnd() * 40 : -180 + rnd() * 360;
    const lat = europe ? 36 + rnd() * 30 : -60 + rnd() * 130;
    const sev = (n % 97 === 0 ? 4 : n % 41 === 0 ? 3 : n % 7 === 0 ? 2 : n % 3 === 0 ? 1 : 0) as Severity;
    out.push(item('dev-10k', n, lon, lat, { severity: sev, value: Math.round(rnd() * 100), props: n % 500 === 0 ? { favorite: true } : undefined }));
  }
  return out;
}

const AIRCRAFT = ['plane', 'plane-prop', 'plane-turboprop', 'plane-narrow', 'plane-wide', 'plane-cargo', 'helicopter', 'glider'];
const started = Date.now();
function movingObjects(): GeoItem[] {
  const rnd = mulberry(11);
  const out: GeoItem[] = [];
  const dt = (Date.now() - started) / 1000;
  for (let n = 0; n < 300; n++) {
    const lon0 = 4 + rnd() * 14, lat0 = 46 + rnd() * 9, heading = rnd() * 360, speedMs = 60 + rnd() * 200;
    const d = (speedMs * dt) / 111_320;
    const lat = lat0 + d * Math.cos((heading * Math.PI) / 180);
    const lon = lon0 + (d * Math.sin((heading * Math.PI) / 180)) / Math.cos((lat0 * Math.PI) / 180);
    out.push(item('dev-moving', n, lon, lat, {
      title: `Testflug ${n}`, props: { heading, speedMs, extrapolate: true, positionAt: Date.now(), icon: AIRCRAFT[n % AIRCRAFT.length], estimated: n % 25 === 0 },
    }));
  }
  return out;
}

const devBase = { category: 'own', sourceIds: [] as string[], coverage: { de: 'Testdaten', en: 'Test data' }, quality: 'derived', timeless: true } as const;
const devLayers: LayerDef[] = [
  { ...devBase, id: 'dev-10k', de: `${count} Testmarker`, en: `${count} test markers`, render: 'point', icon: 'dot', color: 'var(--series-2)', refreshSec: 0,
    description: { de: 'Erzeugte Punkte für die Leistungsmessung.', en: 'Generated points for the performance test.' }, load: async () => manyMarkers() },
  { ...devBase, id: 'dev-moving', de: 'Bewegte Testobjekte', en: 'Moving test objects', render: 'point', icon: 'plane', color: 'var(--cat-aviation)', cluster: false, refreshSec: 5,
    description: { de: '300 erzeugte Objekte mit Kurs und Geschwindigkeit.', en: '300 generated objects with heading and speed.' }, load: async () => movingObjects() },
  { ...devBase, id: 'dev-icons', de: 'Symbolübersicht', en: 'Icon sheet', render: 'point', icon: 'dot', color: 'var(--text)', cluster: false, label: true, refreshSec: 0,
    description: { de: 'Alle Kartensymbole.', en: 'All map icons.' },
    load: async () => ICON_NAMES.map((name, n) => item('dev-icons', n, -8 + (n % 10) * 1.6, 59.5 - Math.floor(n / 10) * 1.1, { title: name, props: { icon: name }, color: n % 3 === 0 ? '#40f58b' : n % 3 === 1 ? '#479dff' : '#f2a93b' })) },
  { ...devBase, id: 'dev-area', de: 'Testflächen', en: 'Test areas', render: 'area', icon: 'square', color: 'var(--warn)', label: true, refreshSec: 0,
    description: { de: 'Fläche und Linie.', en: 'Area and line.' },
    load: async () => [
      item('dev-area', 1, 9.9, 53.6, { title: 'Testfläche', geometry: { type: 'Polygon', coordinates: [[[9, 53], [11, 53], [11, 54.2], [9, 54.2], [9, 53]]] }, severity: 2 }),
      item('dev-area', 2, 12, 50.5, { title: 'Testlinie', geometry: { type: 'LineString', coordinates: [[10, 50], [12, 50.5], [14, 50.2]] }, color: '#ef4444' }),
    ] },
  { ...devBase, id: 'dev-heat', de: 'Test-Heatmap', en: 'Test heatmap', render: 'heat', color: 'var(--critical)', refreshSec: 0,
    description: { de: 'Erzeugte Werte.', en: 'Generated values.' },
    load: async () => { const rnd = mulberry(3); return Array.from({ length: 800 }, (_, n) => item('dev-heat', n, 6 + rnd() * 9 + Math.sin(n) * 0.5, 47.5 + rnd() * 7, { value: rnd() * 50 })); } },
  { ...devBase, id: 'dev-broken', de: 'Defekte Testebene', en: 'Broken test layer', render: 'point', icon: 'warning', color: 'var(--critical)', refreshSec: 0,
    description: { de: 'Wirft beim Laden.', en: 'Throws while loading.' }, load: async () => { throw new Error('absichtlicher Fehler der Testebene'); } },
];

/* ── Start ────────────────────────────────────────────────────────────── */
const side = document.getElementById('side')!;
const section = (title: string) => { const h = document.createElement('h2'); h.textContent = title; side.append(h); const d = document.createElement('div'); side.append(d); return d; };
const button = (parent: HTMLElement, label: string, run: () => void | Promise<void>, pressed?: () => boolean) => {
  const b = document.createElement('button');
  b.textContent = label;
  b.dataset.action = label;
  b.onclick = async () => { try { await run(); } catch (e) { note(String(e instanceof Error ? e.message : e)); } refresh(); };
  if (pressed) (b as any).pressed = pressed;
  parent.append(b);
  return b;
};
const noteEl = document.createElement('div');
noteEl.id = 'note';
const note = (text: string) => { noteEl.textContent = text; };
let refresh = () => {};

async function boot() {
  register('sources', basemapSources);
  register('layers', [...ownLayers, ...devLayers]);
  let core = true;
  try { await useSettings.getState().load(); await loadSources(); } catch (e) { core = false; note(`Kern nicht erreichbar: ${e instanceof Error ? e.message : e}`); }
  startLayerRuntime();
  services.forEach((s) => s.start());

  if (params.get('heat') === 'ohne') useSettings.setState((s) => { const values: Record<string, unknown> = { ...s.values }; delete values[logic.HEAT_KEY]; return { values: values as never }; });

  const engine = logic.createMapEngine(document.getElementById('map')!);
  Object.assign(w, { engine, logic, bus, rpc, registry, useMap, useSelection, useSources, useSettings, getLayer, setLayer, setSetting, getSetting, testSource, core });

  const modes = section('Modus');
  for (const m of logic.MAP_MODES) button(modes, m, () => engine.setMode(m), () => engine.state.getState().basemap.mode === m);
  button(modes, 'globe', () => engine.setGlobe(!engine.state.getState().basemap.globe), () => engine.state.getState().basemap.globe);
  button(modes, 'buildings', () => engine.setBuildings(!engine.state.getState().basemap.buildings), () => engine.state.getState().basemap.buildings);

  const tools = section('Werkzeuge');
  for (const t of logic.DRAW_TOOLS) button(tools, t, () => engine.setDraw(engine.state.getState().draw.tool === t ? null : t), () => engine.state.getState().draw.tool === t);
  button(tools, 'messen ab Mitte', () => engine.setDraw('distance', { start: engine.state.getState().view.center }));
  button(tools, 'Umkreis ab Mitte', () => engine.setDraw('radius', { start: engine.state.getState().view.center }));
  button(tools, 'fertig', () => engine.draw('finish'));
  button(tools, 'zurück', () => engine.draw('undo'));
  button(tools, 'löschen', () => engine.draw('clear'));
  button(tools, 'als Markierung speichern', async () => {
    const r = engine.state.getState().draw.result;
    if (!r) return note('Kein Zeichenergebnis vorhanden.');
    const saved = await logic.saveDrawing(r, { name: `Testzeichnung ${new Date().toLocaleTimeString('de-DE')}`, note: 'von der Testseite' });
    note(`Gespeichert: ${saved.name} (${saved.kind})`);
  });

  const nav = section('Ansicht');
  button(nav, 'Start', () => engine.home());
  button(nav, 'Norden', () => engine.resetNorth());
  button(nav, '+', () => engine.zoomBy(1));
  button(nav, '−', () => engine.zoomBy(-1));
  button(nav, 'Kiel', () => bus.emit('map:flyTo', { lon: 10.135, lat: 54.323, zoom: 11, marker: true, label: 'Kiel' }));
  button(nav, 'ruhen', () => engine.suspend(), () => engine.state.getState().suspended);
  button(nav, 'fortsetzen', () => engine.resume());
  button(nav, 'PNG', async () => { const b = await engine.exportPng(); note(`PNG: ${b.size} Bytes`); });
  button(nav, 'GeoJSON', () => note(`GeoJSON: ${engine.exportGeoJson({ onlyInView: true }).length} Zeichen`));

  const layers = section('Ebenen');
  for (const def of registry.layers.values()) button(layers, def.id, () => setLayer(def.id, !getSetting('map.activeLayers').includes(def.id)), () => getSetting('map.activeLayers').includes(def.id));
  button(layers, 'Heatmap dev-10k', () => engine.setHeatmap('dev-10k', !engine.state.getState().heat.includes('dev-10k')), () => engine.state.getState().heat.includes('dev-10k'));
  button(layers, 'Gruppieren', () => setSetting('map.clustering', !getSetting('map.clustering')), () => getSetting('map.clustering'));

  section('Meldung').append(noteEl);
  const status = document.createElement('pre'); status.id = 'status'; section('Zustand').append(status);
  const layerInfo = document.createElement('pre'); layerInfo.id = 'layers'; section('Zähler (sichtbar / gesamt · gezeichnet)').append(layerInfo);

  refresh = () => {
    const s = engine.state.getState();
    for (const b of side.querySelectorAll('button')) if ((b as any).pressed) b.setAttribute('aria-pressed', String((b as any).pressed()));
    const m = useMap.getState();
    status.textContent = [
      `bereit: ${s.ready}${s.suspended ? ' · RUHT' : ''} · useMap.ready: ${m.ready} · Kern: ${core}`,
      `Modus: ${s.basemap.mode}${s.basemap.globe ? ' + Globus' : ''}${s.basemap.buildings ? ' + Gebäude' : ''}`,
      `Grundkarte: ${s.basemap.status}${s.basemap.providerId ? ` (${s.basemap.providerId})` : ''}`,
      s.basemap.reason ? `Grund: ${s.basemap.reason.de}` : '',
      s.basemap.buildings ? `Gebäude: ${s.basemap.buildingsStatus} ${s.basemap.buildingsNote?.de ?? ''}` : '',
      `Zoom ${s.view.zoom.toFixed(2)} · Drehung ${s.view.bearing.toFixed(0)}° · Neigung ${s.view.pitch.toFixed(0)}°`,
      `Mitte: ${logic.formatCoord(s.view.center)}`,
      `Zeiger: ${s.cursor ? logic.formatCoord(s.cursor, 'dms') : '–'}`,
      `Maßstab: ${s.scale.label} = ${s.scale.px.toFixed(0)} px`,
      `Zeiger auf: ${s.hover ? (s.hover.kind === 'item' ? s.hover.item.title : `Gruppe (${s.hover.count})`) : '–'}`,
      `Auswahl: ${useSelection.getState().items.map((i) => i.label).join(', ') || '–'}`,
      `Werkzeug: ${s.draw.tool ?? '–'} · Punkte: ${s.draw.vertices.length}`,
      s.draw.result ? `Ergebnis: ${logic.describeResult(s.draw.result) || 'Punkt'}${s.draw.result.tool === 'radius' ? ` · ${s.drawItems.length} Objekte im Kreis` : ''}` : '',
      s.highlight ? `Ergebnisebene: ${s.highlight.title ?? ''} (${s.highlight.count})` : '',
      s.error ? `FEHLER: ${s.error.de}` : '',
      `Quellenangaben: ${s.attribution.join(' · ')}`,
    ].filter(Boolean).join('\n');
    layerInfo.textContent = getSetting('map.activeLayers').filter((id) => registry.layers.has(id)).map((id) => {
      const l = getLayer(id), d = s.layers[id];
      return `${id}: ${l.status} ${l.visible} / ${l.total}${d ? ` · ${d.drawn}${d.truncated ? ' (gekappt)' : ''}${d.error ? ` · Zeichenfehler: ${d.error}` : ''}` : ''}${l.error ? ` · ${l.error.message}` : ''}`;
    }).join('\n');
  };
  engine.state.subscribe(refresh);
  subscribeLayers(refresh);
  useMap.subscribe(refresh);
  useSelection.subscribe(refresh);
  useSettings.subscribe(refresh);
  engine.on('contextmenu', (e) => note(`Rechtsklick bei ${logic.formatCoord(e.lngLat)}: ${e.hits.length} Treffer`));
  refresh();
  w.booted = true;
}
boot().catch((e) => { note(`Start fehlgeschlagen: ${e instanceof Error ? e.message : e}`); side.append(noteEl); w.bootError = String(e instanceof Error ? e.stack : e); });
