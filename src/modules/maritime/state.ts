/**
 * Zustand und gemeinsame Aktionen der Schiffsradar-Oberfläche: Suchtext, Reiter, Ein- und Ausschalten der nativen Ebene,
 * Wahl von Betriebsart und Revier, Öffnen des Inspektors. Die Logik wird nur über `./logic` benutzt.
 */
import { create } from 'zustand';
import { addToCase } from '@/core/actions';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { setLayer } from '@/core/layer-runtime';
import { IN_TAURI } from '@/core/rpc';
import { getCustom, getSetting, setCustom, useSettings } from '@/core/settings';
import { openView, openWindow, toast, toastError, useMap, useSelection } from '@/core/store';
import type { GeoItem } from '@/core/types';
import {
  CATEGORY_COLOR, CATEGORY_LABEL, EMBED_REGIONS, estimatePosition, openVesselFinder, regionById, setEmbedRegion, setMode, SOURCE_NAME, VESSEL_LAYERS,
  type EmbedRegionId, type EmbedTarget, type ModeChoice, type Vessel, type VesselCategory,
} from './logic';

export type SeaTab = 'vessels' | 'ports' | 'weather' | 'layers';

/* ── Live-Schiffe bei VesselFinder (SEA2) ─────────────────────────────── */
/** Desktop-App: eigenes Fenster ohne App-Rechte. Im Browser (Entwicklung) öffnet der Kern den Standardbrowser des Systems. */
export const LIVE_IN_WINDOW = IN_TAURI;

/**
 * Öffnet die Live-Karte von VesselFinder (Region, Ausschnitt oder Mittelpunkt). Der Klick ist die Zustimmung; was dabei
 * passiert, steht neben dem Knopf (`VESSELFINDER_WINDOW.terms`). Meldet ehrlich, wo die Karte aufging.
 */
export async function openLive(target?: EmbedTarget | null, place?: string): Promise<void> {
  try {
    const where = await openVesselFinder(target);
    if (where === 'browser') {
      toast('info', tr(`VesselFinder${place ? ` (${place})` : ''} im Standardbrowser des Systems geöffnet. Das eigene Fenster gibt es nur in der Desktop-App.`,
        `VesselFinder${place ? ` (${place})` : ''} opened in the system’s default browser. The separate window exists in the desktop app only.`));
    } else if (where === 'disabled') {
      toast('warn', tr('Die Quelle „VesselFinder (eigenes Fenster)“ ist im Quellenmanager abgeschaltet.', 'The source “VesselFinder (own window)” is switched off in the source manager.'),
        { label: tr('Quellen', 'Sources'), run: () => openView('sources') });
    }
  } catch (e) {
    toastError(tr('VesselFinder nicht geöffnet', 'VesselFinder not opened'), e);
  }
}

interface SeaUiState {
  text: string;
  tab: SeaTab;
  /** Zeitpunkt der letzten Bitte, das Suchfeld zu fokussieren */
  focusAt: number;
  /** Zähler: Einbettung neu laden */
  embedReload: number;
}
export const useSeaUi = create<SeaUiState>(() => ({ text: '', tab: 'vessels', focusAt: 0, embedReload: 0 }));

/* ── Native Ebene ein/aus ─────────────────────────────────────────────── */
/** Wunsch des Nutzers: Die native Ebene läuft, solange die Ansicht MARITIME offen ist (freier Schlüssel der Einstellungen) */
export const RADAR_KEY = 'maritime.ui.radar';
/** Von der Ansicht selbst eingeschaltet; steht auch in den Einstellungen, damit die Ebene einen Neustart nicht unbemerkt überlebt */
const AUTO_KEY = 'maritime.ui.autoOn';
const LAYERS = VESSEL_LAYERS as readonly string[];
export const vesselLayersActive = (active: readonly string[]) => active.some((id) => LAYERS.includes(id));

let autoOn = false;
const setAuto = (on: boolean) => { autoOn = on; if (getCustom<boolean>(AUTO_KEY, false) !== on) setCustom(AUTO_KEY, on); };

function settleLeftover(): void {
  if (!getCustom<boolean>(AUTO_KEY, false)) return;
  setCustom(AUTO_KEY, false);
  if (getSetting('map.activeLayers').includes('maritime-live')) setLayer('maritime-live', false);
}
if (typeof window !== 'undefined' && !new URLSearchParams(window.location.search).has('window')) {
  if (useSettings.getState().loaded) settleLeftover();
  else { const stop = useSettings.subscribe((s) => { if (s.loaded) { stop(); settleLeftover(); } }); }
}

/** Schaltet die nativen Schiffs-Ebenen. `on`: „Live-Schiffsverkehr" an, falls keine läuft. `off`: alle aus. */
export function setRadar(on: boolean): void {
  setCustom(RADAR_KEY, on);
  setAuto(false);
  const active = getSetting('map.activeLayers');
  if (on) { if (!vesselLayersActive(active)) setLayer('maritime-live', true); return; }
  for (const id of LAYERS) if (active.includes(id)) setLayer(id, false);
}

/** Beim Öffnen der Ansicht: native Ebene einschalten, wenn der Nutzer sie nicht abgeschaltet hat. Rückgabe räumt beim Verlassen auf. */
export function enterRadarView(): () => void {
  if (getCustom<boolean>(RADAR_KEY, true) && !vesselLayersActive(getSetting('map.activeLayers'))) {
    setLayer('maritime-live', true);
    setAuto(true);
  }
  return () => {
    if (!autoOn) return;
    setAuto(false);
    setLayer('maritime-live', false);
  };
}

/* ── Betriebsart und Reviere ──────────────────────────────────────────── */
export const MODE_LABEL: Record<ModeChoice, { de: string; en: string }> = {
  auto: { de: 'Automatisch', en: 'Automatic' },
  embed: { de: 'Eingebettete Karte', en: 'Embedded map' },
  native: { de: 'Native Symbole', en: 'Native symbols' },
};

export function chooseMode(mode: ModeChoice): void {
  setMode(mode);
  toast('info', tr(`Schiffsradar: ${MODE_LABEL[mode].de}`, `Vessel radar: ${MODE_LABEL[mode].en}`));
}

/** Ausschnitt mit nativen Daten: vor Helsinki */
export const NATIVE_HOME = { id: 'fi-helsinki', de: 'Finnische Gewässer (Helsinki)', en: 'Finnish waters (Helsinki)', lat: 60.08, lon: 24.95, zoom: 9 } as const;

/** Revier wählen: Karte dorthin bewegen; die Einbettung zeigt dann genau dieses Revier */
export function goToRegion(id: EmbedRegionId): void {
  const r = regionById(id);
  if (!r) return;
  setEmbedRegion(id);
  if (!bus.has('map:flyTo')) openView('maritime');
  bus.emit('map:flyTo', { lon: r.lon, lat: r.lat, zoom: r.zoom });
}
/** Finnische Gewässer: einziges Gebiet mit nativen Daten */
export function goToNative(): void {
  setEmbedRegion(null);
  if (!bus.has('map:flyTo')) openView('maritime');
  bus.emit('map:flyTo', { lon: NATIVE_HOME.lon, lat: NATIVE_HOME.lat, zoom: NATIVE_HOME.zoom });
}
export { EMBED_REGIONS };

/** Kurze Namen der Schiffsarten für Filter und Tabelle; der volle Name der Logik steht im Tooltip */
export const CATEGORY_SHORT: Record<VesselCategory, { de: string; en: string }> = {
  cargo: { de: 'Fracht', en: 'Cargo' }, tanker: { de: 'Tanker', en: 'Tanker' }, passenger: { de: 'Passagier', en: 'Passenger' },
  fishing: { de: 'Fischerei', en: 'Fishing' }, sailing: { de: 'Segel', en: 'Sailing' }, pleasure: { de: 'Sportboot', en: 'Pleasure' },
  tug: { de: 'Schlepper', en: 'Tug' }, hsc: { de: 'Schnellfähre/HSC', en: 'High-speed' }, special: { de: 'Sonder/Behörde', en: 'Special' },
  wig: { de: 'Bodeneffekt', en: 'WIG' }, other: { de: 'Sonstige', en: 'Other' }, unknown: { de: 'Unbekannt', en: 'Unknown' }, military: { de: 'Militär', en: 'Military' },
};

/* ── Schiff als Kartenobjekt ──────────────────────────────────────────── */
export const displayName = (v: Pick<Vessel, 'name' | 'mmsi'>) => v.name ?? `MMSI ${v.mmsi}`;

/** Schlankes Kartenobjekt für Auswahl und Akte; dieselbe Kennung wie in den Ebenen (`digitraffic-ais:<mmsi>`) */
export function vesselGeoItem(v: Vessel): GeoItem {
  const p = estimatePosition(v, Date.now());
  return {
    id: v.id, layerId: 'maritime-live', lat: p?.lat ?? v.lat ?? 0, lon: p?.lon ?? v.lon ?? 0,
    title: displayName(v),
    summary: [tr(CATEGORY_LABEL[v.category].de, CATEGORY_LABEL[v.category].en), v.sogKt != null ? `${v.sogKt.toFixed(1)} kn` : null, v.destination].filter(Boolean).join(' · '),
    category: v.category, color: CATEGORY_COLOR[v.category], eventTime: v.positionAt ?? undefined, fetchedAt: v.fetchedAt,
    sourceId: v.sourceId, sourceName: SOURCE_NAME[v.sourceId] ?? v.sourceId,
    props: {
      mmsi: v.mmsi, imo: v.imo, callSign: v.callSign, shipType: v.shipType.code, sogKt: v.sogKt, cogDeg: v.cogDeg, headingDeg: v.headingDeg,
      navStatus: v.navStatus?.code ?? null, destination: v.destination, positionAt: v.positionAt, estimated: p?.estimated ?? v.outdated,
    },
  };
}

/** MMSI aus den Fenster-Props: `{ mmsi }`, das Kartenobjekt `{ item }` oder dessen Kennung */
export function mmsiOf(props: unknown): string | null {
  const p = (props ?? {}) as { mmsi?: unknown; item?: { id?: unknown; props?: { mmsi?: unknown } } };
  const direct = typeof p.mmsi === 'string' || typeof p.mmsi === 'number' ? String(p.mmsi) : typeof p.item?.props?.mmsi === 'string' || typeof p.item?.props?.mmsi === 'number' ? String(p.item.props.mmsi) : null;
  if (direct && /^\d{9}$/.test(direct.trim())) return direct.trim();
  const id = typeof p.item?.id === 'string' ? p.item.id : null;
  const m = id ? /^digitraffic-ais:(\d{9})$/.exec(id) : null;
  return m ? m[1] : null;
}

/** Fensterkennung wie beim Klick auf der Karte (`geo:<GeoItem.id>`): dasselbe Schiff öffnet kein zweites Fenster */
export const windowIdOf = (v: Pick<Vessel, 'id'>) => `geo:${v.id}`;

export function selectVessel(v: Vessel): void {
  useSelection.getState().select({ kind: 'vessel', id: v.id, label: displayName(v), item: vesselGeoItem(v) });
}
export function openVessel(v: Vessel): void {
  selectVessel(v);
  openWindow('vessel', { mmsi: v.mmsi }, { id: windowIdOf(v) });
}
export function zoomToVessel(v: Vessel): void {
  const p = estimatePosition(v, Date.now());
  if (!p) return void toast('info', tr('Keine Position bekannt.', 'No position known.'));
  if (!bus.has('map:flyTo')) openView('maritime');
  bus.emit('map:flyTo', { lon: p.lon, lat: p.lat, zoom: Math.max(11, useMap.getState().zoom) });
}
export function vesselToCase(v: Vessel): void {
  void addToCase({ kind: 'geoitem', id: v.id, label: tr(`Schiff ${displayName(v)}`, `Vessel ${displayName(v)}`), data: vesselGeoItem(v) });
}

/** Suchfeld der Ansicht fokussieren (öffnet die Ansicht bei Bedarf) */
export function focusSeaSearch(): void {
  openView('maritime');
  useSeaUi.setState({ tab: 'vessels', focusAt: Date.now() });
}
