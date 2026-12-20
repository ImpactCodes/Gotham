/**
 * Legende und Fußzeile der Karte. Die Legende entsteht aus den Ebenen, die gerade etwas zeichnen, und aus den Schweregraden,
 * die in deren Objekten wirklich vorkommen. Die Fußzeile trägt Koordinaten, Maßstab und die Pflichtangaben der Anbieter.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Copyright, TriangleAlert } from 'lucide-react';
import { useT } from '@/core/i18n';
import { useLayers } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { DEFAULTS, useSetting } from '@/core/settings';
import { useMap } from '@/core/store';
import type { GeoItem, LayerDef, Severity } from '@/core/types';
import { cx, Icon, MapPanel, Popover, severityLabel, Tooltip, useNow } from '@/ui';
import { STATUS as CAMERA_STATUS, type CameraStatus } from '@/modules/webcams/logic';
import { Glyph } from './Glyph';
import { ESTIMATE_AFTER_MS, formatCoord, useEngine, type MapEngine } from './logic';
import { setCoordFormat, setLegendOpen, useCoordFormat, useLegendChoice } from './state';

const severities = new WeakMap<GeoItem[], number>();
/** Bitmaske der Schweregrade 1 bis 4 in einer Objektliste; je Liste nur einmal berechnet */
function severityMask(items: GeoItem[]): number {
  let mask = severities.get(items);
  if (mask === undefined) {
    mask = 0;
    for (const i of items) if (i.severity) mask |= 1 << i.severity;
    severities.set(items, mask);
  }
  return mask;
}

/** Gleich aussehende Formen gelten als eine (Ebenensymbol „plane“ = Schmalrumpf) */
const sameShape = (a: string, b: string) => a === b || (a === 'plane' && b === 'plane-narrow') || (a === 'plane-narrow' && b === 'plane');
/** Namen der Silhouetten, die Objekte einer Ebene abweichend vom Ebenensymbol tragen (`props.icon`) */
const SHAPE_LABEL: Record<string, { de: string; en: string }> = {
  plane: { de: 'Flugzeug', en: 'Aircraft' }, 'plane-narrow': { de: 'Schmalrumpf', en: 'Narrow-body' }, 'plane-wide': { de: 'Großraum', en: 'Wide-body' },
  'plane-cargo': { de: 'Frachtflugzeug', en: 'Freighter' }, 'plane-turboprop': { de: 'Turboprop', en: 'Turboprop' }, 'plane-prop': { de: 'Propellerflugzeug', en: 'Piston aircraft' },
  glider: { de: 'Segelflugzeug', en: 'Glider' }, helicopter: { de: 'Hubschrauber', en: 'Helicopter' }, jet: { de: 'Kampfjet', en: 'Fighter jet' },
  drone: { de: 'Drohne', en: 'Drone' }, airbase: { de: 'Militärflugplatz', en: 'Military airfield' }, ship: { de: 'Schiff', en: 'Ship' },
};
const MAX_SHAPES = 4;

/**
 * Webcams zeichnen jede Kamera einzeln in der Farbe ihres Status (08.2), nicht in der Ebenenfarbe. Die Legende nennt deshalb die
 * Status, die in den gezeichneten Kameras wirklich vorkommen, in der Reihenfolge aus 08.2.
 */
const CAM_ORDER: CameraStatus[] = ['live', 'still', 'timelapse', 'delayed', 'offline', 'external', 'unknown'];
const camCache = new WeakMap<GeoItem[], Set<string>>();
function camStatuses(items: GeoItem[]): Set<string> {
  let found = camCache.get(items);
  if (!found) {
    found = new Set();
    for (const i of items) {
      if (i.status) found.add(i.status);
      if (found.size >= CAM_ORDER.length) break;
    }
    camCache.set(items, found);
  }
  return found;
}

/**
 * Geschätzte Positionen nach derselben Regel wie die Bewegung der Karte (`motion.ts`): `props.estimated === true` oder eine
 * weitergerechnete Position, deren Meldung (`props.positionAt`, sonst der Abruf) länger als `ESTIMATE_AFTER_MS` zurückliegt.
 * Je Objektliste einmal ausgewertet: ob ein Objekt als geschätzt gemeldet ist, und die älteste Meldung weitergerechneter Objekte.
 */
const estimateCache = new WeakMap<GeoItem[], { flagged: boolean; oldest: number | null; undated: boolean }>();
function estimateInfo(items: GeoItem[]) {
  let info = estimateCache.get(items);
  if (!info) {
    info = { flagged: false, oldest: null, undated: false };
    for (const i of items) {
      const p = (i.props ?? {}) as { estimated?: unknown; extrapolate?: unknown; positionAt?: unknown; speedMs?: unknown };
      if (p.estimated === true) { info.flagged = true; break; }
      if (p.extrapolate !== true || !(typeof p.speedMs === 'number' && p.speedMs > 0)) continue;
      if (typeof p.positionAt === 'number' && Number.isFinite(p.positionAt)) info.oldest = info.oldest == null ? p.positionAt : Math.min(info.oldest, p.positionAt);
      else info.undated = true;
    }
    estimateCache.set(items, info);
  }
  return info;
}
const hasEstimate = (items: GeoItem[], fetchedAt: number | undefined, now: number): boolean => {
  const e = estimateInfo(items);
  if (e.flagged) return true;
  if (e.oldest != null && now - e.oldest > ESTIMATE_AFTER_MS) return true;
  return e.undated && fetchedAt != null && now - fetchedAt > ESTIMATE_AFTER_MS;
};
const shapeCache = new WeakMap<GeoItem[], string[]>();
/** Abweichende Formen der Objekte einer Punktebene, je Objektliste nur einmal bestimmt (höchstens vier) */
function itemShapes(items: GeoItem[], icon: string | undefined): string[] {
  let shapes = shapeCache.get(items);
  if (!shapes) {
    const seen = new Set<string>();
    for (const i of items) {
      const s = (i.props as { icon?: unknown } | undefined)?.icon;
      if (typeof s === 'string' && Object.hasOwn(SHAPE_LABEL, s)) seen.add(s);
      if (seen.size > 12) break;
    }
    shapes = [...seen];
    shapeCache.set(items, shapes);
  }
  return shapes.filter((s) => !icon || !sameShape(s, icon)).slice(0, MAX_SHAPES);
}

/*
 * Ob die aufgeklappte Legende Platz hat. Sie liegt am unteren Rand quer über der Karte; im Startausschnitt (Deutschland, mittig)
 * darf sie den Süden nicht verdecken (AK 4). Ihre größte Höhe sind drei Zeilen samt Rand, rund 68 Einheiten (`--u`), dazu der
 * Abstand zum Kartenrand. Solange der Nutzer die Legende nie selbst umgeschaltet hat, startet sie nur mit diesem Platz aufgeklappt.
 */
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const START = DEFAULTS['map.view'];
/** Südrand Deutschlands (47,27° N) unter der Mitte des Startausschnitts, in CSS-Pixeln (512er-Kacheln wie MapLibre) */
const GERMANY_SOUTH_PX = ((mercY(START.lat) - mercY(47.27)) * 512 * 2 ** START.zoom) / (2 * Math.PI);
const LEGEND_UNITS = 68 + 8;
const scaleUnit = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1;

/** true, solange die Kartenfläche hoch genug für die aufgeklappte Legende ist; folgt der Größe der Karte */
function useLegendRoom(engine: MapEngine): boolean {
  const [room, setRoom] = useState(true);
  useLayoutEffect(() => {
    const el = engine.map.getContainer();
    const check = () => { if (el.clientHeight > 0) setRoom(el.clientHeight / 2 >= GERMANY_SOUTH_PX + LEGEND_UNITS * scaleUnit()); };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [engine]);
  return room;
}

export function Legend({ engine }: { engine: MapEngine }) {
  const t = useT();
  const choice = useLegendChoice();
  const room = useLegendRoom(engine);
  const open = choice ?? room;
  const states = useLayers();
  const clusterOn = useSetting('map.clustering');
  const drawn = useEngine(engine, (s) => s.layers);
  const heat = useEngine(engine, (s) => s.heat);
  const clustering = useEngine(engine, (s) => s.view.zoom < 12) && clusterOn;
  const selection = useEngine(engine, (s) => s.highlight);
  // Weitergerechnete Positionen werden mit der Zeit zu Schätzungen: alle 5 s neu bewerten
  const now = useNow(5000);

  const { layers, mask, estimated, shapes, cams } = useMemo(() => {
    const layers: LayerDef[] = [];
    const shapes: Record<string, string[]> = {};
    const cams = new Set<string>();
    let mask = 0;
    let estimated = false;
    for (const [id, st] of Object.entries(states)) {
      const def = registry.layers.get(id);
      if (!def || def.render === 'custom' || !(st.items.length || st.raster) || (id in drawn && drawn[id].error)) continue;
      layers.push(def);
      mask |= severityMask(st.items);
      // nur, wenn eine Position wirklich geschätzt ist (früher: jede Ebene mit `cluster: false`, auch ortsfeste wie Flugplätze)
      estimated ||= def.render === 'point' && !heat.includes(id) && hasEstimate(st.items, st.fetchedAt, now);
      if (def.render === 'point' && !heat.includes(id)) shapes[id] = itemShapes(st.items, def.icon);
      if (def.inspector === 'webcam' && !heat.includes(id)) for (const s of camStatuses(st.items)) cams.add(s);
    }
    return { layers, mask, estimated, shapes, cams: CAM_ORDER.filter((s) => cams.has(s)) };
  }, [states, drawn, heat, now]);
  const levels = ([4, 3, 2, 1] as Severity[]).filter((n) => mask & (1 << n));
  const grouped = clustering && layers.some((d) => d.render === 'point' && d.cluster !== false && !heat.includes(d.id));
  const count = layers.length + levels.length;

  return (
    <MapPanel className={cx('mp-legend', !open && 'is-closed')} label={t('Legende', 'Legend')}>
      <Tooltip
        placement="top-start"
        content={open ? t('Legende einklappen', 'Collapse legend')
          : choice == null ? t('Legende aufklappen. Bei kleiner Kartenfläche startet sie eingeklappt, damit sie Deutschland nicht verdeckt.', 'Expand legend. On a small map area it starts collapsed so that it does not cover Germany.')
          : t('Legende aufklappen', 'Expand legend')}
      >
        <button type="button" className="mp-legend-head" aria-expanded={open} onClick={() => setLegendOpen(!open)}>
          <span>{t('Legende', 'Legend')}</span>
          <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        </button>
      </Tooltip>
      {open && (
        <ul className="mp-legend-list">
          {!count && <li className="mp-legend-none">{t('Keine Ebene zeichnet gerade etwas.', 'No layer is drawing anything right now.')}</li>}
          {levels.map((n) => (
            <li key={`s${n}`}><i className="mp-legend-sev" style={{ borderColor: `var(--sev-${n})` }} />{severityLabel(n)}</li>
          ))}
          {layers.map((d) => {
            const extra = shapes[d.id] ?? [];
            const shapeNames = extra.map((s) => t.bi(SHAPE_LABEL[s])).join(', ');
            return (
              <li key={d.id} title={extra.length ? t(`${t.bi(d)}: Objekte auch als ${shapeNames} gezeichnet`, `${t.bi(d)}: items also drawn as ${shapeNames}`) : undefined}>
                {d.render === 'raster' ? <i className="mp-legend-raster" /> : d.render === 'heat' || heat.includes(d.id) ? <i className="mp-legend-heat"><b /><b /><b /><b /></i> : d.render === 'area' ? <i className="mp-legend-area" style={{ color: d.color }} /> : <Glyph name={d.icon} color={d.color} />}
                {t.bi(d)}
                {extra.length > 0 && (
                  <span className="mp-legend-shapes" aria-label={t(`auch: ${shapeNames}`, `also: ${shapeNames}`)}>
                    {extra.map((s) => <Glyph key={s} name={s} color={d.color} />)}
                  </span>
                )}
              </li>
            );
          })}
          {cams.length > 0 && (
            <li className="mp-legend-subhead" data-legend="camera-status" title={t('Webcams stehen einzeln an ihrem Ort, auch weit herausgezoomt (dann kleiner), und tragen die Farbe ihres Status.', 'Webcams stand individually at their location, also when zoomed far out (then smaller), coloured by status.')}>
              {t('Webcams einzeln, Farbe = Status:', 'Webcams individually, colour = status:')}
            </li>
          )}
          {cams.map((s) => <li key={`cam-${s}`} data-legend-cam={s}><i className="mp-legend-dot" style={{ background: CAMERA_STATUS[s].color }} />{t.bi(CAMERA_STATUS[s])}</li>)}
          {grouped && <li><i className="mp-legend-cluster">n</i>{t('Gruppe mit Anzahl', 'Group with count')}</li>}
          {estimated && <li><i className="mp-legend-est" />{t('Position geschätzt', 'Position estimated')}</li>}
          {selection && <li><Glyph name="ring" color="var(--accent)" />{selection.title ?? t('Ergebnis', 'Result')}</li>}
        </ul>
      )}
    </MapPanel>
  );
}

/* ── Fußzeile ─────────────────────────────────────────────────────────── */
export function MapFooter({ engine }: { engine: MapEngine }) {
  const t = useT();
  const format = useCoordFormat();
  const cursor = useEngine(engine, (s) => s.cursor);
  const center = useEngine(engine, (s) => s.view.center);
  const zoom = useEngine(engine, (s) => s.view.zoom);
  const bearing = useEngine(engine, (s) => s.view.bearing);
  const scale = useEngine(engine, (s) => s.scale);
  const attribution = useEngine(engine, (s) => s.attribution);
  const basemap = useEngine(engine, (s) => s.basemap);
  const ready = useMap((s) => s.ready);
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const at = cursor ?? center;

  return (
    <footer className="mp-foot">
      <Tooltip content={cursor ? t('Koordinaten unter dem Zeiger. Klick wechselt das Format.', 'Coordinates under the pointer. Click switches the format.') : t('Koordinaten der Kartenmitte. Klick wechselt das Format.', 'Coordinates of the map centre. Click switches the format.')} placement="top">
        <button type="button" className="mp-foot-coord" data-kind={cursor ? 'cursor' : 'centre'} onClick={() => setCoordFormat(format === 'decimal' ? 'dms' : 'decimal')}>
          <span className="mp-foot-k">{cursor ? t('Zeiger', 'Cursor') : t('Mitte', 'Centre')}</span>
          {ready ? formatCoord(at, format, t.locale) : '–'}
        </button>
      </Tooltip>
      <span className="mp-foot-item"><span className="mp-foot-k">Z</span>{zoom.toFixed(1)}</span>
      {Math.abs(bearing) > 0.5 && <span className="mp-foot-item"><span className="mp-foot-k">{t('Drehung', 'Bearing')}</span>{Math.round(bearing)}°</span>}
      <span className="mp-foot-scale" aria-label={t(`Maßstab: ${scale.label}`, `Scale: ${scale.label}`)}>
        <i style={{ width: Math.max(8, Math.round(scale.px)) }} />{scale.label}
      </span>
      <span className="ui-spacer" />
      {basemap.status === 'fallback' && (
        <Tooltip content={basemap.reason ? t.bi(basemap.reason) : t('Der Kartenanbieter liefert nichts.', 'The map provider delivers nothing.')} placement="top">
          <span className="mp-foot-warn" tabIndex={0}><Icon icon={TriangleAlert} size="sm" />{t('Nur lokale Grundkarte', 'Local base map only')}</span>
        </Tooltip>
      )}
      <span className="mp-foot-attr" title={attribution.join(' · ')}>{attribution.join(' · ')}</span>
      <Tooltip content={t('Alle Quellenangaben', 'All attributions')} placement="top">
        <button ref={more} type="button" className="mp-foot-more" aria-haspopup="dialog" aria-expanded={open} aria-label={t(`Alle ${attribution.length} Quellenangaben`, `All ${attribution.length} attributions`)} onClick={() => setOpen((o) => !o)}>
          <Icon icon={Copyright} size="sm" />{attribution.length}
        </button>
      </Tooltip>
      {open && (
        <Popover anchor={() => more.current} onClose={() => setOpen(false)} placement="top-end" label={t('Quellenangaben', 'Attributions')} className="mp-pop">
          <div className="mp-attr">
            <strong className="ui-caps">{t('Quellenangaben der Karte', 'Map attributions')}</strong>
            <ul>{attribution.map((a) => <li key={a} className="ui-selectable">{a}</li>)}</ul>
            <p className="mp-note">{t('Grundkarte und alle Ebenen, die gerade etwas zeichnen. Dieselben Angaben stehen im exportierten Kartenbild.', 'Base map and all layers currently drawing. The same attributions appear in the exported map image.')}</p>
          </div>
        </Popover>
      )}
    </footer>
  );
}
