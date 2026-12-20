/**
 * Übernahme einer Adresse samt der Orte der Umgebungssuche in eine Fallakte (bestehender oder neuer Fall).
 *
 * Abbildung im Objektmodell:
 * - Adresse → Objekt vom Typ `place` (Name = Anzeige des Geocoders, Koordinaten, Land). Eigenschaften `address`, `name`,
 *   `street`, `housenumber`, `postcode`, `city`, `place_type` nur, soweit der Geocoder sie liefert. Kennung `osm` (`way/123`),
 *   bei Geoapify zusätzlich `geoapify`.
 * - Jeder Ort → eigenes Objekt vom Typ `place`. Eigenschaften `name`, `category`, `address`, `opening_hours`, `website`,
 *   `phone`, `email`, `operator`, `cuisine` nur, wenn die Quelle sie liefert. Kennungen `osm`, `geoapify`, `webcam`.
 * - Fundstelle: je Treffer ein Quellendatensatz (`source_records`: Quelle des Quellenmanagers mit Lizenz und Namensnennung,
 *   Abrufzeit, Seite bei OpenStreetMap, Rohangaben samt Namensnennung des Anbieters) und `evidence` am neuen Objekt.
 * - Beziehung Ort → Adresse vom Typ `near` („in der Nähe von (350 m)“): Entfernung in Bezeichnung und Begründung,
 *   bestätigt, Herkunft `import`, belegt mit dem Quellendatensatz des Orts.
 * - Adresse und Orte als Fallobjekte (`case_items`, Art `entity`) und eine Fallnotiz mit der Suche.
 * - Dubletten: Ein Objekt mit derselben Kennung wird wiederverwendet und nicht verändert; die Adresse auch bei höchstens
 *   15 m Abstand und gleicher Anschrift.
 *
 * Ein Rückgängig-Schritt: Alle Schreibvorgänge tragen dieselbe Änderungsgruppe des Kerns, bei einem neuen Fall die Gruppe
 * seiner Anlage. Strg+Z nimmt Fall (falls neu), Objekte, Eigenschaften, Beziehungen, Fundstellen, Fallobjekte, Notiz und
 * die Zuordnung der gespeicherten Adresse zurück. Quellendatensätze stehen wie bei Registerimporten nicht im Protokoll.
 */
import type { Row, TableName, Where } from '@/core/contracts';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { fmtDateTime } from '@/core/format';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';
import { createCase } from '@/modules/cases/logic/cases';
import { checkExternalIds } from '@/modules/objects/logic/edit';
import { resolveObject, rowsIn } from '@/modules/objects/logic/file';
import { baseRegister, externalIds, fold } from '@/modules/objects/logic/model';
import { categoryLabel, isPoiCategory } from './categories';
import { PROVIDER_NAME } from './geocode';
import {
  hitExternalIds, metersBetween, nativeIdOf, placeExternalIds, SAME_PLACE_M, sameAddress, serialWrite, validCoord, type AddressParts,
} from './match';
import { findSaved, listSaved, type SavedAddress } from './saved';
import type { AddressHit, NearbyResult, Place, PoiCategory } from './types';

/** Höchstzahl der Orte je Übernahme; darüber die nächsten nach Entfernung, der Rest steht in `skipped`. */
export const MAX_CASE_PLACES = 1000;

export interface AddressToCaseInput {
  target: { caseId: string } | { newCase: { title: string } };
  hit: AddressHit;
  /** places = die (gefilterte) Liste, die der Nutzer sieht */
  nearby?: { result: NearbyResult; places: Place[]; radiusM: number; categories: PoiCategory[]; text?: string };
  /** Notiz des Nutzers; steht in der Fallnotiz der Übernahme */
  note?: string;
}

export interface AddressToCaseResult {
  caseId: string; caseTitle: string;
  /** Objekt der Adresse (neu oder wiederverwendet) */
  addressObjectId: string;
  /** neu angelegte Objekte (Adresse und Orte) */
  created: number;
  /** wiederverwendete Objekte mit derselben Kennung (bei der Adresse auch: gleiche Stelle und Anschrift) */
  reused: number;
  /** Objekte, die neu als Eintrag in den Fall kamen (ohne die, die schon darin standen) */
  linked: number;
  /** nicht übernommene Orte mit Grund */
  skipped: { reason: string; count: number }[];
}

export class AddressToCaseError extends Error {
  readonly field: string;
  constructor(field: string, de: string, en: string) {
    super(tr(de, en));
    this.name = 'AddressToCaseError';
    this.field = field;
  }
}

/** Orte je Schreibrunde: wenige große Aufrufe statt tausend kleiner */
const CHUNK = 250;
const MAX_VALUE = 2000;
const MAX_NOTE = 5000;
const REGISTERS = ['osm', 'geoapify', 'webcam'];
/** Eigenschaften, an denen eine Adresse wiedererkannt wird */
const ADDRESS_KEYS = ['name', 'street', 'housenumber', 'postcode', 'city'];

const iso = (t: number) => new Date(t).toISOString();
const clip = (v: string | null | undefined, max = MAX_VALUE): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};
const osmUrl = (o: { type: string; id: number }) => `https://www.openstreetmap.org/${o.type}/${o.id}`;
const keyOf = (register: string, value: string) => `${baseRegister(register)}|${fold(value)}`;
const uuid = () => crypto.randomUUID();

/** Kategorie eines einzelnen Orts (die Kategorienamen der Suche stehen in der Mehrzahl) */
const ONE: Record<PoiCategory, Bi> = {
  pizzeria: { de: 'Pizzeria', en: 'Pizzeria' }, restaurant: { de: 'Restaurant', en: 'Restaurant' }, fast_food: { de: 'Imbiss', en: 'Fast food' },
  supermarket: { de: 'Supermarkt', en: 'Supermarket' }, fuel: { de: 'Tankstelle', en: 'Fuel station' }, hotel: { de: 'Hotel', en: 'Hotel' },
  hospital: { de: 'Krankenhaus', en: 'Hospital' }, pharmacy: { de: 'Apotheke', en: 'Pharmacy' }, police: { de: 'Polizeiwache', en: 'Police station' },
  fire_station: { de: 'Feuerwehrwache', en: 'Fire station' }, ambulance_station: { de: 'Rettungswache', en: 'Ambulance station' },
  train_station: { de: 'Bahnhof', en: 'Railway station' }, stop: { de: 'Haltestelle', en: 'Stop' }, car_repair: { de: 'Werkstatt', en: 'Car repair' },
  webcam: { de: 'Öffentliche Webcam', en: 'Public webcam' },
};
const oneLabel = (c: PoiCategory) => (ONE[c] ? tr(ONE[c].de, ONE[c].en) : categoryLabel(c));

/** Einen Ort beschreibende Eigenschaften, nur soweit die Quelle sie liefert */
function placeProperties(p: Place): [string, string][] {
  const out: [string, string | null][] = [
    ['name', clip(p.name, 500)], ['category', oneLabel(p.category)], ['address', clip(p.address)], ['opening_hours', clip(p.openingHours)],
    ['website', clip(p.website)], ['phone', clip(p.phone)], ['email', clip(p.email)], ['operator', clip(p.operator)], ['cuisine', clip(p.cuisine)],
  ];
  return out.filter((x): x is [string, string] => x[1] != null);
}
function addressProperties(hit: AddressHit): [string, string][] {
  const out: [string, string | null][] = [
    ['address', clip(hit.label)], ['name', clip(hit.name, 500)], ['street', clip(hit.street)], ['housenumber', clip(hit.housenumber)],
    ['postcode', clip(hit.postcode)], ['city', clip(hit.city)], ['place_type', clip(hit.kind)],
  ];
  return out.filter((x): x is [string, string] => x[1] != null);
}
const placeName = (p: Place) => clip(p.name, 500) ?? `${oneLabel(p.category)} (${tr('ohne Namen', 'unnamed')})`;

/** Gruppe, unter der der Kern die Anlage eines Falls protokolliert hat; null, wenn das Protokoll nicht lesbar ist */
async function groupOf(caseId: string): Promise<string | null> {
  try {
    const rows = await db.list('audit_logs', {
      where: [['table_name', '=', 'cases'], ['row_id', '=', caseId], ['action', '=', 'insert']], orderBy: [{ col: 'id', desc: true }], limit: 1,
    });
    const g = rows[0]?.group_id;
    return typeof g === 'string' && g ? g : null;
  } catch (e) {
    console.error('Änderungsgruppe des neuen Falls nicht lesbar', e);
    return null;
  }
}

interface Known {
  /** `register|wert` → Objekt (verschmolzene Datensätze führen zu ihrem Objekt) */
  byKey: Map<string, Row>;
  /** Objekte mit Koordinaten im Gebiet, ohne verschmolzene */
  inArea: Row[];
}

/**
 * Vorhandene Objekte: alle im Gebiet der Übernahme (rund 110 m Rand, für die Adresse und Orte ohne Kennung), dazu Objekte
 * mit einer Kennung dieser Anbieter im weiteren Umkreis (rund 11 km Rand: auch mit ungenauen Koordinaten angelegte) und
 * ohne Koordinaten. Kennungen werden am gelesenen Wert entschieden, die Mustersuche grenzt nur ein.
 */
async function knownObjects(points: { lat: number; lon: number }[]): Promise<Known> {
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const mid = (Math.min(...lats) + Math.max(...lats)) / 2;
  const box = (deg: number): Where[] => {
    const dLon = deg / Math.max(0.05, Math.cos((mid * Math.PI) / 180));
    return [['lat', '>=', Math.min(...lats) - deg], ['lat', '<=', Math.max(...lats) + deg], ['lon', '>=', Math.min(...lons) - dLon], ['lon', '<=', Math.max(...lons) + dLon]];
  };
  const [inBox, ...withIds] = await Promise.all([
    db.list('entities', { where: box(0.001), limit: 50_000 }),
    ...REGISTERS.flatMap((r) => [
      db.list('entities', { where: [...box(0.1), ['external_ids_json', 'like', `%"${r}%`]], limit: 50_000 }),
      db.list('entities', { where: [['lat', 'isnull'], ['external_ids_json', 'like', `%"${r}%`]], limit: 50_000 }),
    ]),
  ]);
  const winners = new Map<string, Row | null>();
  const winner = async (r: Row): Promise<Row | null> => {
    if (!r.merged_into) return r;
    if (!winners.has(r.id)) winners.set(r.id, (await resolveObject(r.id))?.row ?? null);
    return winners.get(r.id)!;
  };
  const byKey = new Map<string, Row>();
  for (const r of [...inBox, ...withIds.flat()]) {
    const ids = externalIds(r).filter((x) => REGISTERS.includes(baseRegister(x.register)));
    if (!ids.length) continue;
    const target = await winner(r);
    if (!target) continue;
    for (const x of ids) {
      const key = keyOf(x.register, x.value);
      // ein eigener Datensatz geht einem verschmolzenen vor
      if (!byKey.has(key) || !r.merged_into) byKey.set(key, target);
    }
  }
  return { byKey, inArea: inBox.filter((r) => !r.merged_into && validCoord(r.lat, r.lon)) };
}

const matchKeys = (known: Known, ids: Record<string, string>): Row | null => {
  for (const [register, value] of Object.entries(ids)) {
    const hit = known.byKey.get(keyOf(register, value));
    if (hit) return hit;
  }
  return null;
};

/** Vorhandenes Objekt derselben Adresse: gleiche Kennung, sonst höchstens 15 m entfernt mit gleicher Anschrift */
async function findAddressObject(known: Known, hit: AddressHit, ids: Record<string, string>): Promise<Row | null> {
  const byId = matchKeys(known, ids);
  if (byId) return byId;
  const close = known.inArea.filter((r) => r.type === 'place' && metersBetween(r as { lat: number; lon: number }, hit) <= SAME_PLACE_M);
  if (!close.length) return null;
  const props = await rowsIn('entity_properties', 'entity_id', close.map((r) => r.id), [['key', 'in', ADDRESS_KEYS]]);
  for (const r of close) {
    const current = props.filter((p) => p.entity_id === r.id && p.valid_to == null);
    const value = (key: string) => current.find((p) => p.key === key)?.value as string | undefined;
    const osm = externalIds(r).find((x) => baseRegister(x.register) === 'osm')?.value.split('/');
    const parts: AddressParts = {
      label: r.name, name: value('name'), street: value('street'), housenumber: value('housenumber'), postcode: value('postcode'), city: value('city'),
      osm: osm?.length === 2 && Number.isFinite(Number(osm[1])) ? { type: osm[0], id: Number(osm[1]) } : null,
    };
    // Adressobjekte tragen die Anzeige des Geocoders als Namen oder Straße und Hausnummer als Eigenschaften
    if (fold(r.name ?? '') === fold(hit.label) || (parts.street && parts.housenumber && sameAddress(parts, hit))) return r;
  }
  return null;
}

interface Planned {
  place: Place;
  /** Entfernung zur Adresse in Metern */
  d: number;
  ids: Record<string, string>;
  entityId: string; name: string;
  isNew: boolean;
  recordId: string;
  /** schon Fallobjekt */
  inCase: boolean;
  /** Beziehung zur Adresse fehlt noch */
  needsRelation: boolean;
}

/** Fallnotiz: Adresse, Suche, Anbieter, Zahl der Orte, Teilergebnis */
function noteText(input: AddressToCaseInput, o: { at: number; fetchedAt: number | null; planned: Planned[]; created: number; reused: number; skipped: { reason: string; count: number }[] }): { title: string; body: string } {
  const { hit, nearby } = input;
  const lines: string[] = [];
  lines.push(tr(`Adresse: ${hit.label}`, `Address: ${hit.label}`));
  lines.push(tr(`Koordinaten: ${hit.lat.toFixed(6)}, ${hit.lon.toFixed(6)}`, `Coordinates: ${hit.lat.toFixed(6)}, ${hit.lon.toFixed(6)}`));
  const fetched = o.fetchedAt != null ? tr(`abgerufen ${fmtDateTime(o.fetchedAt)}`, `fetched ${fmtDateTime(o.fetchedAt)}`) : tr('Abrufzeit unbekannt', 'fetch time unknown');
  lines.push(tr(`Geocoder: ${PROVIDER_NAME[hit.provider] ?? hit.provider}, ${fetched}`, `Geocoder: ${PROVIDER_NAME[hit.provider] ?? hit.provider}, ${fetched}`)
    + (hit.attribution ? ` · ${hit.attribution}` : ''));
  if (!nearby) {
    lines.push(tr('Ohne Umkreissuche übernommen.', 'Added without a nearby search.'));
  } else {
    const r = nearby.result;
    const cats = nearby.categories.map((c) => categoryLabel(c)).join(', ') || '–';
    const text = nearby.text?.trim();
    lines.push(tr(`Umkreissuche vom ${fmtDateTime(r.fetchedAt)}: Radius ${Math.round(nearby.radiusM)} m; Kategorien: ${cats}`, `Nearby search of ${fmtDateTime(r.fetchedAt)}: radius ${Math.round(nearby.radiusM)} m; categories: ${cats}`)
      + (text ? tr(`; Suchtext „${text}“`, `; search text "${text}"`) : ''));
    if (r.origin) {
      const hosts = r.origin.hosts.length ? ` (${r.origin.hosts.join(', ')})` : '';
      const base = r.origin.dataAt != null ? tr(`; Datenstand OpenStreetMap ${fmtDateTime(r.origin.dataAt)}`, `; OpenStreetMap data as of ${fmtDateTime(r.origin.dataAt)}`) : '';
      lines.push(tr(`Anbieter: ${r.origin.label.de}${hosts}${base}`, `Provider: ${r.origin.label.en}${hosts}${base}`)
        + (r.origin.fromCache ? tr(' · aus dem Zwischenspeicher', ' · from cache') : ''));
    }
    if (r.stale) lines.push(tr('Hinweis: Daten aus einem veralteten Zwischenspeicher (Abruf fehlgeschlagen).', 'Note: data from an outdated cache (fetch failed).'));
    const gaps: string[] = [];
    for (const f of r.failures) gaps.push(`${f.categories.map((c) => categoryLabel(c)).join(', ')}: ${tr(f.reason.de, f.reason.en)}`);
    if (r.subset.length) gaps.push(tr(`nur Teilergebnis (Photon): ${r.subset.map((c) => categoryLabel(c)).join(', ')}`, `partial result only (Photon): ${r.subset.map((c) => categoryLabel(c)).join(', ')}`));
    const cut = Object.entries(r.truncated).filter(([, n]) => (n ?? 0) > 0).map(([c, n]) => `${categoryLabel(c as PoiCategory)} +${n}`);
    if (cut.length) gaps.push(tr(`gekappt: ${cut.join(', ')}`, `capped: ${cut.join(', ')}`));
    if (r.status === 'partial' || r.origin?.partial || gaps.length) {
      lines.push(tr(`Teilergebnis: ja${gaps.length ? ` – ${gaps.join('; ')}` : ''}`, `Partial result: yes${gaps.length ? ` – ${gaps.join('; ')}` : ''}`));
    }
    const filtered = nearby.places.length < r.places.length
      ? tr(`, davon ${nearby.places.length} in der gefilterten Liste`, `, ${nearby.places.length} of them in the filtered list`) : '';
    lines.push(tr(`Orte: ${r.places.length} gefunden${filtered}; übernommen ${o.planned.length} (${o.created} neu, ${o.reused} vorhanden)`,
      `Places: ${r.places.length} found${filtered}; added ${o.planned.length} (${o.created} new, ${o.reused} existing)`));
    for (const s of o.skipped) lines.push(tr(`Nicht übernommen: ${s.count} – ${s.reason}`, `Not added: ${s.count} – ${s.reason}`));
    const credits = [...new Set(o.planned.map((p) => p.place.attribution).filter((a) => typeof a === 'string' && a.trim()))];
    if (credits.length) lines.push(tr(`Namensnennung: ${credits.join(' · ')}`, `Attribution: ${credits.join(' · ')}`));
  }
  lines.push(tr(`Übernommen am ${fmtDateTime(o.at)}`, `Added on ${fmtDateTime(o.at)}`));
  const own = input.note?.trim();
  if (own) lines.push('', tr(`Notiz: ${own}`, `Note: ${own}`));
  const title = nearby
    ? tr(`Umkreissuche übernommen: ${hit.label}`, `Nearby search added: ${hit.label}`)
    : tr(`Adresse übernommen: ${hit.label}`, `Address added: ${hit.label}`);
  return { title: title.slice(0, 300), body: lines.join('\n') };
}

/**
 * Übernimmt die Adresse und die gezeigten Orte der Umgebungssuche in einen Fall (siehe Kopf der Datei). Wirft
 * `AddressToCaseError` bei ungültiger Eingabe oder fehlendem Fall, `CaseInputError` bei ungültigem Titel und bei einem
 * Fehler des Kerns während des Schreibens; Geschriebenes wird dann wieder entfernt (gelingt das nicht, nennt die Meldung es).
 * `onProgress(done, total)` zählt Adresse und Orte.
 */
export async function addressToCase(input: AddressToCaseInput, onProgress?: (done: number, total: number) => void): Promise<AddressToCaseResult> {
  const { hit } = input;
  if (!hit || !validCoord(hit.lat, hit.lon) || typeof hit.label !== 'string' || !hit.label.trim()) {
    throw new AddressToCaseError('hit', 'Die Adresse hat keine gültigen Koordinaten oder keine Anschrift.', 'The address has no valid coordinates or no address text.');
  }
  const target = input.target;
  const newTitle = 'newCase' in target ? target.newCase?.title?.trim() ?? '' : null;
  if (newTitle === '') throw new AddressToCaseError('title', 'Der Titel des neuen Falls fehlt.', 'The title of the new case is missing.');
  if (input.note && input.note.trim().length > MAX_NOTE) throw new AddressToCaseError('note', `Die Notiz ist länger als ${MAX_NOTE} Zeichen.`, `The note is longer than ${MAX_NOTE} characters.`);
  return serialWrite(() => transfer(input, newTitle, onProgress));
}

async function transfer(input: AddressToCaseInput, newTitle: string | null, onProgress?: (done: number, total: number) => void): Promise<AddressToCaseResult> {
  const { hit, nearby } = input;
  const at = Date.now();
  let existingCase: Row | null = null;
  if ('caseId' in input.target) {
    existingCase = await db.get('cases', input.target.caseId);
    if (!existingCase) throw new AddressToCaseError('caseId', 'Den gewählten Fall gibt es nicht mehr.', 'The selected case no longer exists.');
  }

  /* 1. Orte auswählen: gültig, je Kennung einmal, die nächsten zuerst, höchstens MAX_CASE_PLACES */
  const skippedBy = new Map<string, number>();
  const skip = (reason: string, n = 1) => { if (n > 0) skippedBy.set(reason, (skippedBy.get(reason) ?? 0) + n); };
  const seen = new Set<string>();
  const usable: { place: Place; d: number }[] = [];
  let invalid = 0;
  let twice = 0;
  for (const p of nearby?.places ?? []) {
    if (!p || typeof p.id !== 'string' || !validCoord(p.lat, p.lon) || !isPoiCategory(p.category)) { invalid++; continue; }
    if (seen.has(p.id)) { twice++; continue; }
    seen.add(p.id);
    usable.push({ place: p, d: metersBetween(hit, p) });
  }
  usable.sort((a, b) => a.d - b.d || (a.place.name ?? '').localeCompare(b.place.name ?? ''));
  const taken = usable.slice(0, MAX_CASE_PLACES);
  const REASON = {
    invalid: tr('ungültige Koordinaten oder Kategorie', 'invalid coordinates or category'),
    twice: tr('doppelt in der Liste (gleiche Kennung oder dasselbe Objekt)', 'listed twice (same identifier or same object)'),
    limit: tr(`Obergrenze von ${MAX_CASE_PLACES} Orten je Übernahme; die ${MAX_CASE_PLACES} nächsten wurden übernommen`,
      `limit of ${MAX_CASE_PLACES} places per transfer; the ${MAX_CASE_PLACES} closest were added`),
    self: tr('ist die gesuchte Adresse selbst', 'is the searched address itself'),
  };
  skip(REASON.invalid, invalid);
  skip(REASON.limit, usable.length - taken.length);

  /* 2. Vorhandene Objekte: Adresse und Orte */
  const known = await knownObjects([hit, ...taken.map((t) => t.place)]);
  const addrIds = checkExternalIds(hitExternalIds(hit));
  const addressRow = await findAddressObject(known, hit, addrIds);
  const addressId = (addressRow?.id as string | undefined) ?? uuid();
  const addressNew = !addressRow;
  if (addressNew) for (const [r, v] of Object.entries(addrIds)) known.byKey.set(keyOf(r, v), { id: addressId, type: 'place', name: hit.label });

  const used = new Set<string>([addressId]);
  const batch: Row[] = [];
  const planned: Planned[] = [];
  for (const { place, d } of taken) {
    const ids = checkExternalIds(placeExternalIds(place));
    let row = matchKeys(known, ids);
    if (!row && !Object.keys(ids).length && place.name) {
      // ohne dauerhafte Kennung: gleicher Name an derselben Stelle (vorhanden oder schon in dieser Übernahme)
      const same = (r: Row) => r.type === 'place' && fold(r.name ?? '') === fold(place.name!) && metersBetween(r as { lat: number; lon: number }, place) <= SAME_PLACE_M;
      row = batch.find(same) ?? known.inArea.find(same) ?? null;
    }
    if (row?.id === addressId) { skip(REASON.self); continue; }
    if (row && used.has(row.id)) { twice++; continue; }
    const isNew = !row;
    const entityId = (row?.id as string | undefined) ?? uuid();
    used.add(entityId);
    const name = isNew ? placeName(place) : String(row!.name ?? placeName(place));
    if (isNew) {
      const pseudo = { id: entityId, type: 'place', name, lat: place.lat, lon: place.lon };
      for (const [r, v] of Object.entries(ids)) known.byKey.set(keyOf(r, v), pseudo);
      batch.push(pseudo);
    }
    const fetchedAt = Number.isFinite(place.fetchedAt) ? place.fetchedAt : nearby!.result.fetchedAt;
    planned.push({
      place, d, ids, entityId, name, isNew, recordId: `${place.sourceId}:${nativeIdOf(place.id)}@${iso(fetchedAt)}`, inCase: false, needsRelation: true,
    });
  }
  skip(REASON.twice, twice);

  // gespeicherte Adresse: wird dem Fall zugeordnet (Fehler beim Lesen verhindern die Übernahme nicht)
  let saved: SavedAddress | undefined;
  try { saved = findSaved(hit, await listSaved()); } catch (e) { console.error('Gespeicherte Adressen nicht lesbar', e); }

  const total = planned.length + 1;
  onProgress?.(0, total);

  /* 3. Was im Fall und an der Adresse schon steht (vor dem Anlegen eines Falls: ein Lesefehler hinterlässt nichts) */
  const inCase = new Set<string>();
  const nearAddress = new Set<string>();
  if (existingCase) {
    for (const r of await db.list('case_items', { where: [['case_id', '=', existingCase.id], ['kind', '=', 'entity']], limit: 50_000 })) if (r.ref_id) inCase.add(r.ref_id);
  }
  if (!addressNew) {
    for (const r of await db.list('relationships', { where: [['to_id', '=', addressId], ['type', '=', 'near']], limit: 50_000 })) nearAddress.add(r.from_id);
  }
  for (const p of planned) {
    p.inCase = inCase.has(p.entityId);
    p.needsRelation = !nearAddress.has(p.entityId);
  }

  /* 4. Fall und Änderungsgruppe */
  let caseRow: Row;
  let group: string;
  if (existingCase) {
    caseRow = existingCase;
    group = uuid();
  } else {
    caseRow = await createCase({ title: newTitle! });
    // Die Anlage des Falls hat der Kern unter eigener Gruppe protokolliert: alles Weitere kommt in dieselbe
    group = (await groupOf(caseRow.id)) ?? uuid();
  }
  const caseId = caseRow.id as string;

  /* 5. Schreiben, in Runden je CHUNK Orte */
  const createdRows: { table: TableName; id: string }[] = [];
  let locationBefore: { id: string; caseId: string | null } | null = null;
  const write = async (table: TableName, rows: Row[], opts: { system?: boolean; track?: boolean } = {}) => {
    if (!rows.length) return;
    await rpc('repo.upsert_many', { table, rows, ...(opts.system ? { actor: 'system' as const } : { group }) });
    if (opts.track) createdRows.push(...rows.map((r) => ({ table, id: r.id as string })));
  };
  const radiusText = nearby ? `${Math.round(nearby.radiusM)} m` : '';
  const geocoder = PROVIDER_NAME[hit.provider] ?? hit.provider;
  let linked = 0;
  try {
    /* Adresse */
    const native = hit.osm ? `${hit.osm.type}/${hit.osm.id}` : nativeIdOf(hit.id);
    const hitFetched = typeof hit.fetchedAt === 'number' && Number.isFinite(hit.fetchedAt) ? hit.fetchedAt : null;
    const addressRecord = `${hit.provider}:${native}@${iso(hitFetched ?? at)}`;
    const addressOrigin = hit.osm ? `osm:${native}` : `${hit.provider}:${native}`;
    await write('source_records', [{
      id: addressRecord, source_id: hit.provider, native_id: `${native}@${iso(hitFetched ?? at)}`, url: hit.osm ? osmUrl(hit.osm) : null, title: hit.label,
      published_at: null, fetched_at: hitFetched ?? at, origin_key: addressOrigin,
      raw_json: { hit, provider: geocoder, attribution: hit.attribution ?? null, fetchedAtKnown: hitFetched != null },
    }], { system: true });
    const addressName = hit.label.trim().slice(0, 500);
    if (addressNew) {
      const country = typeof hit.country === 'string' && /^[A-Z]{2}$/.test(hit.country) ? hit.country : null;
      const aliases = saved && fold(saved.label) !== fold(addressName) ? [saved.label] : [];
      await write('entities', [{
        id: addressId, type: 'place', name: addressName, aliases_json: aliases, description: null, country, lat: hit.lat, lon: hit.lon,
        external_ids_json: addrIds, origin: 'import',
      }], { track: true });
      await write('entity_properties', addressProperties(hit).map(([key, value]) => ({
        id: uuid(), entity_id: addressId, key, value, valid_from: null, valid_to: null, source_record_id: addressRecord, origin: 'import',
      })));
      await write('evidence', [{ id: uuid(), entity_id: addressId, source_record_id: addressRecord, url: hit.osm ? osmUrl(hit.osm) : null, origin_key: addressOrigin }], { track: true });
    }
    if (!inCase.has(addressId)) {
      await write('case_items', [{
        id: uuid(), case_id: caseId, kind: 'entity', ref_id: addressId, label: addressRow ? String(addressRow.name ?? addressName) : addressName,
        payload_json: { origin: 'address-search', role: 'address', address: hit.label, lat: hit.lat, lon: hit.lon },
      }], { track: true });
      linked++;
    }
    if (saved) {
      if (!saved.caseId) {
        locationBefore = { id: saved.id, caseId: null };
        await write('locations', [{ id: saved.id, case_id: caseId }]);
      } else if (saved.caseId !== caseId) {
        const there = await db.list('case_items', { where: [['case_id', '=', caseId], ['kind', '=', 'location'], ['ref_id', '=', saved.id]], limit: 1 });
        if (!there.length) await write('case_items', [{ id: uuid(), case_id: caseId, kind: 'location', ref_id: saved.id, label: saved.label, payload_json: null }], { track: true });
      }
    }
    onProgress?.(1, total);

    /* Orte */
    for (let i = 0; i < planned.length; i += CHUNK) {
      const part = planned.slice(i, i + CHUNK);
      await write('source_records', part.map((p) => ({
        id: p.recordId, source_id: p.place.sourceId, native_id: p.recordId.slice(p.place.sourceId.length + 1), url: p.place.osmUrl, title: p.place.name ?? p.name,
        published_at: null, fetched_at: Number.isFinite(p.place.fetchedAt) ? p.place.fetchedAt : nearby!.result.fetchedAt,
        origin_key: p.place.osmKey ?? p.place.id,
        raw_json: {
          place: p.place, provider: p.place.sourceName, attribution: p.place.attribution,
          search: { center: nearby!.result.center, radiusM: nearby!.radiusM, categories: nearby!.categories, text: nearby!.text ?? null, at: nearby!.result.fetchedAt },
        },
      })), { system: true });
      const fresh = part.filter((p) => p.isNew);
      await write('entities', fresh.map((p) => ({
        id: p.entityId, type: 'place', name: p.name, aliases_json: [], description: null, country: null, lat: p.place.lat, lon: p.place.lon,
        external_ids_json: p.ids, origin: 'import',
      })), { track: true });
      await write('entity_properties', fresh.flatMap((p) => placeProperties(p.place).map(([key, value]) => ({
        id: uuid(), entity_id: p.entityId, key, value, valid_from: null, valid_to: null, source_record_id: p.recordId, origin: 'import',
      }))));
      await write('evidence', fresh.map((p) => ({
        id: uuid(), entity_id: p.entityId, source_record_id: p.recordId, url: p.place.osmUrl, origin_key: p.place.osmKey ?? p.place.id,
      })), { track: true });
      const rels = part.filter((p) => p.needsRelation).map((p) => {
        const m = Math.round(p.d);
        return {
          p, row: {
            id: uuid(), from_id: p.entityId, to_id: addressId, type: 'near', label: tr(`in der Nähe von (${m} m)`, `near (${m} m)`),
            status: 'confirmed', origin: 'import', confidence: null, valid_from: null, valid_to: null,
            rationale: tr(
              `Entfernung ${m} m (Großkreis zwischen den Koordinaten von ${p.place.sourceName} und ${geocoder}); Umkreissuche ${radiusText} vom ${fmtDateTime(nearby!.result.fetchedAt)}`,
              `Distance ${m} m (great circle between the coordinates of ${p.place.sourceName} and ${geocoder}); nearby search ${radiusText} of ${fmtDateTime(nearby!.result.fetchedAt)}`,
            ),
          },
        };
      });
      await write('relationships', rels.map((r) => r.row), { track: true });
      await write('evidence', rels.map(({ p, row }) => ({
        id: uuid(), relationship_id: row.id, source_record_id: p.recordId, url: p.place.osmUrl, origin_key: p.place.osmKey ?? p.place.id,
      })), { track: true });
      const items = part.filter((p) => !p.inCase).map((p) => ({
        id: uuid(), case_id: caseId, kind: 'entity', ref_id: p.entityId, label: p.name,
        payload_json: { origin: 'address-search', role: 'nearby', category: p.place.category, distanceM: Math.round(p.d) },
      }));
      await write('case_items', items, { track: true });
      linked += items.length;
      onProgress?.(1 + Math.min(planned.length, i + CHUNK), total);
    }

    /* Fallnotiz */
    const skipped = [...skippedBy].map(([reason, count]) => ({ reason, count }));
    const created = (addressNew ? 1 : 0) + planned.filter((p) => p.isNew).length;
    const reused = (addressNew ? 0 : 1) + planned.filter((p) => !p.isNew).length;
    const { title, body } = noteText(input, { at, fetchedAt: hitFetched, planned, created: planned.filter((p) => p.isNew).length, reused: planned.filter((p) => !p.isNew).length, skipped });
    await write('notes', [{ id: uuid(), case_id: caseId, kind: 'note', title, body, entity_id: addressId, document_id: null, status: null }], { track: true });

    for (const table of ['entities', 'entity_properties', 'relationships', 'evidence', 'case_items', 'notes', 'source_records', ...(saved ? ['locations'] : [])]) {
      bus.emit('data:changed', { table });
    }
    bus.emit('case:changed', { caseId });
    return { caseId, caseTitle: String(caseRow.title ?? ''), addressObjectId: addressId, created, reused, linked, skipped };
  } catch (e) {
    const cause = e instanceof Error ? e.message : String(e);
    const clean = await rollback(createdRows, locationBefore, existingCase ? null : caseId, group);
    bus.emit('data:changed', { table: '*' });
    if (existingCase) bus.emit('case:changed', { caseId });
    throw clean
      ? new AddressToCaseError('write', `Übernahme abgebrochen (${cause}). Bereits Geschriebenes wurde wieder entfernt.`, `Transfer aborted (${cause}). What was already written has been removed.`)
      : new AddressToCaseError('write', `Übernahme abgebrochen (${cause}). Ein Teil steht schon im Fall; Strg+Z nimmt ihn zurück.`, `Transfer aborted (${cause}). Part of it is already in the case; Ctrl+Z reverts it.`);
  }
}

/** Nimmt eine abgebrochene Übernahme zurück, in derselben Änderungsgruppe. true = alles entfernt. */
async function rollback(rows: { table: TableName; id: string }[], location: { id: string; caseId: string | null } | null, newCaseId: string | null, group: string): Promise<boolean> {
  try {
    for (const r of [...rows].reverse()) await rpc('repo.delete', { table: r.table, id: r.id, group });
    if (location) await rpc('repo.upsert', { table: 'locations', row: { id: location.id, case_id: location.caseId }, group });
    if (newCaseId) await rpc('repo.delete', { table: 'cases', id: newCaseId, group });
    return true;
  } catch (e) {
    console.error('Abgebrochene Übernahme nicht vollständig zurückgenommen', e);
    return false;
  }
}
