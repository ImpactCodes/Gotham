/**
 * Zustand der Adress- und Umgebungssuche, gemeinsam für Ansicht `address` und Panel `address`.
 *
 * Regeln aus S-DE: `geocode` nur auf Eingabetaste oder Schaltfläche (Nominatim verbietet Autovervollständigung);
 * Ausfälle, gesperrte Anbieter und „keine Treffer“ bleiben getrennte Zustände; Verzeichnisse werden nie abgerufen.
 */
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { getSetting, setSetting } from '@/core/settings';
import { isAbort } from '@/core/source';
import { openView, openWindow, toast, useMap } from '@/core/store';
import { showOnMap } from '@/core/actions';
import { tr } from '@/core/i18n';
import {
  ALL_CATEGORIES, checkRadius, geocode, isPoiCategory, nearby, nearbyItems, PUBLIC_FACILITIES, RADII, savedToHit, showAddressOnMap, type AddressHit,
  type GeocodeResult, type NearbyResult, type Place, type PoiCategory, type SavedAddress, type SavedSearch,
} from './logic';

export interface Center { lat: number; lon: number; label: string; kind: 'address' | 'map' }

/**
 * Dialoge der Adresssuche. `save`: neue Adresse speichern · `edit`: gespeicherte Adresse bearbeiten oder entfernen ·
 * `case`: Adresse (und gefundene Orte) in eine Fallakte übernehmen; mit `place` nur dieser eine Ort samt Suchadresse.
 */
export type AddressDialog =
  | { kind: 'save'; hit: AddressHit }
  | { kind: 'edit'; saved: SavedAddress }
  | { kind: 'case'; hit: AddressHit; place?: Place };

interface AddressState {
  query: string;
  onlyGermany: boolean;
  geocoding: boolean;
  geo: GeocodeResult | null;
  geoError: string | null;
  selectedHit: string | null;
  /** Gewählte Adresse als Ganzes (auch aus einer gespeicherten Adresse); null bei Kartenmitte oder ohne Wahl */
  hit: AddressHit | null;
  center: Center | null;
  radius: number;
  customRadius: boolean;
  searching: boolean;
  near: NearbyResult | null;
  nearError: string | null;
  /** Filter der Ergebnisliste */
  filterCats: PoiCategory[];
  filterText: string;
  sort: 'distance' | 'name';
  activePlace: string | null;
  /** Verzeichnissuche */
  dirName: string;
  dirPlace: string;
  tab: AddressTab;
  /** offener Dialog (je Fenster einer, siehe `useOwnsDialogs` in dialogs.tsx) */
  dialog: AddressDialog | null;
  /** Filter und Sortierung der Liste „Gespeicherte Adressen“ */
  savedText: string;
  savedSort: 'updated' | 'name';
}

export type AddressTab = 'nearby' | 'saved' | 'directory';

const savedCats = (): PoiCategory[] => {
  const list = getSetting('address.categories').filter(isPoiCategory);
  return list.length ? list : PUBLIC_FACILITIES;
};

export const useAddress = create<AddressState>(() => ({
  query: '', onlyGermany: false, geocoding: false, geo: null, geoError: null, selectedHit: null, hit: null, center: null,
  radius: getSetting('address.radiusM') || 1000, customRadius: false, searching: false, near: null, nearError: null,
  filterCats: [], filterText: '', sort: 'distance', activePlace: null, dirName: '', dirPlace: '', tab: 'nearby',
  dialog: null, savedText: '', savedSort: 'updated',
}));

/** Gewählte Kategorien: Einstellung `address.categories`, ohne Wahl die öffentlichen Einrichtungen */
export const getCategories = (): PoiCategory[] => savedCats();
export function setCategories(cats: PoiCategory[]): void {
  setSetting('address.categories', ALL_CATEGORIES.filter((c) => cats.includes(c)));
}
export function setRadius(m: number, custom = false): void {
  useAddress.setState({ radius: m, customRadius: custom });
  if (Number.isFinite(m)) setSetting('address.radiusM', Math.round(m));
}

let geoAbort: AbortController | null = null;
let nearAbort: AbortController | null = null;

/** Adresssuche, nur auf ausdrückliche Auslösung */
export async function searchAddress(): Promise<void> {
  const { query, onlyGermany, geocoding } = useAddress.getState();
  if (geocoding) return;
  geoAbort?.abort();
  const ctrl = new AbortController();
  geoAbort = ctrl;
  useAddress.setState({ geocoding: true, geoError: null });
  try {
    const geo = await geocode(query, { signal: ctrl.signal, country: onlyGermany ? 'DE' : undefined, limit: 10 });
    useAddress.setState({ geo, selectedHit: null });
    // Eindeutiger Treffer: Karte fliegt sofort hin; bei Namensvettern wählt der Nutzer
    if (geo.status === 'ok' && geo.hits.length === 1 && !geo.ambiguous) pickHit(geo.hits[0]);
  } catch (e) {
    if (!isAbort(e)) useAddress.setState({ geoError: e instanceof Error ? e.message : String(e) });
  } finally {
    if (geoAbort === ctrl) { geoAbort = null; useAddress.setState({ geocoding: false }); }
  }
}

const hitLabel = (h: AddressHit) => h.name ?? h.label.split(',')[0];

/** Bricht eine laufende Umgebungssuche ab, deren Ergebnis sonst zu einem anderen Mittelpunkt gehören würde */
function dropNearby(): void {
  nearAbort?.abort();
  nearAbort = null;
}

export function pickHit(hit: AddressHit): void {
  dropNearby();
  useAddress.setState((s) => ({
    selectedHit: hit.id, hit, searching: false, center: { lat: hit.lat, lon: hit.lon, label: hit.label, kind: 'address' }, near: null, nearError: null, activePlace: null,
    dirPlace: s.dirPlace || hit.city || hit.county || '',
  }));
  if (!bus.has('map:flyTo')) openView('address');
  showAddressOnMap(hit);
}

/** Mittelpunkt aus der Kartenmitte (ohne Adresssuche) */
export function takeMapCenter(): void {
  const [lon, lat] = useMap.getState().center;
  dropNearby();
  useAddress.setState({
    selectedHit: null, hit: null, searching: false, near: null, nearError: null, activePlace: null,
    center: { lat, lon, label: tr(`Kartenmitte ${lat.toFixed(5)}, ${lon.toFixed(5)}`, `Map centre ${lat.toFixed(5)}, ${lon.toFixed(5)}`), kind: 'map' },
  });
}

/** Mittelpunkt entfernen (Kreuz an der Mittelpunktzeile) */
export function clearCenter(): void {
  dropNearby();
  useAddress.setState({ center: null, hit: null, searching: false, near: null, nearError: null, activePlace: null });
}

/** Filter der Ergebnisliste (Kategorie und Text); Liste und Karte zeigen dieselbe Auswahl. */
export function placeMatches(p: Place, cats: readonly PoiCategory[], text: string): boolean {
  const q = text.trim().toLowerCase();
  return (!cats.length || cats.includes(p.category))
    && (!q || `${p.name ?? ''} ${p.address ?? ''} ${p.operator ?? ''} ${p.cuisine ?? ''}`.toLowerCase().includes(q));
}

/** Die Orte, die Liste und Karte gerade zeigen (gleicher Filter), nach Entfernung wie vom Anbieter sortiert */
export const visiblePlaces = (near: NearbyResult | null, cats: readonly PoiCategory[], text: string): Place[] =>
  near ? near.places.filter((p) => placeMatches(p, cats, text)) : [];

/** Liegt die Umkreissuche um genau diese Adresse? (Sonst gehören ihre Orte nicht zu ihr.) */
export const nearbyBelongsTo = (near: NearbyResult | null, hit: AddressHit | null): boolean =>
  !!near && !!hit && Math.abs(near.center.lat - hit.lat) < 1e-6 && Math.abs(near.center.lon - hit.lon) < 1e-6;

/**
 * Aktuelle Umkreissuche zum Mitspeichern: nach einer Suche deren Radius und die wirksamen Kategorien (Listenfilter, sonst
 * die gesuchten) samt Suchtext; vor einer Suche Radius und Kategorien der Auswahl. Ohne Kategorien gibt es nichts zu speichern.
 */
export function currentSearch(): SavedSearch | undefined {
  const { near, radius, filterCats, filterText } = useAddress.getState();
  const text = filterText.trim() || undefined;
  if (near) {
    const categories = filterCats.length ? near.categories.filter((c) => filterCats.includes(c)) : near.categories;
    return categories.length ? { radiusM: near.radiusM, categories, ...(text ? { text } : {}) } : undefined;
  }
  const categories = getCategories();
  return categories.length && Number.isFinite(radius) ? { radiusM: radius, categories } : undefined;
}

/**
 * Gespeicherte Adresse öffnen: Bereich „Adresssuche“, Karte fliegt hin; mit gespeicherter Umkreissuche werden
 * Radius und Kategorien übernommen, die Suche läuft erneut (frische Daten) und der Suchtext filtert danach die Liste.
 */
export async function openSaved(s: SavedAddress, rerun = true): Promise<void> {
  const hit = savedToHit(s);
  useAddress.setState({ tab: 'nearby', query: s.address, geo: null, geoError: null });
  pickHit(hit);
  const search = s.search;
  if (!search) return;
  setRadius(search.radiusM, !(RADII as readonly number[]).includes(search.radiusM));
  const cats = search.categories.filter(isPoiCategory);
  if (cats.length) setCategories(cats);
  if (!rerun || !cats.length) return;
  await searchNearby();
  // nur, wenn inzwischen nichts anderes gewählt wurde
  if (useAddress.getState().hit === hit && search.text) useAddress.setState({ filterText: search.text });
}

export const openDialog = (dialog: AddressDialog | null) => useAddress.setState({ dialog });

/**
 * Wer im Fenster die Dialoge zeigt: die zuerst eingebundene Adresssuche oder ein Ortsfenster. So erscheint ein Dialog
 * nie doppelt, auch wenn Panel, Ansicht und Ortsfenster gleichzeitig offen sind.
 */
export const useDialogHost = create<{ owner: number | null }>(() => ({ owner: null }));

/**
 * Dialog zur gewählten Adresse (Palette und Knöpfe): `save` speichern oder, wenn schon gespeichert, bearbeiten;
 * `case` in eine Fallakte übernehmen. Ohne gewählte Adresse ein Hinweis; false = nichts geöffnet.
 */
export function requestAddressDialog(kind: 'save' | 'case'): boolean {
  const { hit } = useAddress.getState();
  if (!hit) {
    toast('info', tr('Zuerst eine Adresse suchen und aus den Treffern wählen.', 'Search for an address and choose it from the results first.'));
    useAddress.setState({ tab: 'nearby' });
    openView('address');
    return false;
  }
  if (useDialogHost.getState().owner == null) openView('address');
  openDialog(kind === 'save' ? { kind: 'save', hit } : { kind: 'case', hit });
  return true;
}

/** Zeichnet die gefilterten Treffer auf die Karte (leere Auswahl entfernt die Ergebnisebene). */
function drawNearby(near: NearbyResult | null, cats: readonly PoiCategory[], text: string, label: string): void {
  if (!near?.places.length) return;
  const shown = near.places.filter((p) => placeMatches(p, cats, text));
  showOnMap(nearbyItems({ ...near, places: shown }), label);
}

export async function searchNearby(): Promise<void> {
  const { center, radius, searching } = useAddress.getState();
  if (!center || searching) return;
  const cats = getCategories();
  let r: number;
  try { r = checkRadius(radius); } catch (e) { useAddress.setState({ nearError: e instanceof Error ? e.message : String(e) }); return; }
  nearAbort?.abort();
  const ctrl = new AbortController();
  nearAbort = ctrl;
  useAddress.setState({ searching: true, nearError: null, filterCats: [], filterText: '', activePlace: null });
  try {
    const near = await nearby(center, r, cats, { signal: ctrl.signal, lang: getSetting('general.language') });
    useAddress.setState({ near });
    drawNearby(near, [], '', tr(`Umgebung: ${center.label}`, `Nearby: ${center.label}`));
  } catch (e) {
    if (!isAbort(e)) useAddress.setState({ nearError: e instanceof Error ? e.message : String(e) });
  } finally {
    if (nearAbort === ctrl) { nearAbort = null; useAddress.setState({ searching: false }); }
  }
}

export function cancelNearby(): void { nearAbort?.abort(); }

export function focusPlace(p: Place): void {
  useAddress.setState({ activePlace: p.id });
  bus.emit('map:flyTo', { lon: p.lon, lat: p.lat, zoom: Math.max(16, useMap.getState().zoom), marker: true, label: p.name ?? undefined });
}

/** Fenster `poi` mit allen Angaben eines Orts; ein gemeinsames Fenster folgt der Auswahl (Angaben stehen in den Props) */
export function openPlace(p: Place): void {
  openWindow('poi', { place: p }, { id: 'poi', title: p.name ?? undefined });
}

/** Verzeichnissuche mit Name und Ort vorbelegen und den Bereich zeigen */
export function prepareDirectory(name: string, place: string): void {
  useAddress.setState({ dirName: name, dirPlace: place, tab: 'directory' });
  openView('address');
}

export const placeLabel = hitLabel;

/* Karte folgt dem Listenfilter: Wer in der Ergebnisliste nur Feuerwehr, Polizei und Krankenhäuser wählt, sieht auf der Karte auch nur diese. */
let filterTimer: ReturnType<typeof setTimeout> | null = null;
useAddress.subscribe((st, prev) => {
  if (st.filterCats === prev.filterCats && st.filterText === prev.filterText) return;
  if (filterTimer) clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    filterTimer = null;
    const { near, center, filterCats, filterText } = useAddress.getState();
    if (center) drawNearby(near, filterCats, filterText, tr(`Umgebung: ${center.label}`, `Nearby: ${center.label}`));
  }, 150);
});
