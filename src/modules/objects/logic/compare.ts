/** Vergleichsansicht: mehrere Objektakten nebeneinander, je Zeile ein Merkmal mit den Werten aller Objekte. */
import { tr } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { loadObject, type LoadOptions } from './file';
import { fold, propertyLabel, UNIQUE_REGISTERS } from './model';
import type { ObjectFile, ObjectRef } from './types';

export const MAX_COMPARE = 6;

export interface CompareRow {
  /** `field:<name>`, `ext:<register>`, `prop:<schlüssel>` oder `count:<abschnitt>` */
  id: string;
  label: Bi;
  group: 'core' | 'ids' | 'properties' | 'counts';
  /** Werte je Objekt in der Reihenfolge von `objects`; leere Liste = keine Angabe */
  values: string[][];
  /** same: alle haben denselben Wert · different: Werte weichen ab · partial: nicht alle haben eine Angabe */
  state: 'same' | 'different' | 'partial' | 'empty';
  /** Verschiedene Werte in einem Register, das je Objekt genau eine Kennung vergibt: sicher verschiedene Objekte */
  rulesOutIdentity: boolean;
}

export interface Comparison {
  objects: ObjectFile[];
  /** angefragte Kennungen, zu denen es kein Objekt gibt */
  missing: string[];
  rows: CompareRow[];
  /** Objekte, mit denen mindestens zwei der verglichenen Objekte eine bestätigte Beziehung haben */
  sharedNeighbors: { object: ObjectRef; linkedTo: string[] }[];
  /** Dokumente, die bei mindestens zwei der Objekte als Fundstelle dienen */
  sharedDocuments: { id: string; title: string; in: string[] }[];
  /** Quellen, auf die sich mindestens zwei der Akten stützen: gemeinsame Herkunft, keine unabhängige Bestätigung */
  sharedSources: { sourceId: string; sourceName: string; in: string[] }[];
  /** Mindestens ein Merkmal schließt aus, dass es sich um dasselbe Objekt handelt. */
  distinctForSure: boolean;
}

function stateOf(values: string[][]): CompareRow['state'] {
  const filled = values.filter((v) => v.length);
  if (!filled.length) return 'empty';
  if (filled.length < values.length) return 'partial';
  const keys = new Set(filled.map((v) => v.map(fold).sort().join('\u0000')));
  return keys.size === 1 ? 'same' : 'different';
}

/**
 * Vergleicht 2 bis 6 Objekte. Doppelt genannte Kennungen zählen einmal; verschmolzene Datensätze werden zu ihrem
 * Objekt aufgelöst. Wirft bei weniger als zwei Objekten.
 */
export async function compare(ids: string[], opts: LoadOptions = {}): Promise<Comparison> {
  const wanted = [...new Set(ids)].slice(0, MAX_COMPARE);
  if (wanted.length < 2) throw new Error(tr('Zum Vergleichen sind mindestens zwei Objekte nötig.', 'Comparing needs at least two objects.'));
  const loaded = await Promise.all(wanted.map((id) => loadObject(id, opts)));
  const missing = wanted.filter((_, i) => !loaded[i]);
  const objects = [...new Map(loaded.filter((o): o is ObjectFile => !!o).map((o) => [o.id, o])).values()];

  const rows: CompareRow[] = [];
  const add = (id: string, label: Bi, group: CompareRow['group'], pick: (o: ObjectFile) => string[], unique = false) => {
    const values = objects.map((o) => pick(o).filter((v) => v !== ''));
    const state = stateOf(values);
    if (state !== 'empty' || group === 'core') rows.push({ id, label, group, values, state, rulesOutIdentity: unique && state === 'different' });
  };
  add('field:name', { de: 'Bezeichnung', en: 'Name' }, 'core', (o) => [o.name]);
  add('field:type', { de: 'Kategorie', en: 'Category' }, 'core', (o) => [o.type]);
  add('field:country', { de: 'Land', en: 'Country' }, 'core', (o) => (o.country ? [o.country] : []));
  add('field:aliases', { de: 'Alternative Namen', en: 'Alternative names' }, 'core', (o) => o.aliases);
  add('field:description', { de: 'Beschreibung', en: 'Description' }, 'core', (o) => (o.description ? [o.description] : []));
  add('field:origin', { de: 'Herkunft', en: 'Origin' }, 'core', (o) => [o.origin]);

  const registers = [...new Set(objects.flatMap((o) => o.externalIds.map((x) => x.register)))].sort((a, b) => Number(UNIQUE_REGISTERS.includes(b)) - Number(UNIQUE_REGISTERS.includes(a)) || a.localeCompare(b));
  for (const register of registers) {
    const label = objects.flatMap((o) => o.externalIds).find((x) => x.register === register)?.label ?? register;
    add(`ext:${register}`, { de: label, en: label }, 'ids', (o) => o.externalIds.filter((x) => x.register === register).map((x) => x.value), UNIQUE_REGISTERS.includes(register));
  }
  for (const key of [...new Set(objects.flatMap((o) => o.properties.map((p) => p.key)))].sort()) {
    // nur derzeit geltende, nicht von der KI vorgeschlagene Werte; jeder Wert einmal
    add(`prop:${key}`, propertyLabel(key), 'properties', (o) => [...new Set((o.properties.find((p) => p.key === key)?.values ?? []).filter((v) => v.current && v.basis !== 'ai').map((v) => v.value))]);
  }
  add('count:relationships', { de: 'Bestätigte Beziehungen', en: 'Confirmed relationships' }, 'counts', (o) => [String(o.relationships.confirmed.length)]);
  add('count:proposed', { de: 'Ungeprüfte Vorschläge', en: 'Unreviewed proposals' }, 'counts', (o) => [String(o.relationships.proposed.length)]);
  add('count:documents', { de: 'Dokumente', en: 'Documents' }, 'counts', (o) => [String(o.documents.length)]);
  add('count:sources', { de: 'Quellendatensätze', en: 'Source records' }, 'counts', (o) => [String(o.sources.length)]);

  const shared = <T extends { key: string }>(pick: (o: ObjectFile) => T[]) => {
    const seen = new Map<string, { item: T; in: string[] }>();
    for (const o of objects) {
      for (const item of new Map(pick(o).map((x) => [x.key, x])).values()) {
        const entry = seen.get(item.key) ?? { item, in: [] };
        entry.in.push(o.id);
        seen.set(item.key, entry);
      }
    }
    return [...seen.values()].filter((e) => e.in.length > 1);
  };
  const compared = new Set(objects.map((o) => o.id));
  return {
    objects, missing, rows,
    sharedNeighbors: shared((o) => o.relationships.confirmed.flatMap((r) => (r.other && !compared.has(r.other.id) ? [{ key: r.other.id, object: r.other }] : [])))
      .map((e) => ({ object: e.item.object, linkedTo: e.in })),
    sharedDocuments: shared((o) => o.documents.map((d) => ({ key: d.id, title: d.title }))).map((e) => ({ id: e.item.key, title: e.item.title, in: e.in })),
    sharedSources: shared((o) => o.sources.map((s) => ({ key: s.sourceId, name: s.sourceName }))).map((e) => ({ sourceId: e.item.key, sourceName: e.item.name, in: e.in })),
    distinctForSure: rows.some((r) => r.rulesOutIdentity),
  };
}
