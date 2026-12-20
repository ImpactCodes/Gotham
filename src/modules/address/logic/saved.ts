/**
 * Gespeicherte Adressen der Adresssuche.
 *
 * Ablage: Tabelle `locations` (kind `place`, favorite 1), damit sie auch als gespeicherte Orte auf der Karte erscheinen.
 * `name` ist die Bezeichnung des Nutzers, `address` die Anzeige des Anbieters, `note` die Notiz, `case_id` der Fall.
 * Herkunft, Treffer des Anbieters und gespeicherte Umkreissuche stehen als GeoJSON-Fremdfeld `gotham` im Punkt
 * `geometry_json` (`{ type: 'Point', coordinates, gotham: { origin: 'address-search', hit, search } }`); die Karte zeichnet
 * Punkte nicht als Fläche und liest das Feld nicht.
 *
 * Jede Änderung ist im Kern protokolliert: Strg+Z (`audit.undo`) bringt eine gelöschte Adresse samt Notiz zurück.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { isPoiCategory } from './categories';
import { hitTitle, isGeoProvider, metersBetween, SAME_PLACE_M, sameAddress, serialWrite, validCoord } from './match';
import { isValidRadius } from './nearby';
import type { AddressHit, PoiCategory } from './types';

/** Herkunftsmerkmal gespeicherter Adressen in `locations.geometry_json.gotham.origin` */
export const SAVED_ORIGIN = 'address-search';

export interface SavedSearch { radiusM: number; categories: PoiCategory[]; text?: string }
export interface SavedAddress {
  id: string;
  /** Bezeichnung des Nutzers */
  label: string;
  /** vollständige Anzeige des Anbieters */
  address: string;
  lat: number; lon: number;
  note?: string;
  /** Fall, dem die Adresse zugeordnet ist (Übernahme in eine Fallakte) */
  caseId?: string | null;
  /** mitgespeicherte Umkreissuche */
  search?: SavedSearch;
  /** Geocoder, der den Treffer geliefert hat */
  provider?: string;
  createdAt: number; updatedAt: number;
  /** Treffer des Anbieters beim Speichern (für erneutes Öffnen und die Dublettenprüfung) */
  hit?: AddressHit;
}

export class SavedAddressError extends Error {
  readonly field: string;
  constructor(field: string, de: string, en: string) {
    super(tr(de, en));
    this.name = 'SavedAddressError';
    this.field = field;
  }
}

const MAX_LABEL = 300;
const MAX_NOTE = 5000;
const MAX_TEXT = 200;

interface SavedMeta { origin: typeof SAVED_ORIGIN; v: 1; hit: AddressHit; search?: SavedSearch }

/* ── Prüfen und Umwandeln ─────────────────────────────────────────────── */
function cleanLabel(label: unknown): string {
  const v = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim() : '';
  if (!v) throw new SavedAddressError('label', 'Die Bezeichnung fehlt.', 'The label is missing.');
  if (v.length > MAX_LABEL) throw new SavedAddressError('label', `Die Bezeichnung ist länger als ${MAX_LABEL} Zeichen.`, `The label is longer than ${MAX_LABEL} characters.`);
  return v;
}
function cleanNote(note: unknown): string | null {
  const v = typeof note === 'string' ? note.trim() : '';
  if (v.length > MAX_NOTE) throw new SavedAddressError('note', `Die Notiz ist länger als ${MAX_NOTE} Zeichen.`, `The note is longer than ${MAX_NOTE} characters.`);
  return v || null;
}
/** Gespeicherte Umkreissuche prüfen. Ohne gültige Kategorie gibt es keine Suche: null entfernt sie. */
function cleanSearch(s: SavedSearch): SavedSearch | null {
  const categories = [...new Set(Array.isArray(s?.categories) ? s.categories : [])].filter(isPoiCategory);
  if (!categories.length) return null;
  if (!isValidRadius(s.radiusM)) throw new SavedAddressError('search', 'Der Radius der Umkreissuche ist ungültig (50 m bis 20 km).', 'The search radius is invalid (50 m to 20 km).');
  const text = typeof s.text === 'string' ? s.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
  return { radiusM: Math.round(s.radiusM), categories, ...(text ? { text } : {}) };
}
/** Was sich wiederherstellen lässt, wenn ein gespeicherter Eintrag gelesen wird; Fremdes fällt weg. */
function readSearch(s: unknown): SavedSearch | undefined {
  if (!s || typeof s !== 'object') return undefined;
  try { return cleanSearch(s as SavedSearch) ?? undefined; } catch { return undefined; }
}
function checkHit(hit: AddressHit): void {
  if (!hit || !validCoord(hit.lat, hit.lon)) throw new SavedAddressError('hit', 'Der Treffer hat keine gültigen Koordinaten.', 'The hit has no valid coordinates.');
  if (!isGeoProvider(hit.provider)) throw new SavedAddressError('hit', `Unbekannter Anbieter „${String(hit.provider)}“.`, `Unknown provider "${String(hit.provider)}".`);
  if (typeof hit.label !== 'string' || !hit.label.trim()) throw new SavedAddressError('hit', 'Der Treffer hat keine Anschrift.', 'The hit has no address.');
}

/** Treffer ohne Laufzeitreste, wie er gespeichert wird */
const snapshot = (hit: AddressHit): AddressHit => JSON.parse(JSON.stringify(hit)) as AddressHit;

function geometry(lat: number, lon: number, meta: SavedMeta): Row {
  return { type: 'Point', coordinates: [lon, lat], gotham: meta };
}
function metaOf(row: Row): SavedMeta | null {
  const g = row?.geometry_json;
  const m = g && typeof g === 'object' ? (g as Row).gotham : null;
  if (!m || m.origin !== SAVED_ORIGIN || !m.hit || !isGeoProvider(m.hit.provider) || typeof m.hit.label !== 'string') return null;
  return m as SavedMeta;
}

/** Zeile aus `locations` als gespeicherte Adresse; null, wenn sie keine ist */
export function toSaved(row: Row): SavedAddress | null {
  const meta = metaOf(row);
  if (!meta || row.kind !== 'place' || !validCoord(row.lat, row.lon)) return null;
  const search = readSearch(meta.search);
  return {
    id: row.id, label: row.name, address: row.address ?? meta.hit.label, lat: row.lat, lon: row.lon,
    ...(row.note ? { note: row.note } : {}), caseId: row.case_id ?? null, ...(search ? { search } : {}),
    provider: meta.hit.provider, createdAt: row.created_at, updatedAt: row.updated_at, hit: meta.hit,
  };
}

/** Alle gespeicherten Adressen, zuletzt geänderte zuerst. Wirft bei einem Fehler des Kerns. */
export async function listSaved(): Promise<SavedAddress[]> {
  const rows = await db.list('locations', {
    where: [['kind', '=', 'place'], ['geometry_json', 'like', `%${SAVED_ORIGIN}%`]], orderBy: [{ col: 'updated_at', desc: true }], limit: 20_000,
  });
  return rows.flatMap((r) => toSaved(r) ?? []);
}

/* ── Liste als Hook ───────────────────────────────────────────────────── */
interface SavedState { items: SavedAddress[]; status: 'loading' | 'ok' | 'error'; error?: string }
const useSavedStore = create<SavedState>(() => ({ items: [], status: 'loading' }));

let loadSeq = 0;
let watchers = 0;
let unwatch: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

async function load(): Promise<void> {
  const seq = ++loadSeq;
  try {
    const items = await listSaved();
    if (seq === loadSeq) useSavedStore.setState({ items, status: 'ok', error: undefined });
  } catch (e) {
    // Die letzte Liste bleibt sichtbar, der Fehler steht daneben
    if (seq === loadSeq) useSavedStore.setState({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}
const reload = () => { void load(); };

function watch(): () => void {
  if (watchers++ === 0) {
    void load();
    // Speichern, Löschen, Rückgängig und Übernahmen in Fälle (auch aus anderen Fenstern) laden die Liste neu
    unwatch = bus.on('data:changed', (p) => {
      if (p.table !== 'locations' && p.table !== '*') return;
      if (timer) return;
      timer = setTimeout(() => { timer = null; void load(); }, 50);
    });
  }
  return () => {
    if (--watchers > 0) return;
    unwatch?.();
    unwatch = null;
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

/** Gespeicherte Adressen, aktuell gehalten. Bei einem Ladefehler bleibt die letzte Liste stehen (`status: 'error'`). */
export function useSavedAddresses(): { items: SavedAddress[]; status: 'loading' | 'ok' | 'error'; error?: string; reload: () => void } {
  const items = useSavedStore((s) => s.items);
  const status = useSavedStore((s) => s.status);
  const error = useSavedStore((s) => s.error);
  useEffect(() => watch(), []);
  return { items, status, error, reload };
}

/** Eintrag sofort in der Liste zeigen oder entfernen (das Neuladen nach `data:changed` folgt). */
function putLocal(s: SavedAddress | null, removeId?: string): void {
  useSavedStore.setState((st) => {
    const rest = st.items.filter((x) => x.id !== (s?.id ?? removeId));
    return { items: s ? [s, ...rest] : rest };
  });
}

/* ── Suchen ───────────────────────────────────────────────────────────── */
/**
 * Gespeicherter Eintrag zu einem Treffer: derselbe Datensatz des Anbieters, oder höchstens 15 m entfernt mit gleicher
 * Anschrift (Straße, Hausnummer, Postleitzahl oder Ort; zwei verschieden benannte Orte im selben Haus bleiben getrennt).
 */
export function findSaved(hit: AddressHit, items: SavedAddress[]): SavedAddress | undefined {
  if (!hit || !validCoord(hit.lat, hit.lon)) return undefined;
  const byId = items.find((s) => s.hit?.id === hit.id);
  if (byId) return byId;
  return items.find((s) => validCoord(s.lat, s.lon) && metersBetween(s, hit) <= SAME_PLACE_M
    && sameAddress(s.hit ?? { label: s.address }, hit));
}

/**
 * Treffer zum erneuten Öffnen und Suchen: der gespeicherte Treffer des Anbieters an der gespeicherten Stelle. Die
 * Bezeichnung des Nutzers steht in `s.label`, nicht im Treffer (sonst ginge sie beim nächsten Speichern als Name des
 * Anbieters in den Datensatz).
 */
export function savedToHit(s: SavedAddress): AddressHit {
  if (s.hit && isGeoProvider(s.hit.provider)) return { ...s.hit, lat: s.lat, lon: s.lon, label: s.address || s.hit.label };
  // Nur für Einträge ohne gespeicherten Treffer (von Hand gebaut): Anbieter, soweit bekannt; Namensnennung fehlt dann
  return {
    id: `saved:${s.id}`, provider: isGeoProvider(s.provider) ? s.provider : 'nominatim', label: s.address, name: s.label, lat: s.lat, lon: s.lon,
    attribution: '',
  };
}

/* ── Schreiben ────────────────────────────────────────────────────────── */
/**
 * Speichert einen Treffer. Gibt es ihn schon (siehe `findSaved`), wird der vorhandene Eintrag aktualisiert: Anschrift,
 * Stelle und Treffer des Anbieters werden erneuert, Bezeichnung, Notiz und Suche nur, wenn sie angegeben sind.
 * Eine Suche ohne Kategorie entfernt die gespeicherte Suche. Wirft `SavedAddressError` bei ungültiger Eingabe.
 */
export async function saveAddress(hit: AddressHit, opts: { label?: string; note?: string; search?: SavedSearch } = {}): Promise<SavedAddress> {
  checkHit(hit);
  const label = opts.label !== undefined ? cleanLabel(opts.label) : undefined;
  const note = opts.note !== undefined ? cleanNote(opts.note) : undefined;
  const search = opts.search !== undefined ? cleanSearch(opts.search) : undefined;
  return serialWrite(async () => {
    const existing = findSaved(hit, await listSaved());
    const keepSearch = search === undefined ? existing?.search : search ?? undefined;
    const meta: SavedMeta = { origin: SAVED_ORIGIN, v: 1, hit: snapshot(hit), ...(keepSearch ? { search: keepSearch } : {}) };
    const row: Row = {
      address: hit.label.trim(), lat: hit.lat, lon: hit.lon, kind: 'place', favorite: 1, geometry_json: geometry(hit.lat, hit.lon, meta),
    };
    if (existing) {
      row.id = existing.id;
      if (label !== undefined) row.name = label;
      if (note !== undefined) row.note = note;
    } else {
      row.name = label ?? cleanLabel(hitTitle(hit).slice(0, MAX_LABEL));
      row.note = note ?? null;
    }
    const saved = toSaved(await db.save('locations', row));
    if (!saved) throw new Error(tr('Die Adresse wurde gespeichert, ist aber nicht lesbar.', 'The address was saved but cannot be read.'));
    putLocal(saved);
    return saved;
  });
}

/** Ändert Bezeichnung, Notiz (leer entfernt sie) oder gespeicherte Suche (ohne Kategorie entfernt). */
export async function updateSavedAddress(id: string, patch: { label?: string; note?: string; search?: SavedSearch }): Promise<SavedAddress> {
  const label = patch.label !== undefined ? cleanLabel(patch.label) : undefined;
  const note = patch.note !== undefined ? cleanNote(patch.note) : undefined;
  const search = patch.search !== undefined ? cleanSearch(patch.search) : undefined;
  return serialWrite(async () => {
    const row = await db.get('locations', id);
    const current = row ? toSaved(row) : null;
    if (!row || !current) throw new SavedAddressError('id', 'Die gespeicherte Adresse gibt es nicht mehr.', 'The saved address no longer exists.');
    const out: Row = { id };
    if (label !== undefined && label !== current.label) out.name = label;
    if (note !== undefined && note !== (current.note ?? null)) out.note = note;
    if (search !== undefined) {
      const meta = metaOf(row)!;
      const { search: _old, ...rest } = meta;
      out.geometry_json = geometry(current.lat, current.lon, { ...rest, ...(search ? { search } : {}) });
    }
    if (Object.keys(out).length === 1) return current;
    const saved = toSaved(await db.save('locations', out));
    if (!saved) throw new Error(tr('Die Adresse wurde geändert, ist aber nicht lesbar.', 'The address was changed but cannot be read.'));
    putLocal(saved);
    return saved;
  });
}

/** Löscht eine gespeicherte Adresse (protokolliert; Strg+Z stellt sie wieder her). Andere Orte der Tabelle bleiben unberührt. */
export async function removeSavedAddress(id: string): Promise<void> {
  return serialWrite(async () => {
    const row = await db.get('locations', id);
    if (!row) { putLocal(null, id); return; }
    if (!toSaved(row)) throw new SavedAddressError('id', 'Dieser Ort ist keine gespeicherte Adresse der Adresssuche.', 'This place is not a saved address of the address search.');
    await db.remove('locations', id);
    putLocal(null, id);
  });
}
