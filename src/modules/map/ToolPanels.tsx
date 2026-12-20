/** Inhalte der Werkzeugfenster rechts auf der Karte: gespeicherte Ausschnitte, Ortssuche, Export und Import, Kartenoptionen. */
import { useCallback, useEffect, useState } from 'react';
import { FileJson, FileUp, Image, MapPin, Save, Trash2, X } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { setSetting, useSetting } from '@/core/settings';
import { toast, toastError } from '@/core/store';
import { Button, Checkbox, EmptyState, ErrorState, IconButton, LoadingState, SearchField, Select, Switch, TextInput } from '@/ui';
import { exportGeoJson, exportPng, pickGeoJson } from './actions';
import {
  deleteImport, deleteView, hasGeocoder, listImports, listViews, saveView, searchPlaces, setImportVisible, useEngine,
  type CoordFormat, type ImportedLayer, type MapEngine, type PlaceHit, type PlaceSearch, type SavedView, type Units,
} from './logic';
import { setCoordFormat, useCoordFormat } from './state';

type Loaded<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; message: string };

/** Liest eine Liste aus der Datenbank und liest sie nach Änderungen an der Tabelle erneut. */
function useTable<T>(table: string, read: () => Promise<T>): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let off = false;
    read().then((data) => { if (!off) setState({ status: 'ok', data }); }).catch((e) => { if (!off) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { off = true; };
  }, [read, tick]);
  useEffect(() => bus.on('data:changed', (e) => { if (e.table === table || e.table === '*') setTick((n) => n + 1); }), [table]);
  return [state, () => { setState({ status: 'loading' }); setTick((n) => n + 1); }];
}

const MODE_NAME: Record<string, string> = { tactical: 'Tactical Dark', streets: 'Dark Streets', standard: 'Standard Map', satellite: 'Satellite', terrain: 'Terrain', topographic: 'Topographic' };

/* ── Gespeicherte Ausschnitte ─────────────────────────────────────────── */
export function ViewsPanel({ engine }: { engine: MapEngine }) {
  const t = useT();
  const read = useCallback(() => listViews(), []);
  const [views, retry] = useTable<SavedView[]>('map_layouts', read);
  const [name, setName] = useState('');
  const [withLayers, setWithLayers] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const saved = await saveView(name, engine.currentView());
      setName('');
      toast('ok', t(`Ausschnitt gespeichert: ${saved.name}`, `View saved: ${saved.name}`));
    } catch (e) { toastError(t('Ausschnitt nicht gespeichert', 'View not saved'), e); }
    setBusy(false);
  };
  const remove = async (v: SavedView) => {
    try { await deleteView(v.id); toast('ok', t(`Ausschnitt gelöscht: ${v.name}`, `View deleted: ${v.name}`)); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };

  return (
    <div className="mp-pop-body">
      <form className="mp-row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <TextInput value={name} onChange={setName} aria-label={t('Name des Ausschnitts', 'Name of the view')} placeholder={t('Name für den aktuellen Ausschnitt', 'Name for the current view')} maxLength={80} data-autofocus="" />
        <Button size="md" icon={Save} type="submit" variant="primary" loading={busy} disabled={!name.trim()} tooltip={name.trim() ? undefined : t('Zuerst einen Namen eingeben', 'Enter a name first')}>{t('Speichern', 'Save')}</Button>
      </form>
      <Checkbox checked={withLayers} onChange={setWithLayers} label={t('Beim Öffnen auch die Ebenen wiederherstellen', 'Also restore the layers when opening')} />
      <div className="mp-pop-list" role="list" aria-label={t('Gespeicherte Ausschnitte', 'Saved views')}>
        {views.status === 'loading' && <LoadingState compact />}
        {views.status === 'error' && <ErrorState compact title={t('Ausschnitte nicht lesbar', 'Views not readable')} detail={views.message} onRetry={retry} />}
        {views.status === 'ok' && !views.data.length && <EmptyState compact title={t('Noch kein Ausschnitt gespeichert', 'No view saved yet')} detail={t('Oben einen Namen eingeben und speichern.', 'Enter a name above and save.')} />}
        {views.status === 'ok' && views.data.map((v) => (
          <div key={v.id} className="mp-pop-item" role="listitem">
            <button type="button" className="mp-pop-open" onClick={() => engine.applyView(v.data, { restoreLayers: withLayers })}>
              <span className="ui-truncate">{v.name}</span>
              <small>{[`Z ${v.data.zoom.toFixed(1)}`, v.data.mode ? MODE_NAME[v.data.mode] ?? v.data.mode : null, v.data.layers ? t(`${v.data.layers.length} Ebenen`, `${v.data.layers.length} layers`) : null, fmtDateTime(v.updatedAt)].filter(Boolean).join(' · ')}</small>
            </button>
            <IconButton size="sm" icon={Trash2} danger label={t(`${v.name} löschen`, `Delete ${v.name}`)} onClick={() => void remove(v)} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Ortssuche ────────────────────────────────────────────────────────── */
export function SearchPanel({ engine }: { engine: MapEngine }) {
  const t = useT();
  const lang = useSetting('general.language');
  const pin = useEngine(engine, (s) => s.pin);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(PlaceSearch & { query: string }) | null>(null);
  const geocoder = hasGeocoder();

  const go = (hit: PlaceHit) => {
    if (hit.bbox) engine.fitBounds(hit.bbox, 60); else engine.flyTo({ lon: hit.lon, lat: hit.lat, zoom: Math.max(engine.state.getState().view.zoom, 11) });
    engine.showPin({ lon: hit.lon, lat: hit.lat, label: hit.label });
  };
  const search = async (q: string) => {
    if (!q.trim()) return;
    setBusy(true);
    try {
      const r = await searchPlaces(q, { lang, limit: 8, near: engine.state.getState().view.center });
      setResult({ ...r, query: q.trim() });
      if (r.status === 'ok' && r.hits.length === 1) go(r.hits[0]);
    } catch (e) { setResult({ status: 'error', error: e, query: q.trim() }); }
    setBusy(false);
  };

  return (
    <div className="mp-pop-body">
      <SearchField value={query} onChange={(v) => { setQuery(v); if (!v) setResult(null); }} onSubmit={(v) => void search(v)} loading={busy} autoFocus label={t('Ort oder Koordinaten', 'Place or coordinates')} placeholder={geocoder ? t('Ort, Adresse oder Koordinaten', 'Place, address or coordinates') : t('Koordinaten, z. B. 52.52, 13.405', 'Coordinates, e.g. 52.52, 13.405')} />
      {!geocoder && (
        <p className="mp-note">
          {t('Die Suche nach Orten und Adressen ist in diesem Build noch nicht angebunden: Der Geocoder kommt mit dem Paket für Deutschland und Adressen. Koordinaten findet die Karte schon jetzt, zum Beispiel „52.52, 13.405“ oder „52°31′12″N 13°24′18″E“.',
            'Searching for places and addresses is not connected in this build yet: the geocoder arrives with the Germany and address package. The map already finds coordinates, for example “52.52, 13.405” or “52°31′12″N 13°24′18″E”.')}
        </p>
      )}
      {result?.status === 'unavailable' && <EmptyState compact icon={MapPin} title={t('Keine Koordinate erkannt', 'No coordinate recognised')} detail={t(`„${result.query}“ ist kein Koordinatenpaar. Ortsnamen lassen sich erst mit Geocoder suchen.`, `“${result.query}” is not a coordinate pair. Place names need the geocoder.`)} />}
      {result?.status === 'empty' && <EmptyState compact title={t('Keine Treffer', 'No results')} detail={t(`Zu „${result.query}“ wurde nichts gefunden.`, `Nothing was found for “${result.query}”.`)} />}
      {result?.status === 'error' && <ErrorState compact title={t('Suche fehlgeschlagen', 'Search failed')} detail={result.error instanceof Error ? result.error.message : String(result.error)} onRetry={() => void search(result.query)} />}
      {result?.status === 'ok' && (
        <div className="mp-pop-list" role="list" aria-label={t('Treffer', 'Results')}>
          {result.hits.map((h) => (
            <div key={h.id} className="mp-pop-item" role="listitem">
              <button type="button" className="mp-pop-open" onClick={() => go(h)}>
                <span className="ui-truncate">{h.label}</span>
                <small>{[h.kind === 'coordinate' ? t('Koordinate', 'Coordinate') : h.kind, `${h.lat.toFixed(5)}, ${h.lon.toFixed(5)}`, h.kind === 'coordinate' ? null : h.source].filter(Boolean).join(' · ')}</small>
              </button>
            </div>
          ))}
        </div>
      )}
      {pin && <Button size="sm" variant="ghost" icon={X} onClick={() => engine.showPin(null)}>{t('Suchmarkierung entfernen', 'Remove search pin')}</Button>}
    </div>
  );
}

/* ── Export und Import ────────────────────────────────────────────────── */
export function DataPanel({ engine }: { engine: MapEngine }) {
  const t = useT();
  const read = useCallback(() => listImports(), []);
  const [imports, retry] = useTable<ImportedLayer[]>('map_layers', read);
  const [busy, setBusy] = useState<string | null>(null);
  const run = (id: string, fn: () => Promise<void>) => { setBusy(id); void fn().finally(() => setBusy(null)); };
  const guard = async (fn: () => Promise<unknown>, fail: string) => { try { await fn(); } catch (e) { toastError(fail, e); } };

  return (
    <div className="mp-pop-body">
      <strong className="mp-pop-sub">{t('Export', 'Export')}</strong>
      <div className="mp-row is-wrap">
        <Button size="sm" icon={Image} loading={busy === 'png'} onClick={() => run('png', () => exportPng(engine))} tooltip={t('Kartenbild mit Quellenangaben und Maßstab', 'Map image with attribution and scale')}>PNG</Button>
        <Button size="sm" icon={FileJson} loading={busy === 'all'} onClick={() => run('all', () => exportGeoJson(engine, false))} tooltip={t('Alle Objekte der gezeichneten Ebenen und die aktuelle Zeichnung', 'All objects of the drawn layers and the current drawing')}>{t('GeoJSON, alles', 'GeoJSON, all')}</Button>
        <Button size="sm" icon={FileJson} loading={busy === 'view'} onClick={() => run('view', () => exportGeoJson(engine, true))} tooltip={t('Nur Objekte im sichtbaren Ausschnitt', 'Only objects in the visible area')}>{t('GeoJSON, Ausschnitt', 'GeoJSON, view')}</Button>
      </div>
      <p className="mp-note">{t('Dateien landen im Exportordner. Lizenz und Quelle stehen je Objekt in der Datei.', 'Files go to the export folder. Licence and source are stored per object in the file.')}</p>
      <strong className="mp-pop-sub">{t('GeoJSON importieren', 'Import GeoJSON')}</strong>
      <div className="mp-row">
        <Button size="sm" icon={FileUp} onClick={() => pickGeoJson(engine)}>{t('Datei wählen …', 'Choose file …')}</Button>
        <span className="mp-note">{t('oder Datei auf die Karte ziehen (WGS84)', 'or drop a file onto the map (WGS84)')}</span>
      </div>
      <div className="mp-pop-list" role="list" aria-label={t('Importierte Dateien', 'Imported files')}>
        {imports.status === 'loading' && <LoadingState compact />}
        {imports.status === 'error' && <ErrorState compact title={t('Importe nicht lesbar', 'Imports not readable')} detail={imports.message} onRetry={retry} />}
        {imports.status === 'ok' && !imports.data.length && <EmptyState compact title={t('Noch keine Datei importiert', 'No file imported yet')} />}
        {imports.status === 'ok' && imports.data.map((f) => (
          <div key={f.id} className="mp-pop-item" role="listitem">
            <span className="mp-pop-open is-static">
              <span className="ui-truncate">{f.name}</span>
              <small>{t(`${fmtNum(f.featureCount)} Objekte`, `${fmtNum(f.featureCount)} features`)} · {fmtDateTime(f.createdAt)}</small>
            </span>
            <Switch checked={f.visible} hideLabel label={t(`${f.name} anzeigen`, `Show ${f.name}`)} onChange={(v) => void guard(() => setImportVisible(f.id, v), t('Nicht geändert', 'Not changed'))} />
            <IconButton size="sm" icon={Trash2} danger label={t(`${f.name} entfernen`, `Remove ${f.name}`)} onClick={() => void guard(() => deleteImport(f.id), t('Nicht entfernt', 'Not removed'))} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Kartenoptionen ───────────────────────────────────────────────────── */
export function OptionsPanel({ engine }: { engine: MapEngine }) {
  const t = useT();
  const clustering = useSetting('map.clustering');
  const graticule = useSetting('map.graticule');
  const labels = useSetting('map.labels');
  const units = useSetting('map.units');
  const active = useSetting('map.activeLayers');
  const coords = useCoordFormat();
  const heat = useEngine(engine, (s) => s.heat);
  const points = active.map((id) => registry.layers.get(id)).filter((d) => d?.render === 'point');

  return (
    <div className="mp-pop-body">
      <Switch checked={clustering} onChange={(v) => setSetting('map.clustering', v)} label={t('Marker gruppieren', 'Cluster markers')} hint={t('Fasst dicht liegende Objekte zu einer Gruppe mit Anzahl zusammen. Ebenen, die immer einzeln zeigen (Webcams, Flug- und Schiffsverkehr), bleiben ungebündelt.', 'Combines nearby objects into a group with a count. Layers that always show items individually (webcams, air and sea traffic) stay unclustered.')} />
      <Switch checked={labels} onChange={(v) => setSetting('map.labels', v)} label={t('Orts- und Ländernamen', 'Place and country names')} />
      <Switch checked={graticule} onChange={(v) => setSetting('map.graticule', v)} label={t('Gradnetz', 'Graticule')} />
      <div className="mp-row">
        <span className="mp-row-label">{t('Einheiten', 'Units')}</span>
        <Select<Units> size="sm" label={t('Einheiten', 'Units')} value={units} onChange={(v) => setSetting('map.units', v)} options={[{ value: 'metric', label: t('Metrisch (km)', 'Metric (km)') }, { value: 'nautical', label: t('Nautisch (NM)', 'Nautical (NM)') }, { value: 'imperial', label: t('Imperial (mi)', 'Imperial (mi)') }]} />
      </div>
      <div className="mp-row">
        <span className="mp-row-label">{t('Koordinaten', 'Coordinates')}</span>
        <Select<CoordFormat> size="sm" label={t('Koordinatenformat', 'Coordinate format')} value={coords} onChange={setCoordFormat} options={[{ value: 'decimal', label: t('Dezimalgrad', 'Decimal degrees') }, { value: 'dms', label: t('Grad, Minuten, Sekunden', 'Degrees, minutes, seconds') }]} />
      </div>
      <strong className="mp-pop-sub">{t('Heatmap je Ebene', 'Heatmap per layer')}</strong>
      {points.length
        ? points.map((d) => <Switch key={d!.id} checked={heat.includes(d!.id)} onChange={(v) => engine.setHeatmap(d!.id, v)} label={t.bi(d!)} />)
        : <p className="mp-note">{t('Keine aktive Punktebene. Heatmaps gibt es für eingeschaltete Ebenen mit Punkten.', 'No active point layer. Heatmaps are available for active layers with points.')}</p>}
    </div>
  );
}
