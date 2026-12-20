/**
 * Tabellenansicht des Object Explorer: Spaltenauswahl, Mehrfachfilter, Sortierung, seitenweise. Gefiltert, sortiert und
 * gezählt wird im Kern (gebundene Parameter), damit 100.000 Objekte nie als Ganzes in die Oberfläche geladen werden.
 */
import type { Row, Where } from '@/core/contracts';
import { db } from '@/core/db';
import type { Bi } from '@/core/types';
import { rowsIn } from './file';
import { externalIds, isCurrent, objectRefs, OBJECT_TYPES, propertyLabel } from './model';
import type { ExternalId, ObjectRef } from './types';

export interface ObjectColumn {
  /** Spalte der Tabelle `entities`, `ext:<register>` für eine Kennung oder `prop:<schlüssel>` für eine Eigenschaft */
  id: string;
  label: Bi;
  sortable: boolean;
  /** standardmäßig sichtbar */
  initial: boolean;
}

export const BASE_COLUMNS: ObjectColumn[] = [
  { id: 'name', label: { de: 'Bezeichnung', en: 'Name' }, sortable: true, initial: true },
  { id: 'type', label: { de: 'Kategorie', en: 'Category' }, sortable: true, initial: true },
  { id: 'country', label: { de: 'Land', en: 'Country' }, sortable: true, initial: true },
  { id: 'distinction', label: { de: 'Unterscheidung', en: 'Distinction' }, sortable: false, initial: true },
  { id: 'aliases', label: { de: 'Alternative Namen', en: 'Alternative names' }, sortable: false, initial: false },
  { id: 'description', label: { de: 'Beschreibung', en: 'Description' }, sortable: false, initial: false },
  { id: 'ext:wikidata', label: { de: 'Wikidata-ID', en: 'Wikidata id' }, sortable: false, initial: false },
  { id: 'ext:lei', label: { de: 'LEI', en: 'LEI' }, sortable: false, initial: true },
  { id: 'origin', label: { de: 'Herkunft', en: 'Origin' }, sortable: true, initial: true },
  { id: 'updated_at', label: { de: 'Geändert', en: 'Changed' }, sortable: true, initial: true },
  { id: 'created_at', label: { de: 'Angelegt', en: 'Created' }, sortable: true, initial: false },
  { id: 'id', label: { de: 'Objekt-ID', en: 'Object id' }, sortable: false, initial: false },
];
const SORTABLE = new Set(BASE_COLUMNS.filter((c) => c.sortable).map((c) => c.id));

/** Spalte für eine Eigenschaft, z. B. `propertyColumn('legal_form')` */
export const propertyColumn = (key: string): ObjectColumn => ({ id: `prop:${key}`, label: propertyLabel(key), sortable: false, initial: false });

export interface ObjectFilter {
  /** Kategorien (Objekttypen); mehrere sind Alternativen */
  types?: string[];
  countries?: string[];
  origins?: string[];
  /** Teil der Bezeichnung, ohne Groß-/Kleinschreibung (ASCII). `%` und `_` wirken als Platzhalter: Der Kern kennt kein ESCAPE. */
  nameContains?: string;
  /** Teil eines alternativen Namens */
  aliasContains?: string;
  /** nur Objekte mit dieser Kennung (`wikidata`, `lei` …) oder ohne sie (`!lei`) */
  hasExternalId?: string[];
  /** nur Objekte mit oder ohne Koordinaten */
  located?: boolean;
  /** nur Objekte mit KI-Zusammenfassung */
  hasAiSummary?: boolean;
  updatedFrom?: number; updatedTo?: number;
  createdFrom?: number; createdTo?: number;
  /** auf diese Objekte beschränken, z. B. Treffer einer Suche (höchstens 5000) */
  ids?: string[];
}

export interface ObjectQuery {
  filter?: ObjectFilter;
  sort?: { column: string; desc?: boolean }[];
  /** Seite ab 0 */
  page?: number;
  /** 1 bis 1000, Standard 100 */
  pageSize?: number;
  /** Eigenschaften, die als Spalten mitkommen sollen (`prop:<schlüssel>` ohne Präfix) */
  propertyKeys?: string[];
  /** Betrachtungszeitpunkt für Eigenschaften */
  at?: number;
  /** false spart die Gesamtzählung (beim Blättern) */
  count?: boolean;
}

export interface ObjectTableRow {
  id: string; ref: ObjectRef;
  name: string; type: string; typeLabel: Bi; country: string | null;
  distinction: string[];
  aliases: string[]; description: string | null;
  externalIds: ExternalId[];
  origin: string; createdAt: number; updatedAt: number;
  lat: number | null; lon: number | null;
  hasAiSummary: boolean;
  /** derzeit geltende Werte der angefragten Eigenschaften; mehrere Werte bleiben nebeneinander stehen */
  properties: Record<string, string[]>;
  row: Row;
}
export interface ObjectPage {
  rows: ObjectTableRow[];
  /** Gesamtzahl der passenden Objekte; null, wenn nicht gezählt */
  total: number | null;
  page: number; pageSize: number; hasMore: boolean;
  /** tatsächlich angewandte Bedingungen (zur Anzeige und für Tests) */
  where: Where[];
}

const clean = (list?: string[]) => [...new Set((list ?? []).map((x) => x.trim()).filter(Boolean))];

/** Übersetzt die Filter in Bedingungen für `repo.list`. Verschmolzene Datensätze erscheinen nie. */
export function objectWhere(filter: ObjectFilter = {}): Where[] {
  const where: Where[] = [['merged_into', 'isnull']];
  const types = clean(filter.types);
  const countries = clean(filter.countries).map((c) => c.toUpperCase());
  const origins = clean(filter.origins);
  if (types.length) where.push(['type', 'in', types]);
  if (countries.length) where.push(['country', 'in', countries]);
  if (origins.length) where.push(['origin', 'in', origins]);
  if (filter.nameContains?.trim()) where.push(['name', 'like', `%${filter.nameContains.trim()}%`]);
  if (filter.aliasContains?.trim()) where.push(['aliases_json', 'like', `%${filter.aliasContains.trim()}%`]);
  for (const entry of clean(filter.hasExternalId)) {
    // „ohne Kennung“ (`!lei`) kann der Kern nicht ausdrücken; `queryObjects` prüft das an der geladenen Seite nach
    if (entry.startsWith('!')) continue;
    const register = entry.toLowerCase().replace(/[^a-z0-9:_-]/g, '');
    // Schlüssel stehen in Anführungszeichen im gespeicherten JSON; ohne den Doppelpunkt träfe auch ein gleichlautender Wert
    if (register) where.push(['external_ids_json', 'like', `%"${register}":%`]);
  }
  if (filter.located === true) where.push(['lat', 'notnull'], ['lon', 'notnull']);
  if (filter.located === false) where.push(['lat', 'isnull']);
  if (filter.hasAiSummary === true) where.push(['ai_summary', 'notnull'], ['ai_summary', '!=', '']);
  if (filter.hasAiSummary === false) where.push(['ai_summary', 'isnull']);
  if (filter.updatedFrom != null) where.push(['updated_at', '>=', filter.updatedFrom]);
  if (filter.updatedTo != null) where.push(['updated_at', '<', filter.updatedTo]);
  if (filter.createdFrom != null) where.push(['created_at', '>=', filter.createdFrom]);
  if (filter.createdTo != null) where.push(['created_at', '<', filter.createdTo]);
  if (filter.ids) where.push(['id', 'in', [...new Set(filter.ids)].slice(0, 5000)]);
  return where;
}

/** Eine Seite der Objekttabelle. Wirft bei einem Fehler des Kerns; eine leere Seite heißt „keine Objekte“. */
export async function queryObjects(q: ObjectQuery = {}): Promise<ObjectPage> {
  const pageSize = Math.min(1000, Math.max(1, Math.floor(q.pageSize ?? 100)));
  const page = Math.max(0, Math.floor(q.page ?? 0));
  const filter = q.filter ?? {};
  // „ohne Kennung“ kann der Kern nicht ausdrücken (kein NOT LIKE): Die Bedingung wird an der Seite nachgeprüft.
  // Eine Seite kann dann kürzer sein als `pageSize`, und `total` bleibt null, statt eine falsche Zahl zu nennen.
  const without = clean(filter.hasExternalId).filter((x) => x.startsWith('!')).map((x) => x.slice(1).toLowerCase());
  const where = objectWhere(filter);
  if (filter.ids && !filter.ids.length) return { rows: [], total: 0, page, pageSize, hasMore: false, where };
  const orderBy = (q.sort ?? []).filter((s) => SORTABLE.has(s.column)).map((s) => ({ col: s.column, desc: !!s.desc }));
  // Gleichstand immer gleich auflösen, sonst wechseln gleichnamige Objekte beim Blättern die Seite
  if (!orderBy.length) orderBy.push({ col: 'name', desc: false });
  orderBy.push({ col: 'id', desc: false });

  const [found, total] = await Promise.all([
    db.list('entities', { where, orderBy, limit: pageSize + 1, offset: page * pageSize }),
    q.count === false || without.length ? null : db.count('entities', where),
  ]);
  const hasMore = found.length > pageSize;
  let rows = found.slice(0, pageSize);
  if (without.length) rows = rows.filter((r) => { const ids = externalIds(r); return without.every((w) => !ids.some((x) => x.register === w)); });

  const keys = clean(q.propertyKeys);
  const props = keys.length ? await rowsIn('entity_properties', 'entity_id', rows.map((r) => r.id), [['key', 'in', keys]]) : [];
  const at = q.at ?? Date.now();
  const refs = objectRefs(rows);
  return {
    rows: rows.map((r): ObjectTableRow => {
      const ref = refs.get(r.id)!;
      const properties: Record<string, string[]> = {};
      for (const p of props) {
        if (p.entity_id !== r.id || !isCurrent(p.valid_from, p.valid_to, at)) continue;
        const list = (properties[p.key] ??= []);
        if (!list.includes(p.value)) list.push(p.value);
      }
      return {
        id: r.id, ref, name: r.name, type: r.type, typeLabel: ref.typeLabel, country: r.country ?? null, distinction: ref.distinction,
        aliases: Array.isArray(r.aliases_json) ? r.aliases_json : [], description: r.description ?? null, externalIds: externalIds(r),
        origin: r.origin ?? 'manual', createdAt: r.created_at, updatedAt: r.updated_at, lat: r.lat ?? null, lon: r.lon ?? null,
        hasAiSummary: typeof r.ai_summary === 'string' && r.ai_summary.trim() !== '', properties, row: r,
      };
    }),
    total, page, pageSize, hasMore, where,
  };
}

/** Wert einer Spalte als Text, für Anzeige und Export */
export function cellText(row: ObjectTableRow, columnId: string): string {
  if (columnId.startsWith('ext:')) return row.externalIds.filter((x) => x.register === columnId.slice(4)).map((x) => x.value).join(', ');
  if (columnId.startsWith('prop:')) return (row.properties[columnId.slice(5)] ?? []).join(' | ');
  switch (columnId) {
    case 'name': return row.name;
    case 'type': return row.type;
    case 'country': return row.country ?? '';
    case 'distinction': return row.distinction.join(' · ');
    case 'aliases': return row.aliases.join(' | ');
    case 'description': return row.description ?? '';
    case 'origin': return row.origin;
    case 'updated_at': return new Date(row.updatedAt).toISOString();
    case 'created_at': return new Date(row.createdAt).toISOString();
    case 'id': return row.id;
    default: return '';
  }
}

/** Zeilen für den Export der sichtbaren Spalten (z. B. mit `toCsv` aus `@/core/export`) */
export const tableExport = (rows: ObjectTableRow[], columns: ObjectColumn[], label: (c: ObjectColumn) => string): Row[] =>
  rows.map((r) => Object.fromEntries(columns.map((c) => [label(c), cellText(r, c.id)])));

/** Werte für die Filterauswahl: vorhandene Kategorien mit Anzahl. Je Typ eine Zählung im Kern. */
export async function typeCounts(): Promise<{ type: string; label: Bi; count: number }[]> {
  const counts = await Promise.all(Object.entries(OBJECT_TYPES).map(async ([type, label]) => ({
    type, label, count: await db.count('entities', [['merged_into', 'isnull'], ['type', '=', type]]),
  })));
  return counts.filter((c) => c.count > 0);
}
