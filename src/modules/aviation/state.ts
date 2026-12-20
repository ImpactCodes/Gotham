/**
 * Zustand und gemeinsame Aktionen der Flugradar-Oberfläche: Suchtext, Sortierung, „Folgen", Ein- und Ausschalten des
 * Radars, Öffnen des Inspektors. Die Logik wird nur über `./logic` benutzt.
 */
import { create } from 'zustand';
import { addToCase, askAi } from '@/core/actions';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { setLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { getCustom, getSetting, setCustom, useSettings } from '@/core/settings';
import { openView, openWindow, toast, useMap, useSelection } from '@/core/store';
import type { GeoItem } from '@/core/types';
import {
  AIRCRAFT_LAYERS, aircraftLayerId, areaFor, CLASS_LABEL, distanceText, estimatePosition, flightLevelText, getAircraft, MAX_RADIUS_NM, MODES, PROVIDER_NAME, setMode, TRAFFIC_LAYERS,
  type Aircraft, type AircraftClass, type AviationMode, type AviationProvider,
} from './logic';

export type AirSort = 'callsign' | 'altitude' | 'speed' | 'age';
export type AirTab = 'list' | 'stats';

interface AirUiState {
  text: string;
  tab: AirTab;
  /** Flugzeug, dem die Karte folgt (HEX) */
  follow: string | null;
  /** Zeitpunkt der letzten Bitte, das Suchfeld zu fokussieren */
  focusAt: number;
}
export const useAirUi = create<AirUiState>(() => ({ text: '', tab: 'list', follow: null, focusAt: 0 }));

/* ── Radar ein/aus ────────────────────────────────────────────────────── */
/** Wunsch des Nutzers: Radar läuft, solange die Ansicht AIR TRAFFIC offen ist (freier Schlüssel der Einstellungen) */
export const RADAR_KEY = 'aviation.ui.radar';
const LAYERS = TRAFFIC_LAYERS as readonly string[];
export const trafficActive = (active: readonly string[]) => active.some((id) => LAYERS.includes(id));

/**
 * Von der Ansicht selbst eingeschaltet (nicht vom Nutzer im Ebenenmenü): wird beim Verlassen wieder ausgeschaltet.
 * Der Merker steht zusätzlich in den Einstellungen, damit die Ebene nach einem Neustart mitten in der Ansicht nicht
 * unbemerkt auf dem Dashboard weiterläuft und Tagesbudget verbraucht.
 */
const AUTO_KEY = 'aviation.ui.autoOn';
let autoOn = false;
const setAuto = (on: boolean) => { autoOn = on; if (getCustom<boolean>(AUTO_KEY, false) !== on) setCustom(AUTO_KEY, on); };

/** Beim Start des Hauptfensters: Rest einer früheren Sitzung abschalten. Ist AIR TRAFFIC die offene Ansicht, schaltet sie gleich wieder ein. */
function settleLeftover(): void {
  if (!getCustom<boolean>(AUTO_KEY, false)) return;
  setCustom(AUTO_KEY, false);
  if (getSetting('map.activeLayers').includes('aviation-live')) setLayer('aviation-live', false);
}
if (typeof window !== 'undefined' && !new URLSearchParams(window.location.search).has('window')) {
  if (useSettings.getState().loaded) settleLeftover();
  else { const stop = useSettings.subscribe((s) => { if (s.loaded) { stop(); settleLeftover(); } }); }
}

/**
 * Schaltet das Radar. `on`: Ebene „Live-Flugverkehr" an, falls keine Flugzeug-Ebene läuft. `off`: alle Flugzeug-Ebenen aus, auch
 * „Militärluftfahrt" (spart deren weltweiten Abruf, 12 je Stunde aus demselben Kontingent).
 */
export function setRadar(on: boolean): void {
  setCustom(RADAR_KEY, on);
  setAuto(false);
  const active = getSetting('map.activeLayers');
  if (on) { if (!trafficActive(active)) setLayer('aviation-live', true); return; }
  for (const id of AIRCRAFT_LAYERS) if (active.includes(id)) setLayer(id, false);
}

/** Beim Öffnen der Ansicht: Radar einschalten, wenn der Nutzer es nicht abgeschaltet hat. Rückgabe räumt beim Verlassen auf. */
export function enterRadarView(): () => void {
  if (getCustom<boolean>(RADAR_KEY, true) && !trafficActive(getSetting('map.activeLayers'))) {
    setLayer('aviation-live', true);
    setAuto(true);
  }
  return () => {
    if (!autoOn) return;
    setAuto(false);
    setLayer('aviation-live', false);
  };
}

/* ── Ausschnitt zu groß ───────────────────────────────────────────────── */
/** Was der Ausschnitt bräuchte und was ein Abruf höchstens abdeckt, in der Einheit der Karte */
export function tooLargeText(provider: AviationProvider): string {
  const units = getSetting('map.units');
  const needed = areaFor(provider, useMap.getState().bbox).neededNm;
  return tr(
    `Der Ausschnitt braucht ${distanceText(needed, units)} Umkreis, ein Abruf deckt höchstens ${distanceText(MAX_RADIUS_NM, units)}. Es wird nichts abgerufen und kein Budget verbraucht.`,
    `This view needs a radius of ${distanceText(needed, units)}, one request covers at most ${distanceText(MAX_RADIUS_NM, units)}. Nothing is requested and no budget is used.`,
  );
}
/** Zoomt so weit hinein, dass der Ausschnitt in einen Abruf passt */
export function zoomIntoRange(provider: AviationProvider): void {
  const { bbox, center, zoom } = useMap.getState();
  const needed = areaFor(provider, bbox).neededNm;
  bus.emit('map:flyTo', { lon: center[0], lat: center[1], zoom: Math.min(12, zoom + Math.max(0.6, Math.log2(Math.max(1, needed) / 230))) });
}

/* ── Modus ────────────────────────────────────────────────────────────── */
export function chooseMode(mode: AviationMode, customSec?: number): void {
  setMode(mode, customSec);
  const def = MODES.find((m) => m.id === mode);
  toast('info', tr(`Aktualisierungsmodus: ${def?.label ?? mode}`, `Refresh mode: ${def?.label ?? mode}`));
}

/* ── Flugzeug als Kartenobjekt ────────────────────────────────────────── */
export const displayName = (a: Pick<Aircraft, 'callsign' | 'registration' | 'hex'>) => a.callsign ?? a.registration ?? a.hex.toUpperCase();
export const classLabel = (k: AircraftClass) => tr(CLASS_LABEL[k].de, CLASS_LABEL[k].en);

/** Schlankes Kartenobjekt für Auswahl, Akte und KI; dieselbe Kennung wie in den Ebenen (`quelle:hex`) */
export function aircraftGeoItem(a: Aircraft): GeoItem {
  const p = estimatePosition(a, Date.now());
  return {
    id: a.id, layerId: aircraftLayerId(a, getSetting('map.activeLayers')), lat: p?.lat ?? a.lat ?? 0, lon: p?.lon ?? a.lon ?? 0,
    title: displayName(a),
    summary: [a.typeCode ?? classLabel(a.kind), a.onGround ? tr('am Boden', 'on ground') : a.flightLevel != null ? flightLevelText(a.flightLevel) : null, a.gsKt != null ? `${Math.round(a.gsKt)} kt` : null]
      .filter(Boolean).join(' · '),
    category: a.kind, eventTime: a.positionAt ?? undefined, fetchedAt: a.fetchedAt, sourceId: a.sourceId, sourceName: PROVIDER_NAME[a.sourceId],
    props: {
      hex: a.hex, callsign: a.callsign, registration: a.registration, typeCode: a.typeCode, altBaroFt: a.altBaroFt, altGeomFt: a.altGeomFt,
      flightLevel: a.flightLevel, gsKt: a.gsKt, trackDeg: a.trackDeg, baroRateFpm: a.baroRateFpm, squawk: a.squawk, onGround: a.onGround,
      seenPosSec: a.seenPosSec, positionAt: a.positionAt, estimated: p?.estimated ?? a.estimated,
    },
  };
}

/** HEX-Code aus den Fenster-Props: `{ hex }`, das Kartenobjekt `{ item }` oder dessen Kennung */
export function hexOf(props: unknown): string | null {
  const p = (props ?? {}) as { hex?: unknown; item?: { id?: unknown; props?: { hex?: unknown } } };
  const direct = typeof p.hex === 'string' ? p.hex : typeof p.item?.props?.hex === 'string' ? p.item.props.hex : null;
  if (direct) return direct.trim().toLowerCase() || null;
  const id = typeof p.item?.id === 'string' ? p.item.id : null;
  const m = id ? /^(?:adsblol|opensky):(~?[0-9a-f]{6})$/i.exec(id) : null;
  return m ? m[1].toLowerCase() : null;
}

/** Fensterkennung wie beim Klick auf der Karte (`geo:<GeoItem.id>`): dasselbe Flugzeug öffnet kein zweites Fenster */
export const windowIdOf = (a: Pick<Aircraft, 'sourceId' | 'hex'>) => `geo:${a.sourceId}:${a.hex}`;

export function selectAircraft(a: Aircraft): void {
  useSelection.getState().select({ kind: 'aircraft', id: a.id, label: displayName(a), item: aircraftGeoItem(a) });
}
export function openAircraft(a: Aircraft): void {
  selectAircraft(a);
  openWindow('aircraft', { hex: a.hex }, { id: windowIdOf(a) });
}
export function zoomToAircraft(a: Aircraft): void {
  const p = estimatePosition(a, Date.now());
  if (!p) return void toast('info', tr('Keine Position bekannt.', 'No position known.'));
  if (!bus.has('map:flyTo')) openView('aviation');
  bus.emit('map:flyTo', { lon: p.lon, lat: p.lat, zoom: Math.max(8, useMap.getState().zoom) });
}

/* ── Folgen ───────────────────────────────────────────────────────────── */
export function setFollow(hex: string | null): void {
  useAirUi.setState({ follow: hex });
  const a = hex ? getAircraft(hex) : null;
  if (a) {
    const p = estimatePosition(a, Date.now());
    if (p) bus.emit('map:flyTo', { lon: p.lon, lat: p.lat, zoom: Math.max(8, useMap.getState().zoom) });
  }
}

/* ── Akte und KI ──────────────────────────────────────────────────────── */
export const aiAvailable = () => registry.panels.has('ai') || registry.views.has('ai');

export function aircraftToCase(a: Aircraft): void {
  void addToCase({ kind: 'geoitem', id: a.id, label: tr(`Flugzeug ${displayName(a)}`, `Aircraft ${displayName(a)}`), data: { ...aircraftGeoItem(a), raw: a.raw } });
}
export function askAboutAircraft(a: Aircraft, extra?: Record<string, unknown>): void {
  const name = displayName(a);
  askAi(
    tr(`Ordne ${a.uav ? 'diese Drohne (UAV)' : a.military ? 'dieses als militärisch gekennzeichnete Flugzeug' : 'dieses zivile Flugzeug'} ein: ${name}${a.typeCode ? ` (${a.typeCode})` : ''}. Was sagen die Telemetriedaten aus, was ist gesichert und was nicht?`,
      `Assess this ${a.uav ? 'drone (UAV)' : a.military ? 'aircraft flagged as military' : 'civil aircraft'}: ${name}${a.typeCode ? ` (${a.typeCode})` : ''}. What does the telemetry say, what is confirmed and what is not?`),
    [{ kind: 'geoitem', id: a.id, label: name, data: { ...aircraftGeoItem(a), ...extra } }],
  );
}

/** Suchfeld der Ansicht fokussieren (öffnet die Ansicht bei Bedarf) */
export function focusAirSearch(): void {
  openView('aviation');
  useAirUi.setState({ tab: 'list', focusAt: Date.now() });
}
