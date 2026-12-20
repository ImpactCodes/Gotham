/** Gemeinsame Begriffe der Objektakten: Typen, Kennungen, Eigenschaften, Unterscheidung gleichnamiger Objekte. */
import type { Row } from '@/core/contracts';
import { bi, tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import type { Bi } from '@/core/types';
import { OBJECT_TYPES, objectTypeLabel } from '@/modules/graph/logic/model';
import type { ExternalId, ObjectRef, SourceRef } from './types';

export { OBJECT_TYPES, objectTypeLabel };
export const OBJECT_TYPE_IDS = Object.keys(OBJECT_TYPES);
/** Typ für neue Objekte: nur Werte der gemeinsamen Liste. Unbekanntes wird nicht stillschweigend umgedeutet. */
export const isObjectType = (type: unknown): type is string => typeof type === 'string' && type in OBJECT_TYPES;
/** Organisationen im weiteren Sinn (Abschnitt „Zugehörige Organisationen“ der Akte) */
export const ORGANIZATION_TYPES = ['organization', 'company', 'authority'];

/** Register, die je Objekt genau eine Kennung vergeben (wie im Kern, `UNIQUE_IDS`) */
export const UNIQUE_REGISTERS = ['lei', 'wikidata'];

const REGISTERS: Record<string, { label: string; url?: (v: string) => string }> = {
  wikidata: { label: 'Wikidata', url: (v) => `https://www.wikidata.org/wiki/${encodeURIComponent(v)}` },
  lei: { label: 'LEI', url: (v) => `https://api.gleif.org/api/v1/lei-records/${encodeURIComponent(v)}` },
  gnd: { label: 'GND', url: (v) => `https://d-nb.info/gnd/${encodeURIComponent(v)}` },
  viaf: { label: 'VIAF', url: (v) => `https://viaf.org/viaf/${encodeURIComponent(v)}` },
  isni: { label: 'ISNI' },
  hrb: { label: 'Handelsregister' },
  bic: { label: 'BIC' },
};

/**
 * Register ohne Zählzusatz: Hält ein Objekt nach einer Verschmelzung zwei Nummern desselben Registers, führt der Kern die
 * zweite unter `hrb#2`.
 */
export const baseRegister = (register: string) => register.trim().toLowerCase().replace(/#\d+$/, '');

/** Kennungen eines Objekts aus `external_ids_json`, nach Register sortiert. Der Registername gilt ohne Groß-/Kleinschreibung. */
export function externalIds(row: Row | null | undefined): ExternalId[] {
  const raw = row?.external_ids_json;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>)
    .flatMap(([key, v]): ExternalId[] => {
      const value = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
      const register = key.trim().toLowerCase();
      if (!value || !register) return [];
      const base = baseRegister(register);
      const known = REGISTERS[base];
      const nth = /#(\d+)$/.exec(register)?.[1];
      const label = known?.label ?? (nth ? key.trim().replace(/#\d+$/, '') : key.trim());
      return [{ register, label: nth ? `${label} (${nth})` : label, value, url: known?.url?.(value) ?? null, unique: UNIQUE_REGISTERS.includes(register) }];
    })
    .sort((a, b) => Number(b.unique) - Number(a.unique) || a.register.localeCompare(b.register));
}
export const externalIdOf = (row: Row | null | undefined, register: string): string | null =>
  externalIds(row).find((x) => x.register === register.toLowerCase())?.value ?? null;

/** Bezeichnungen der Eigenschaften, die Importe schreiben. Andere Schlüssel werden unverändert gezeigt. */
export const PROPERTY_LABELS: Record<string, Bi> = {
  name: { de: 'Bezeichnung laut Quelle', en: 'Name according to source' },
  description: { de: 'Beschreibung laut Quelle', en: 'Description according to source' },
  country: { de: 'Land', en: 'Country' },
  instance_of: { de: 'Ist ein(e)', en: 'Instance of' },
  legal_form: { de: 'Rechtsform', en: 'Legal form' },
  legal_form_code: { de: 'Rechtsform (ELF-Code)', en: 'Legal form (ELF code)' },
  register_number: { de: 'Registernummer', en: 'Register number' },
  register_authority: { de: 'Registerstelle (GLEIF-Code)', en: 'Registration authority (GLEIF code)' },
  jurisdiction: { de: 'Rechtsordnung', en: 'Jurisdiction' },
  category: { de: 'Kategorie', en: 'Category' },
  status: { de: 'Status des Rechtsträgers', en: 'Entity status' },
  registration_status: { de: 'Status der LEI-Registrierung', en: 'LEI registration status' },
  corroboration: { de: 'Prüfgrad der Angaben', en: 'Corroboration level' },
  founded: { de: 'Gründung', en: 'Founded' },
  dissolved: { de: 'Auflösung', en: 'Dissolved' },
  lei_registered: { de: 'LEI erstmals vergeben', en: 'LEI first issued' },
  lei_renewal: { de: 'LEI zu erneuern bis', en: 'LEI renewal due' },
  headquarters: { de: 'Sitz', en: 'Headquarters' },
  address_legal: { de: 'Rechtliche Anschrift', en: 'Legal address' },
  address_headquarters: { de: 'Anschrift der Hauptverwaltung', en: 'Headquarters address' },
  website: { de: 'Website', en: 'Website' },
  parent: { de: 'Muttergesellschaft', en: 'Parent organisation' },
  ultimate_parent: { de: 'Oberste Muttergesellschaft', en: 'Ultimate parent' },
  owner: { de: 'Eigentümer', en: 'Owned by' },
  subsidiary: { de: 'Tochtergesellschaft', en: 'Subsidiary' },
  position: { de: 'Amt oder Funktion', en: 'Position held' },
  member_of: { de: 'Mitglied von', en: 'Member of' },
  industry: { de: 'Branche', en: 'Industry' },
  official_name: { de: 'Amtliche Bezeichnung', en: 'Official name' },
  bic: { de: 'BIC', en: 'BIC' },
  wikipedia_de: { de: 'Wikipedia-Artikel (deutsch)', en: 'Wikipedia article (German)' },
  wikipedia_en: { de: 'Wikipedia-Artikel (englisch)', en: 'Wikipedia article (English)' },
  // Adresssuche und Umgebungssuche (Übernahme in Fallakten, `address/logic/to-case.ts`)
  address: { de: 'Anschrift', en: 'Address' },
  street: { de: 'Straße', en: 'Street' },
  housenumber: { de: 'Hausnummer', en: 'House number' },
  postcode: { de: 'Postleitzahl', en: 'Postcode' },
  city: { de: 'Ort', en: 'City' },
  place_type: { de: 'Art laut Geocoder', en: 'Type according to geocoder' },
  opening_hours: { de: 'Öffnungszeiten', en: 'Opening hours' },
  phone: { de: 'Telefon', en: 'Phone' },
  email: { de: 'E-Mail', en: 'Email' },
  operator: { de: 'Betreiber', en: 'Operator' },
  cuisine: { de: 'Küche', en: 'Cuisine' },
};
export const propertyLabel = (key: string): Bi => PROPERTY_LABELS[key] ?? { de: key, en: key };

/** Eigenschaften, von denen zur selben Zeit nur ein Wert gelten kann. Mehrere verschiedene geltende Werte sind ein Widerspruch. */
export const SINGLE_VALUED = new Set([
  'name', 'country', 'legal_form', 'legal_form_code', 'register_number', 'jurisdiction', 'status', 'registration_status', 'founded', 'dissolved',
  'headquarters', 'lei_registered',
]);

/** Vergleichsform für Namen und Werte: ohne Groß-/Kleinschreibung, Akzente und doppelte Leerzeichen */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss').replace(/\s+/g, ' ').trim();

/**
 * Vergleichsform eines Eigenschaftswerts über Quellen hinweg: Wikidata nennt verknüpfte Einträge als „München (Q1726)“,
 * GLEIF als „München“. Die angehängte Kennung ändert nichts an der Aussage.
 */
export const comparable = (value: string) => fold(value.replace(/\s*\(Q\d+\)\s*$/, ''));

const shortDate = (t: unknown) => (typeof t === 'number' && Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null);

/** Merkmale eines Objekts in der Reihenfolge, in der sie gleichnamige Objekte trennen */
function traits(row: Row): string[][] {
  const ids = externalIds(row);
  return [
    [bi(objectTypeLabel(row.type ?? 'custom'))],
    row.country ? [String(row.country).toUpperCase()] : [],
    ids.map((x) => `${x.label} ${x.value}`),
    typeof row.description === 'string' && row.description.trim() ? [row.description.trim().slice(0, 80)] : [],
    shortDate(row.created_at) ? [`${tr('angelegt', 'created')} ${shortDate(row.created_at)}`] : [],
    [`ID ${String(row.id).slice(0, 8)}`],
  ];
}

/**
 * Unterscheidungsmerkmale für eine Liste von Objekten. Typ, Land und Kennungen stehen immer da. Tragen zwei Objekte
 * denselben Namen und sind darin gleich, kommen Beschreibung, Anlagedatum und zuletzt der Anfang der Objekt-ID dazu,
 * bis sie sich unterscheiden. Namen allein beweisen keine Identität.
 */
export function distinguish(rows: Row[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const byName = new Map<string, Row[]>();
  for (const r of rows) {
    const key = fold(String(r.name ?? ''));
    byName.set(key, [...(byName.get(key) ?? []), r]);
  }
  for (const group of byName.values()) {
    const all = group.map(traits);
    for (let depth = 3; depth <= 6; depth++) {
      const labels = all.map((t) => t.slice(0, depth).flat().join(' · '));
      if (depth === 6 || new Set(labels).size === labels.length) {
        group.forEach((r, i) => out.set(r.id, all[i].slice(0, depth).flat()));
        break;
      }
    }
  }
  return out;
}

export function objectRef(row: Row, distinction?: string[]): ObjectRef {
  return {
    id: row.id, name: row.name ?? '', type: row.type ?? 'custom', typeLabel: objectTypeLabel(row.type ?? 'custom'),
    country: row.country ?? null, distinction: distinction ?? traits(row).slice(0, 3).flat(), origin: row.origin ?? 'manual',
  };
}
/** Objektverweise für mehrere Zeilen; gleichnamige bleiben unterscheidbar. */
export function objectRefs(rows: Row[]): Map<string, ObjectRef> {
  const marks = distinguish(rows);
  return new Map(rows.map((r) => [r.id, objectRef(r, marks.get(r.id))]));
}

/** Kennung und Version eines Quellendatensatzes aus `native_id` („W38…@2026-09-01T15:35:21Z“) */
export const splitNativeId = (nativeId: string): { id: string; version: string | null } => {
  const at = nativeId.indexOf('@');
  return at < 0 ? { id: nativeId, version: null } : { id: nativeId.slice(0, at), version: nativeId.slice(at + 1) };
};

export function sourceRef(record: Row): SourceRef {
  const def = registry.sources.get(record.source_id);
  const nativeId = splitNativeId(String(record.native_id ?? '')).id;
  return {
    recordId: record.id, sourceId: record.source_id, sourceName: def?.name ?? record.source_id,
    license: def?.license ?? null, attribution: def?.attribution ?? null,
    nativeId, url: record.url ?? null, title: record.title ?? null,
    publishedAt: record.published_at ?? null, fetchedAt: record.fetched_at ?? null,
    originKey: record.origin_key ?? `${record.source_id}:${nativeId}`,
  };
}

/** Gilt die Angabe zum Zeitpunkt `at`? Fehlende Grenzen sind offen. */
export const isCurrent = (validFrom: number | null | undefined, validTo: number | null | undefined, at: number) =>
  (validFrom == null || validFrom <= at) && (validTo == null || validTo > at);
