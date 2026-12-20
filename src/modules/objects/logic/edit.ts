/**
 * Objekte, Eigenschaften, Beziehungen, Fundstellen und Notizen anlegen und ändern. Eingaben werden geprüft, bevor sie den
 * Kern erreichen. Eigenschaften werden nie überschrieben: Ein neuer Wert ist eine neue Zeile mit eigener Herkunft.
 */
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { externalIds, fold, isObjectType, objectRef, UNIQUE_REGISTERS } from './model';
import { isLei, isWikidataId } from './registers';
import type { ObjectRef, Origin } from './types';

export class ObjectInputError extends Error {
  readonly field: string;
  constructor(field: string, de: string, en: string) {
    super(tr(de, en));
    this.name = 'ObjectInputError';
    this.field = field;
  }
}

export interface ObjectInput {
  /** ein Wert aus `OBJECT_TYPES` */
  type: string;
  name: string;
  aliases?: string[];
  description?: string | null;
  /** ISO-3166 alpha-2 */
  country?: string | null;
  lat?: number | null; lon?: number | null;
  /** Register → Kennung, z. B. `{ lei: '…', wikidata: 'Q…' }` */
  externalIds?: Record<string, string>;
  origin?: Origin;
}
interface WriteOptions { group?: string; actor?: 'user' | 'ai' | 'system' }

const cleanList = (list: unknown): string[] => {
  const out: string[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const v = typeof x === 'string' ? x.trim() : '';
    if (v && !out.some((o) => fold(o) === fold(v))) out.push(v);
  }
  return out;
};

/** Prüft und normalisiert Kennungen: Registernamen klein, Werte ohne Rand; LEI und Wikidata-ID müssen formal stimmen. */
export function checkExternalIds(ids: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(ids ?? {})) {
    const register = key.trim().toLowerCase();
    let value = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
    if (!register || !value) continue;
    if (register === 'lei') {
      value = value.toUpperCase();
      if (!isLei(value)) throw new ObjectInputError('externalIds.lei', `„${value}“ ist keine gültige LEI (20 Zeichen mit Prüfziffer).`, `"${value}" is not a valid LEI (20 characters with check digits).`);
    }
    if (register === 'wikidata') {
      value = value.toUpperCase();
      if (!isWikidataId(value)) throw new ObjectInputError('externalIds.wikidata', `„${value}“ ist keine Wikidata-Kennung (Q und Ziffern).`, `"${value}" is not a Wikidata id (Q and digits).`);
    }
    out[register] = value;
  }
  return out;
}

function checked(input: Partial<ObjectInput>, creating: boolean): Row {
  const row: Row = {};
  if (creating || input.type !== undefined) {
    if (!isObjectType(input.type)) throw new ObjectInputError('type', `Unbekannte Kategorie „${input.type ?? ''}“.`, `Unknown category "${input.type ?? ''}".`);
    row.type = input.type;
  }
  if (creating || input.name !== undefined) {
    const name = (input.name ?? '').trim();
    if (!name) throw new ObjectInputError('name', 'Die Bezeichnung fehlt.', 'The name is missing.');
    if (name.length > 500) throw new ObjectInputError('name', 'Die Bezeichnung ist länger als 500 Zeichen.', 'The name is longer than 500 characters.');
    row.name = name;
  }
  if (input.aliases !== undefined) row.aliases_json = cleanList(input.aliases);
  if (input.description !== undefined) row.description = input.description?.trim() || null;
  if (input.country !== undefined) {
    const c = input.country?.trim().toUpperCase() || null;
    if (c && !/^[A-Z]{2}$/.test(c)) throw new ObjectInputError('country', `„${input.country}“ ist kein Länderkürzel mit zwei Buchstaben.`, `"${input.country}" is not a two-letter country code.`);
    row.country = c;
  }
  if (input.lat !== undefined || input.lon !== undefined) {
    const { lat = null, lon = null } = input;
    const both = lat != null && lon != null;
    if ((lat != null) !== (lon != null) || (both && (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat as number) > 90 || Math.abs(lon as number) > 180))) {
      throw new ObjectInputError('lat', 'Koordinaten sind unvollständig oder außerhalb des Wertebereichs.', 'Coordinates are incomplete or out of range.');
    }
    row.lat = lat; row.lon = lon;
  }
  if (input.externalIds !== undefined) row.external_ids_json = checkExternalIds(input.externalIds);
  if (input.origin !== undefined) row.origin = input.origin;
  return row;
}

/** Vorhandenes Objekt mit derselben Kennung in einem Register. Verschmolzene Datensätze führen zu ihrem Objekt. */
export async function findByExternalId(register: string, value: string): Promise<Row | null> {
  const reg = register.trim().toLowerCase();
  const wanted = fold(value);
  if (!reg || !wanted) return null;
  const candidates = await db.list('entities', { where: [['external_ids_json', 'like', `%${value.trim()}%`]], limit: 200 });
  const hit = candidates.find((r) => externalIds(r).some((x) => x.register === reg && fold(x.value) === wanted));
  if (!hit) return null;
  let row: Row = hit;
  for (let hop = 0; row.merged_into && hop < 10; hop++) {
    const next = await db.get('entities', row.merged_into);
    if (!next) break;
    row = next;
  }
  return row;
}

export type CreateOutcome =
  | { status: 'created'; object: Row }
  /** Es gibt schon ein Objekt mit dieser eindeutigen Kennung. Nichts wurde angelegt. */
  | { status: 'exists'; register: string; existing: ObjectRef };

/** Legt ein Objekt an. Trägt es eine LEI oder Wikidata-ID, die schon ein Objekt hat, wird nichts angelegt. */
export async function createObject(input: ObjectInput, opts: WriteOptions = {}): Promise<CreateOutcome> {
  const row = checked({ origin: 'manual', aliases: [], ...input }, true);
  for (const register of UNIQUE_REGISTERS) {
    const value = row.external_ids_json?.[register];
    const existing = value ? await findByExternalId(register, value) : null;
    if (existing) return { status: 'exists', register, existing: objectRef(existing) };
  }
  return { status: 'created', object: await db.save('entities', row, opts) };
}

/** Ändert Felder eines Objekts. Nicht genannte Felder bleiben. */
export async function updateObject(id: string, patch: Partial<ObjectInput>, opts: WriteOptions = {}): Promise<Row> {
  const row = checked(patch, false);
  if (!Object.keys(row).length) throw new ObjectInputError('patch', 'Keine Änderung angegeben.', 'No change given.');
  return db.save('entities', { id, ...row }, opts);
}

/**
 * Löscht ein Objekt samt Eigenschaften, Beziehungen und eigenen Fundstellen in einem Schritt (rückgängig über Strg+Z, das
 * bringt alles zurück). Fundstellen, die auch eine Aussage, eine bleibende Beziehung oder eine Angabe eines anderen Objekts
 * stützen, bleiben, ebenso Notizen, Fälle, Dokumente und Quellendatensätze (Kern, `repo.rs` `orphaned_evidence`).
 */
export async function deleteObject(id: string, group?: string): Promise<void> {
  await db.remove('entities', id, group);
  // mitgelöschte Fundstellen: Ansichten, die Fundstellen zeigen (Fall, Graph), laden neu
  bus.emit('data:changed', { table: 'evidence' });
}

/** Löscht eine Notiz an einem Objekt (rückgängig über Strg+Z). Wirft, wenn die Notiz zu einem anderen Objekt gehört. */
export async function removeObjectNote(entityId: string, noteId: string, group?: string): Promise<void> {
  const note = await db.get('notes', noteId);
  if (!note) return;
  if (note.entity_id !== entityId) throw new ObjectInputError('note', 'Die Notiz gehört nicht zu diesem Objekt.', 'The note does not belong to this object.');
  await db.remove('notes', noteId, group);
}

export async function addAlias(id: string, alias: string): Promise<Row> {
  const row = await db.get('entities', id);
  if (!row) throw new ObjectInputError('id', 'Objekt nicht gefunden.', 'Object not found.');
  return db.save('entities', { id, aliases_json: cleanList([...(row.aliases_json ?? []), alias]) });
}
export async function removeAlias(id: string, alias: string): Promise<Row> {
  const row = await db.get('entities', id);
  if (!row) throw new ObjectInputError('id', 'Objekt nicht gefunden.', 'Object not found.');
  return db.save('entities', { id, aliases_json: cleanList(row.aliases_json).filter((a) => fold(a) !== fold(alias)) });
}

export interface PropertyInput {
  key: string; value: string;
  validFrom?: number | null; validTo?: number | null;
  /** Standard `manual`: Eintrag des Nutzers, ohne Beleg eine eigene Einschätzung */
  origin?: Origin;
  sourceRecordId?: string | null; evidenceId?: string | null;
}

/** Fügt eine Eigenschaft hinzu. Vorhandene Werte desselben Schlüssels bleiben mit ihrer Herkunft stehen. */
export function addProperty(entityId: string, p: PropertyInput, opts: WriteOptions = {}): Promise<Row> {
  const key = p.key.trim().toLowerCase().replace(/\s+/g, '_');
  const value = p.value.trim();
  if (!/^[a-z0-9_.:-]{1,64}$/.test(key)) throw new ObjectInputError('key', 'Der Schlüssel der Eigenschaft ist leer oder enthält unzulässige Zeichen.', 'The property key is empty or contains invalid characters.');
  if (!value) throw new ObjectInputError('value', 'Der Wert fehlt.', 'The value is missing.');
  if (p.validFrom != null && p.validTo != null && p.validFrom > p.validTo) throw new ObjectInputError('validTo', 'Das Ende der Gültigkeit liegt vor dem Beginn.', 'Validity ends before it starts.');
  return db.save('entity_properties', {
    entity_id: entityId, key, value, valid_from: p.validFrom ?? null, valid_to: p.validTo ?? null,
    origin: p.origin ?? 'manual', source_record_id: p.sourceRecordId ?? null, evidence_id: p.evidenceId ?? null,
  }, opts);
}
/** Beendet die Gültigkeit einer Eigenschaft, statt sie zu löschen: Der alte Wert bleibt als Vergangenheit sichtbar. */
export const endProperty = (propertyId: string, validTo: number) => db.save('entity_properties', { id: propertyId, valid_to: validTo });
export const removeProperty = (propertyId: string) => db.remove('entity_properties', propertyId);

export interface RelationshipInput {
  fromId: string; toId: string;
  type: string; label?: string | null;
  /** Standard: `confirmed` bei eigener Eingabe, sonst `proposed` */
  status?: 'confirmed' | 'proposed' | 'rejected';
  origin?: Origin;
  confidence?: number | null; rationale?: string | null;
  validFrom?: number | null; validTo?: number | null;
}

/** Legt eine Beziehung an. Status und Herkunft werden immer ausdrücklich geschrieben; nur eigene Eingaben gelten ohne Angabe als bestätigt. */
export function addRelationship(r: RelationshipInput, opts: WriteOptions = {}): Promise<Row> {
  const type = r.type.trim();
  if (!type) throw new ObjectInputError('type', 'Die Art der Beziehung fehlt.', 'The relationship type is missing.');
  if (!r.fromId || !r.toId || r.fromId === r.toId) throw new ObjectInputError('toId', 'Eine Beziehung braucht zwei verschiedene Objekte.', 'A relationship needs two different objects.');
  if (r.confidence != null && !(r.confidence >= 0 && r.confidence <= 1)) throw new ObjectInputError('confidence', 'Die Sicherheit liegt zwischen 0 und 1.', 'Confidence ranges from 0 to 1.');
  const origin = r.origin ?? 'manual';
  return db.save('relationships', {
    from_id: r.fromId, to_id: r.toId, type, label: r.label?.trim() || null, origin, status: r.status ?? (origin === 'manual' ? 'confirmed' : 'proposed'),
    confidence: r.confidence ?? null, rationale: r.rationale?.trim() || null, valid_from: r.validFrom ?? null, valid_to: r.validTo ?? null,
  }, opts);
}
/** Vorschlag annehmen (`confirmed`) oder verwerfen (`rejected`). Verworfenes bleibt gespeichert und kommt nicht wieder als Vorschlag. */
export const setRelationshipStatus = (id: string, status: 'confirmed' | 'proposed' | 'rejected') => db.save('relationships', { id, status });
export const removeRelationship = (id: string) => db.remove('relationships', id);

export interface EvidenceInput {
  entityId?: string; relationshipId?: string; claimId?: string; eventId?: string;
  documentId?: string; version?: number; page?: number; startChar?: number; endChar?: number; quote?: string;
  articleId?: string; sourceRecordId?: string; url?: string;
  /** gemeinsame Herkunft gleichlautender Meldungen */
  originKey?: string;
}

/** Hinterlegt eine Fundstelle. Sie braucht ein Ziel (Objekt, Beziehung oder Aussage) und einen Ort (Dokument, Meldung, Quellendatensatz oder Adresse). */
export function addEvidence(e: EvidenceInput, opts: WriteOptions = {}): Promise<Row> {
  if (!e.entityId && !e.relationshipId && !e.claimId) throw new ObjectInputError('target', 'Die Fundstelle braucht ein Objekt, eine Beziehung oder eine Aussage.', 'Evidence needs an object, a relationship or a claim.');
  if (!e.documentId && !e.articleId && !e.sourceRecordId && !e.url) throw new ObjectInputError('source', 'Die Fundstelle nennt weder Dokument noch Meldung, Quellendatensatz oder Adresse.', 'Evidence names neither a document nor an article, source record or address.');
  if (e.url && !/^https?:\/\//i.test(e.url)) throw new ObjectInputError('url', 'Die Adresse muss mit http:// oder https:// beginnen.', 'The address has to start with http:// or https://.');
  return db.save('evidence', {
    entity_id: e.entityId ?? null, relationship_id: e.relationshipId ?? null, claim_id: e.claimId ?? null, event_id: e.eventId ?? null,
    document_id: e.documentId ?? null, version: e.version ?? null, page: e.page ?? null, start_char: e.startChar ?? null, end_char: e.endChar ?? null,
    quote: e.quote?.trim() || null, article_id: e.articleId ?? null, source_record_id: e.sourceRecordId ?? null, url: e.url ?? null, origin_key: e.originKey ?? null,
  }, opts);
}
export const removeEvidence = (id: string) => db.remove('evidence', id);

export type NoteKind = 'note' | 'assessment' | 'hypothesis' | 'question';
/** Notiz, manuelle Einschätzung, Hypothese oder offene Frage an einem Objekt */
export function addObjectNote(entityId: string, n: { kind?: NoteKind; title?: string; body: string; status?: string; caseId?: string }): Promise<Row> {
  if (!n.body.trim() && !n.title?.trim()) throw new ObjectInputError('body', 'Die Notiz ist leer.', 'The note is empty.');
  return db.save('notes', { entity_id: entityId, case_id: n.caseId ?? null, kind: n.kind ?? 'note', title: n.title?.trim() || null, body: n.body.trim(), status: n.status ?? (n.kind === 'question' ? 'open' : null) });
}
