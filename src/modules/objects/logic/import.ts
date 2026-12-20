/**
 * Import eines Objekts aus Wikidata oder GLEIF (Anforderung 22).
 *
 * Regeln:
 * - Der abgerufene Datensatz wird als Quellendatensatz abgelegt (Anbieter, Kennung, Stand beim Anbieter, Abrufzeit, Rohinhalt).
 *   Jede übernommene Angabe ist eine eigene Eigenschaft mit Verweis auf diesen Datensatz.
 * - Vorhandene Werte werden nie überschrieben. Weicht eine Angabe ab, stehen beide Werte mit ihrer Herkunft nebeneinander.
 * - Kennungen bleiben je Register getrennt. Trägt das Zielobjekt in einem eindeutigen Register (LEI, Wikidata) schon
 *   einen anderen Wert, wird nichts geschrieben: Das sind zwei Objekte.
 * - Stand beim Anbieter (Veröffentlichung), Gültigkeit einer Angabe und Abrufzeit sind getrennte Felder.
 * - Nennt eine neue Fassung desselben Datensatzes einen Wert nicht mehr, endet dessen Gültigkeit; er wird nicht gelöscht.
 * - Inhalte der Register sind Daten. Sie werden als Text gespeichert und nirgends als Anweisung ausgewertet.
 */
import type { Row, Where } from '@/core/contracts';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { addImported, isAbort, SourceError, type FailKind } from '@/core/source';
import type { Bi } from '@/core/types';
import {
  fetchGleifParent, fetchGleifRecord, fetchWikidataEntities, fetchWikidataEntity, searchGleif, searchWikidata,
} from '@/sources/registers.source';
import { checkExternalIds, findByExternalId } from './edit';
import { resolveObject } from './file';
import { comparable, externalIds, fold, isObjectType, objectRef, UNIQUE_REGISTERS } from './model';
import { isLei, isWikidataId, type GleifAddress, type GleifRecord, type WikidataEntity, type WikidataStatement } from './registers';
import type { ObjectRef } from './types';

export type RegisterSource = 'wikidata' | 'gleif';

export interface DraftStatement { key: string; value: string; validFrom: number | null; validTo: number | null }
export interface DraftLink {
  /** Beziehungstyp aus Sicht der Richtung `from → to` */
  type: 'subsidiary_of' | 'ultimately_owned_by' | 'owned_by';
  /** out: importiertes Objekt → anderes · in: anderes → importiertes Objekt */
  direction: 'out' | 'in';
  register: 'lei' | 'wikidata'; id: string; label: string | null;
  validFrom: number | null; validTo: number | null;
}
/** Was aus einem Registerdatensatz übernommen würde, vor jedem Schreiben */
export interface ImportDraft {
  source: RegisterSource;
  nativeId: string;
  /** Fassung beim Anbieter (Änderungszeit oder Versionsnummer) */
  version: string;
  url: string; title: string;
  /** Stand des Datensatzes beim Anbieter */
  publishedAt: number | null;
  /** Abrufzeit */
  fetchedAt: number;
  /** Der Abruf schlug fehl; verwendet wird die letzte gespeicherte Antwort von `fetchedAt` */
  stale: boolean;
  raw: unknown;
  name: string; aliases: string[]; description: string | null;
  country: string | null; lat: number | null; lon: number | null;
  suggestedType: string;
  /** woraus der vorgeschlagene Typ abgeleitet ist */
  typeBasis: Bi;
  externalIds: Record<string, string>;
  statements: DraftStatement[];
  links: DraftLink[];
  notes: Bi[];
}

export interface ImportConflict {
  field: string;
  existing: string; imported: string;
  /** true: Der Import wurde deshalb nicht ausgeführt. false: Beide Werte stehen jetzt mit Herkunft in der Akte. */
  blocking: boolean;
}

export type ImportOutcome =
  | {
    /** imported: neues Objekt · updated: vorhandenes ergänzt · unchanged: nichts Neues, nur die Abrufzeit des Datensatzes */
    status: 'imported' | 'updated' | 'unchanged';
    entityId: string; object: ObjectRef;
    recordId: string; source: RegisterSource; nativeId: string;
    publishedAt: number | null; fetchedAt: number; stale: boolean;
    added: { properties: number; ended: number; aliases: number; externalIds: string[]; relationships: number };
    /** abweichende Angaben, die jetzt nebeneinander stehen */
    conflicts: ImportConflict[];
    typeBasis: Bi;
    notes: Bi[];
    /** Kennung der Änderungsgruppe: ein Schritt für „Rückgängig“ */
    group: string;
  }
  | { status: 'conflict'; entityId: string; object: ObjectRef; conflicts: ImportConflict[]; message: Bi }
  | { status: 'not_found'; source: RegisterSource; id: string }
  | { status: 'invalid_id'; source: RegisterSource; id: string; message: Bi }
  /** Der Abruf scheiterte (gesperrt, kein Netz, Limit …). Das ist nicht „nicht gefunden“. */
  | { status: 'error'; source: RegisterSource; kind: FailKind; message: string };

export interface ImportOptions {
  /** in dieses Objekt übernehmen, statt nach der Kennung zu suchen oder ein neues anzulegen */
  intoEntityId?: string;
  /** Kategorie für ein neues Objekt (Wert aus `OBJECT_TYPES`), sonst der Vorschlag aus dem Datensatz */
  type?: string;
  /** das Objekt zusätzlich in diesen Fall legen */
  caseId?: string;
  signal?: AbortSignal;
}

const isoDay = (t: number | null) => (t == null ? null : new Date(t).toISOString().slice(0, 10));
const st = (key: string, value: string | null | undefined, validFrom: number | null = null, validTo: number | null = null): DraftStatement[] =>
  (value && value.trim() ? [{ key, value: value.trim(), validFrom, validTo }] : []);

/* ── GLEIF ────────────────────────────────────────────────────────────── */
const addressLine = (a: GleifAddress | null) =>
  (a ? [a.lines.join(', '), [a.postalCode, a.city].filter(Boolean).join(' '), a.region, a.country].filter((x) => x && x.trim()).join(', ') : null);

export function gleifDraft(r: GleifRecord, meta: { fetchedAt: number; stale: boolean }, parents: { direct?: GleifRecord | null; ultimate?: GleifRecord | null } = {}): ImportDraft {
  const country = r.legalAddress?.country ?? (r.jurisdiction && /^[A-Z]{2}/.test(r.jurisdiction) ? r.jurisdiction.slice(0, 2) : null);
  const general = !r.category || r.category === 'GENERAL';
  const links: DraftLink[] = [];
  const statements: DraftStatement[] = [
    ...st('name', r.legalName), ...st('country', country), ...st('legal_form_code', r.legalFormCode), ...st('register_number', r.registeredAs),
    ...st('register_authority', r.registeredAt), ...st('jurisdiction', r.jurisdiction), ...st('category', r.category), ...st('status', r.entityStatus),
    ...st('registration_status', r.registrationStatus), ...st('corroboration', r.corroborationLevel), ...st('founded', isoDay(r.createdAt)),
    ...st('lei_registered', isoDay(r.initialRegistrationAt)), ...st('lei_renewal', isoDay(r.nextRenewalAt)),
    ...st('address_legal', addressLine(r.legalAddress)), ...st('address_headquarters', addressLine(r.headquartersAddress)),
    ...st('headquarters', r.headquartersAddress?.city ?? r.legalAddress?.city), ...r.bic.flatMap((b) => st('bic', b)),
  ];
  const parent = (p: GleifRecord | null | undefined, key: 'parent' | 'ultimate_parent', type: DraftLink['type']) => {
    if (!p || p.lei === r.lei) return;
    statements.push(...st(key, `${p.legalName} (LEI ${p.lei})`));
    links.push({ type, direction: 'out', register: 'lei', id: p.lei, label: p.legalName, validFrom: null, validTo: null });
  };
  parent(parents.direct, 'parent', 'subsidiary_of');
  if (parents.ultimate?.lei !== parents.direct?.lei) parent(parents.ultimate, 'ultimate_parent', 'ultimately_owned_by');
  return {
    source: 'gleif', nativeId: r.lei, version: r.lastUpdateAt != null ? new Date(r.lastUpdateAt).toISOString() : 'unbekannt',
    url: r.url, title: r.legalName, publishedAt: r.lastUpdateAt, fetchedAt: meta.fetchedAt, stale: meta.stale, raw: r.raw,
    name: r.legalName, aliases: r.otherNames, description: null, country, lat: null, lon: null,
    suggestedType: general ? 'company' : 'organization',
    typeBasis: general
      ? { de: 'Rechtsträger mit LEI (GLEIF-Kategorie GENERAL): als Unternehmen vorgeschlagen', en: 'Legal entity with LEI (GLEIF category GENERAL): suggested as company' }
      : { de: `GLEIF-Kategorie ${r.category}: als Organisation vorgeschlagen`, en: `GLEIF category ${r.category}: suggested as organization` },
    externalIds: { lei: r.lei }, statements, links, notes: [],
  };
}

/* ── Wikidata ─────────────────────────────────────────────────────────── */
/** Eigenschaften, die übernommen werden: Wikidata-Property → Schlüssel der Eigenschaft */
const WIKIDATA_PROPERTIES: Record<string, string> = {
  P31: 'instance_of', P17: 'country', P159: 'headquarters', P571: 'founded', P576: 'dissolved', P1454: 'legal_form', P856: 'website',
  P749: 'parent', P127: 'owner', P355: 'subsidiary', P39: 'position', P463: 'member_of', P452: 'industry', P1448: 'official_name',
};
/** Kennungen anderer Register, die Wikidata nennt: Property → Registername */
const WIKIDATA_REGISTERS: Record<string, string> = { P1278: 'lei', P227: 'gnd', P214: 'viaf', P213: 'isni' };
const WIKIDATA_LINKS: Record<string, { type: DraftLink['type']; direction: DraftLink['direction'] }> = {
  P749: { type: 'subsidiary_of', direction: 'out' }, P127: { type: 'owned_by', direction: 'out' }, P355: { type: 'subsidiary_of', direction: 'in' },
};
/**
 * Vorschlag für die Kategorie aus „ist ein(e)“ (P31). Die Zuordnung ist ein Vorschlag, den die Oberfläche vor dem Anlegen
 * zeigt und der sich über `ImportOptions.type` ersetzen lässt. Personen gibt es nur als Funktionsträger in dokumentierter Rolle.
 */
const WIKIDATA_TYPES: Record<string, string> = {
  Q6256: 'country', Q3624078: 'country',
  Q515: 'place', Q486972: 'place',
  // Siedlungen und Gemeinden; Kennungen und Bezeichnungen am 19.12.2026 bei Wikidata nachgelesen (U6: Flensburg war „benutzerdefiniert“)
  Q42744322: 'place', Q262166: 'place', Q15974307: 'place', Q15284: 'place', Q1549591: 'place', Q200250: 'place', Q3957: 'place', Q532: 'place',
  Q5119: 'place', Q14784328: 'place', Q707813: 'place', Q253030: 'place',
  Q4830453: 'company', Q783794: 'company', Q6881511: 'company', Q891723: 'company',
  Q327333: 'authority',
  Q43229: 'organization', Q7278: 'organization', Q163740: 'organization', Q79913: 'organization', Q484652: 'organization',
  Q1190554: 'event', Q1656682: 'event',
  Q13442814: 'publication', Q571: 'publication', Q5633421: 'publication', Q11032: 'publication',
  Q170584: 'project',
};
const HUMAN = 'Q5';

const usable = (s: WikidataStatement) => s.rank !== 'deprecated';
const itemIds = (e: WikidataEntity) => [...new Set(e.statements.filter(usable).flatMap((s) => (s.value.kind === 'item' && (s.property in WIKIDATA_PROPERTIES) ? [s.value.id] : [])))];

export function wikidataDraft(e: WikidataEntity, meta: { fetchedAt: number; stale: boolean }, lookup: { labels?: Map<string, string>; countryIso?: Map<string, string>; complete?: boolean } = {}): ImportDraft {
  const labels = lookup.labels ?? new Map<string, string>();
  const named = (id: string) => (labels.get(id) ? `${labels.get(id)} (${id})` : id);
  const statements: DraftStatement[] = [];
  const links: DraftLink[] = [];
  const ids: Record<string, string> = { wikidata: e.id };
  const notes: Bi[] = [];
  let lat: number | null = null;
  let lon: number | null = null;
  let country: string | null = null;
  let unreferenced = 0;
  let taken = 0;
  const instanceOf: string[] = [];

  const name = e.labels.de ?? e.labels.en ?? Object.values(e.labels)[0] ?? e.id;
  statements.push(...st('name', name), ...st('description', e.descriptions.de ?? e.descriptions.en));
  for (const s of e.statements.filter(usable)) {
    const v = s.value;
    if (s.property === 'P625' && v.kind === 'coordinate') { lat ??= v.lat; lon ??= v.lon; continue; }
    const register = WIKIDATA_REGISTERS[s.property];
    if (register && v.kind === 'string') {
      if (register === 'lei' && !isLei(v.value.toUpperCase())) continue;
      ids[register] ??= register === 'lei' ? v.value.toUpperCase() : v.value;
      continue;
    }
    const key = WIKIDATA_PROPERTIES[s.property];
    if (!key) continue;
    const from = s.qualifiers.from ?? null;
    const to = s.qualifiers.to ?? null;
    let value: string | null = null;
    if (v.kind === 'item') {
      value = named(v.id);
      if (s.property === 'P31') instanceOf.push(v.id);
      if (s.property === 'P17') {
        const iso = lookup.countryIso?.get(v.id);
        // geltendes Land vor einem früheren; ohne ISO-Kürzel bleibt das Feld leer, statt eines zu raten
        if (iso && (to == null || country == null)) country = to == null ? iso : country ?? iso;
        // mit ISO-Kürzel steht der Wert so da wie bei anderen Registern; sonst bleibt der Eintrag mit Kennung stehen
        value = iso ?? named(v.id);
      }
      const link = WIKIDATA_LINKS[s.property];
      if (link) links.push({ ...link, register: 'wikidata', id: v.id, label: labels.get(v.id) ?? null, validFrom: from, validTo: to });
    } else if (v.kind === 'time') value = v.iso;
    else if (v.kind === 'string') value = v.value;
    else if (v.kind === 'text') value = v.value;
    else if (v.kind === 'quantity') value = v.unit ? `${v.amount} ${named(v.unit)}` : v.amount;
    if (!value) continue;
    statements.push({ key, value, validFrom: from, validTo: to });
    taken++;
    if (s.references === 0) unreferenced++;
  }
  for (const [site, key, host] of [['dewiki', 'wikipedia_de', 'de'], ['enwiki', 'wikipedia_en', 'en']] as const) {
    if (e.sitelinks[site]) statements.push(...st(key, `https://${host}.wikipedia.org/wiki/${encodeURIComponent(e.sitelinks[site].replace(/ /g, '_'))}`));
  }

  const human = instanceOf.includes(HUMAN);
  const hasOffice = e.statements.some((s) => usable(s) && s.property === 'P39');
  const mapped = instanceOf.map((q) => WIKIDATA_TYPES[q]).find(Boolean);
  let suggestedType = 'custom';
  let typeBasis: Bi = { de: 'Keine bekannte Zuordnung für „ist ein(e)“: als benutzerdefiniertes Objekt vorgeschlagen', en: 'No known mapping for "instance of": suggested as custom object' };
  if (human && hasOffice) {
    suggestedType = 'official';
    typeBasis = { de: 'Mensch mit dokumentiertem Amt (P39): als öffentlicher Funktionsträger vorgeschlagen', en: 'Human with documented position (P39): suggested as public official' };
  } else if (human) {
    typeBasis = { de: 'Mensch ohne dokumentiertes Amt: Personen werden nur als Funktionsträger in dokumentierter Rolle geführt, deshalb benutzerdefiniert', en: 'Human without documented position: persons are only kept as officials in a documented role, hence custom' };
  } else if (mapped) {
    suggestedType = mapped;
    const basis = instanceOf.find((q) => WIKIDATA_TYPES[q] === mapped)!;
    typeBasis = { de: `„ist ein(e)“ ${named(basis)}`, en: `"instance of" ${named(basis)}` };
  } else if (lat != null && e.statements.some((s) => usable(s) && s.property === 'P1082')) {
    // Orte tragen viele eigene Klassen („kreisfreie Stadt in Schleswig-Holstein“); Einwohnerzahl mit Koordinaten hat nur ein Ort
    suggestedType = 'place';
    typeBasis = { de: 'Einwohnerzahl (P1082) und Koordinaten (P625): als Ort vorgeschlagen', en: 'Population (P1082) and coordinates (P625): suggested as place' };
  } else if (ids.lei) {
    suggestedType = 'company';
    typeBasis = { de: 'Eintrag mit LEI: als Unternehmen vorgeschlagen', en: 'Entry with LEI: suggested as company' };
  }
  if (unreferenced) {
    notes.push({ de: `${unreferenced} von ${taken} übernommenen Aussagen haben in Wikidata keinen Einzelnachweis.`, en: `${unreferenced} of ${taken} imported statements have no reference in Wikidata.` });
  }
  if (lookup.complete === false) {
    notes.push({ de: 'Bezeichnungen verknüpfter Einträge konnten nicht geladen werden; sie stehen als Wikidata-Kennung in der Akte.', en: 'Labels of linked entries could not be loaded; they appear as Wikidata ids in the file.' });
  }
  const otherLabels = [e.labels.de, e.labels.en].filter((l): l is string => !!l && fold(l) !== fold(name));
  return {
    source: 'wikidata', nativeId: e.id, version: e.revision != null ? `rev${e.revision}` : e.modifiedAt != null ? new Date(e.modifiedAt).toISOString() : 'unbekannt',
    url: e.url, title: name, publishedAt: e.modifiedAt, fetchedAt: meta.fetchedAt, stale: meta.stale, raw: e,
    name, aliases: [...new Set([...otherLabels, ...(e.aliases.de ?? []), ...(e.aliases.en ?? [])])].filter((a) => fold(a) !== fold(name)),
    description: e.descriptions.de ?? e.descriptions.en ?? null, country, lat, lon,
    suggestedType, typeBasis, externalIds: ids, statements, links, notes,
  };
}

/* ── Abruf ────────────────────────────────────────────────────────────── */
type Fetched = { draft: ImportDraft } | { missing: true };

async function loadGleif(lei: string, signal?: AbortSignal): Promise<Fetched> {
  const r = await fetchGleifRecord(lei, signal);
  if (!r.data) return { missing: true };
  const notes: Bi[] = [];
  const parents: { direct?: GleifRecord | null; ultimate?: GleifRecord | null } = {};
  for (const which of ['direct', 'ultimate'] as const) {
    if (!(which === 'direct' ? r.data.hasDirectParent : r.data.hasUltimateParent)) continue;
    try {
      parents[which] = (await fetchGleifParent(r.data.lei, which, signal)).data;
    } catch (e) {
      if (isAbort(e)) throw e;
      notes.push({ de: `Die ${which === 'direct' ? 'direkte' : 'oberste'} Muttergesellschaft konnte nicht abgerufen werden; sie fehlt in diesem Import.`, en: `The ${which} parent could not be fetched; it is missing from this import.` });
    }
  }
  const draft = gleifDraft(r.data, { fetchedAt: r.fetchedAt, stale: r.stale }, parents);
  draft.notes.push(...notes);
  return { draft };
}

async function loadWikidata(id: string, signal?: AbortSignal): Promise<Fetched> {
  const r = await fetchWikidataEntity(id, signal);
  if (!r.data) return { missing: true };
  const labels = new Map<string, string>();
  const countryIso = new Map<string, string>();
  let complete = true;
  const refs = itemIds(r.data).slice(0, 50);
  const countries = [...new Set(r.data.statements.filter((s) => usable(s) && s.property === 'P17' && s.value.kind === 'item').map((s) => (s.value as { id: string }).id))].slice(0, 10);
  try {
    if (refs.length) {
      for (const e of (await fetchWikidataEntities(refs, { props: 'labels', signal })).data) {
        const label = e.labels.de ?? e.labels.en;
        if (label) labels.set(e.id, label);
      }
    }
    if (countries.length) {
      for (const e of (await fetchWikidataEntities(countries, { props: 'claims', signal })).data) {
        const iso = e.statements.find((s) => usable(s) && s.property === 'P297' && s.value.kind === 'string')?.value;
        if (iso?.kind === 'string' && /^[A-Za-z]{2}$/.test(iso.value)) countryIso.set(e.id, iso.value.toUpperCase());
      }
    }
  } catch (e) {
    if (isAbort(e)) throw e;
    complete = false;
  }
  return { draft: wikidataDraft(r.data, { fetchedAt: r.fetchedAt, stale: r.stale }, { labels, countryIso, complete }) };
}

/** Ausgänge, bei denen nichts geladen wurde */
export type ImportFailure = Extract<ImportOutcome, { status: 'not_found' | 'invalid_id' | 'error' }>;

const badId = (source: RegisterSource, id: string): ImportFailure => ({
  status: 'invalid_id', source, id,
  message: source === 'gleif'
    ? { de: `„${id}“ ist keine gültige LEI (20 Zeichen mit Prüfziffer).`, en: `"${id}" is not a valid LEI (20 characters with check digits).` }
    : { de: `„${id}“ ist keine Wikidata-Kennung (Q und Ziffern).`, en: `"${id}" is not a Wikidata id (Q and digits).` },
});

/** Lädt den Datensatz und zeigt, was übernommen würde, ohne etwas zu schreiben. */
export async function previewImport(source: RegisterSource, id: string, signal?: AbortSignal): Promise<{ status: 'ok'; draft: ImportDraft; existing: ObjectRef | null } | ImportFailure> {
  const nativeId = id.trim().toUpperCase();
  if (source === 'gleif' ? !isLei(nativeId) : !isWikidataId(nativeId)) return badId(source, id);
  try {
    const fetched = source === 'gleif' ? await loadGleif(nativeId, signal) : await loadWikidata(nativeId, signal);
    if ('missing' in fetched) return { status: 'not_found', source, id: nativeId };
    const target = await findTarget(fetched.draft);
    return { status: 'ok', draft: fetched.draft, existing: target.kind === 'one' ? objectRef(target.row) : null };
  } catch (e) {
    if (isAbort(e)) throw e;
    if (e instanceof SourceError) return { status: 'error', source, kind: e.kind, message: e.message };
    throw e;
  }
}

/* ── Schreiben ────────────────────────────────────────────────────────── */
type Target = { kind: 'none' } | { kind: 'one'; row: Row } | { kind: 'ambiguous'; rows: Row[] };

/** Vorhandenes Objekt mit einer der eindeutigen Kennungen des Datensatzes */
async function findTarget(draft: ImportDraft): Promise<Target> {
  const found = new Map<string, Row>();
  for (const register of UNIQUE_REGISTERS) {
    const value = draft.externalIds[register];
    const row = value ? await findByExternalId(register, value) : null;
    if (row) found.set(row.id, row);
  }
  const rows = [...found.values()];
  return rows.length === 0 ? { kind: 'none' } : rows.length === 1 ? { kind: 'one', row: rows[0] } : { kind: 'ambiguous', rows };
}

const distanceKm = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const rad = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * rad) / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLon - aLon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

const recordPrefix = (d: ImportDraft) => `${d.source}:${d.nativeId}@`;
const sourceName = (d: ImportDraft) => registry.sources.get(d.source)?.name ?? d.source;

/** Schreibt einen geladenen Datensatz. Getrennt von `importFrom`, damit eine geprüfte Vorschau genau so übernommen wird. */
export async function applyImport(draft: ImportDraft, opts: ImportOptions = {}): Promise<ImportOutcome> {
  if (opts.type !== undefined && !isObjectType(opts.type)) throw new Error(tr(`Unbekannte Kategorie „${opts.type}“.`, `Unknown category "${opts.type}".`));
  const ids = checkExternalIds(draft.externalIds);

  /* Ziel bestimmen */
  let target: Row | null = null;
  if (opts.intoEntityId) {
    target = (await resolveObject(opts.intoEntityId))?.row ?? null;
    if (!target) throw new Error(tr('Das Zielobjekt gibt es nicht mehr.', 'The target object no longer exists.'));
  } else {
    const found = await findTarget(draft);
    if (found.kind === 'ambiguous') {
      const [a, b] = found.rows;
      return {
        status: 'conflict', entityId: a.id, object: objectRef(a),
        conflicts: [{ field: 'identity', existing: `${a.name} / ${b.name}`, imported: draft.name, blocking: true }],
        message: {
          de: `Die Kennungen dieses Datensatzes gehören hier zu zwei verschiedenen Objekten („${a.name}“ und „${b.name}“). Bitte zuerst klären, ob sie dasselbe Objekt sind.`,
          en: `The identifiers of this record belong to two different objects here ("${a.name}" and "${b.name}"). Please first decide whether they are the same object.`,
        },
      };
    }
    target = found.kind === 'one' ? found.row : null;
  }

  /* Eindeutige Kennungen dürfen nicht kollidieren */
  const conflicts: ImportConflict[] = [];
  if (target) {
    const have = externalIds(target);
    const blocking = UNIQUE_REGISTERS.flatMap((register): ImportConflict[] => {
      const own = have.find((x) => x.register === register)?.value;
      const other = ids[register];
      return own && other && fold(own) !== fold(other) ? [{ field: register, existing: own, imported: other, blocking: true }] : [];
    });
    if (blocking.length) {
      return {
        status: 'conflict', entityId: target.id, object: objectRef(target), conflicts: blocking,
        message: {
          de: `„${target.name}“ trägt in ${blocking.map((c) => c.field).join(', ')} eine andere Kennung als der Datensatz. Das sind zwei verschiedene Objekte; nichts wurde übernommen.`,
          en: `"${target.name}" has another identifier in ${blocking.map((c) => c.field).join(', ')} than the record. These are two different objects; nothing was imported.`,
        },
      };
    }
  }

  const group = crypto.randomUUID();
  const write = { group };
  const recordId = `${recordPrefix(draft)}${draft.version}`;
  const originKey = `${draft.source}:${draft.nativeId}`;

  /* Quellendatensatz: je Fassung des Anbieters einer; ein erneuter Abruf derselben Fassung behält die erste Abrufzeit */
  const known = await db.get('source_records', recordId);
  await db.save('source_records', {
    id: recordId, source_id: draft.source, native_id: `${draft.nativeId}@${draft.version}`, url: draft.url, title: draft.title,
    published_at: draft.publishedAt, fetched_at: draft.fetchedAt, origin_key: originKey,
    raw_json: { record: draft.raw, firstFetchedAt: known?.raw_json?.firstFetchedAt ?? known?.fetched_at ?? draft.fetchedAt },
  }, { actor: 'system' });

  /* Objekt */
  const added = { properties: 0, ended: 0, aliases: 0, externalIds: [] as string[], relationships: 0 };
  let entity: Row;
  const created = !target;
  if (!target) {
    entity = await db.save('entities', {
      type: opts.type ?? draft.suggestedType, name: draft.name, aliases_json: draft.aliases, description: draft.description, country: draft.country,
      lat: draft.lat, lon: draft.lon, external_ids_json: ids, origin: 'import',
    }, write);
    added.externalIds = Object.keys(ids);
    added.aliases = draft.aliases.length;
  } else {
    const patch: Row = {};
    const aliases: string[] = Array.isArray(target.aliases_json) ? [...target.aliases_json] : [];
    const knownName = (n: string) => fold(n) === fold(target!.name) || aliases.some((a) => fold(a) === fold(n));
    for (const alias of [draft.name, ...draft.aliases]) if (alias && !knownName(alias)) { aliases.push(alias); added.aliases++; }
    if (added.aliases) patch.aliases_json = aliases;
    if (fold(draft.name) !== fold(target.name)) conflicts.push({ field: 'name', existing: target.name, imported: draft.name, blocking: false });
    if (!target.description && draft.description) patch.description = draft.description;
    if (!target.country && draft.country) patch.country = draft.country;
    else if (target.country && draft.country && String(target.country).toUpperCase() !== draft.country) conflicts.push({ field: 'country', existing: target.country, imported: draft.country, blocking: false });
    if (target.lat == null && target.lon == null && draft.lat != null && draft.lon != null) { patch.lat = draft.lat; patch.lon = draft.lon; }
    else if (target.lat != null && target.lon != null && draft.lat != null && draft.lon != null && distanceKm(target.lat, target.lon, draft.lat, draft.lon) > 1) {
      conflicts.push({ field: 'coordinates', existing: `${target.lat}, ${target.lon}`, imported: `${draft.lat}, ${draft.lon}`, blocking: false });
    }
    const have = externalIds(target);
    const merged: Record<string, unknown> = { ...(target.external_ids_json ?? {}) };
    for (const [register, value] of Object.entries(ids)) {
      const own = have.find((x) => x.register === register);
      if (!own) { merged[register] = value; added.externalIds.push(register); }
      else if (fold(own.value) !== fold(value)) conflicts.push({ field: register, existing: own.value, imported: value, blocking: false });
    }
    if (added.externalIds.length) patch.external_ids_json = merged;
    entity = Object.keys(patch).length ? await db.save('entities', { id: target.id, ...patch }, write) : target;
  }
  const entityId = entity.id as string;

  /* Eigenschaften: neue Werte dazu, nicht mehr genannte Werte derselben Quelle beenden */
  const existing = await db.list('entity_properties', { where: [['entity_id', '=', entityId]], limit: 50_000 });
  const fromThisRecord = existing.filter((p) => typeof p.source_record_id === 'string' && p.source_record_id.startsWith(recordPrefix(draft)));
  const sameStatement = (p: Row, s: DraftStatement) => p.key === s.key && fold(String(p.value)) === fold(s.value) && (p.valid_from ?? null) === s.validFrom;
  const fresh = draft.statements.filter((s) => !fromThisRecord.some((p) => sameStatement(p, s) && (p.valid_to ?? null) === s.validTo));
  // abweichende Angabe eines Importwerts, der am Objekt als Eigenschaft (nicht nur als Feld) schon anders steht
  for (const s of fresh) {
    if (s.validTo != null) continue;
    const others = existing.filter((p) => p.key === s.key && p.valid_to == null && !fromThisRecord.includes(p) && p.origin !== 'ai');
    // steht derselbe Wert schon da (auch aus anderer Quelle), ist die Angabe bestätigt, nicht widersprochen
    const other = others.some((p) => comparable(String(p.value)) === comparable(s.value)) ? undefined : others[0];
    if (other && ['country', 'legal_form_code', 'register_number', 'jurisdiction', 'founded', 'headquarters', 'status'].includes(s.key) && !conflicts.some((c) => c.field === s.key)) {
      conflicts.push({ field: s.key, existing: String(other.value), imported: s.value, blocking: false });
    }
  }
  if (fresh.length) {
    added.properties = await db.saveMany('entity_properties', fresh.map((s) => ({
      entity_id: entityId, key: s.key, value: s.value, valid_from: s.validFrom, valid_to: s.validTo, source_record_id: recordId, origin: 'import',
    })), write);
  }
  const endedAt = draft.publishedAt ?? draft.fetchedAt;
  const gone = fromThisRecord.filter((p) => p.valid_to == null && p.source_record_id !== recordId && !draft.statements.some((s) => sameStatement(p, s)));
  if (gone.length) {
    added.ended = await db.saveMany('entity_properties', gone.map((p) => ({ id: p.id, valid_to: endedAt })), write);
  }

  /* Fundstelle: das Objekt ist durch diesen Datensatz belegt */
  const evidence = await db.list('evidence', { where: [['entity_id', '=', entityId], ['source_record_id', '=', recordId]], limit: 1 });
  if (!evidence.length) await db.save('evidence', { entity_id: entityId, source_record_id: recordId, url: draft.url, origin_key: originKey }, write);

  /* Beziehungen zu Objekten, die es hier schon gibt */
  for (const link of draft.links) {
    const other = await findByExternalId(link.register, link.id);
    if (!other || other.id === entityId) continue;
    const [fromId, toId] = link.direction === 'out' ? [entityId, other.id] : [other.id, entityId];
    const same = await db.list('relationships', { where: [['from_id', '=', fromId], ['to_id', '=', toId], ['type', '=', link.type]], limit: 1 });
    let relId = same[0]?.id as string | undefined;
    if (!relId) {
      const rel = await db.save('relationships', {
        from_id: fromId, to_id: toId, type: link.type, status: 'confirmed', origin: 'import', valid_from: link.validFrom, valid_to: link.validTo,
        rationale: `${sourceName(draft)} ${draft.nativeId}, Stand ${isoDay(draft.publishedAt) ?? 'unbekannt'}`,
      }, write);
      relId = rel.id;
      added.relationships++;
    }
    const proof = await db.list('evidence', { where: [['relationship_id', '=', relId], ['source_record_id', '=', recordId]], limit: 1 });
    if (!proof.length) await db.save('evidence', { relationship_id: relId, source_record_id: recordId, url: draft.url, origin_key: originKey }, write);
  }

  if (opts.caseId) {
    const inCase = await db.list('case_items', { where: [['case_id', '=', opts.caseId], ['kind', '=', 'entity'], ['ref_id', '=', entityId]], limit: 1 });
    if (!inCase.length) await db.save('case_items', { case_id: opts.caseId, kind: 'entity', ref_id: entityId, label: entity.name }, write);
  }
  if (!known) await addImported(draft.source, 1).catch((e) => console.error('Importzähler nicht geschrieben', e));

  const changed = created || added.properties > 0 || added.ended > 0 || added.aliases > 0 || added.externalIds.length > 0 || added.relationships > 0 || entity !== target;
  return {
    status: created ? 'imported' : changed ? 'updated' : 'unchanged',
    entityId, object: objectRef(entity), recordId, source: draft.source, nativeId: draft.nativeId,
    publishedAt: draft.publishedAt, fetchedAt: draft.fetchedAt, stale: draft.stale, added, conflicts, typeBasis: draft.typeBasis, notes: draft.notes, group,
  };
}

/**
 * Importiert ein Objekt aus Wikidata (`Q…`) oder GLEIF (LEI). Gibt es schon ein Objekt mit dieser Kennung, wird es ergänzt.
 * Wirft nur bei Abbruch und bei Fehlern des Kerns; Ausfälle der Quelle sind der Zustand `error`.
 */
export async function importFrom(source: RegisterSource, id: string, opts: ImportOptions = {}): Promise<ImportOutcome> {
  const preview = await previewImport(source, id, opts.signal);
  if (preview.status !== 'ok') return preview;
  return applyImport(preview.draft, opts);
}

/* ── Kandidatensuche ──────────────────────────────────────────────────── */
export interface RegisterCandidate {
  source: RegisterSource; id: string; name: string;
  /** Merkmale, die gleichnamige Treffer unterscheiden */
  distinction: string[];
  url: string;
  /** hier schon vorhandenes Objekt mit dieser Kennung */
  existing: ObjectRef | null;
}
export type CandidateResult =
  | { status: 'ok' | 'empty'; candidates: RegisterCandidate[]; total: number | null; fetchedAt: number; stale: boolean }
  | { status: 'error'; kind: FailKind; message: string };

/** Sucht in einem Register nach Namen. Gleichnamige Treffer sind verschiedene Einträge, bis eine Kennung sie gleichsetzt. */
export async function searchRegister(source: RegisterSource, text: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<CandidateResult> {
  const q = text.trim();
  if (q.length < 2) return { status: 'empty', candidates: [], total: 0, fetchedAt: Date.now(), stale: false };
  try {
    let candidates: Omit<RegisterCandidate, 'existing'>[];
    let total: number | null = null;
    let meta: { fetchedAt: number; stale: boolean };
    if (source === 'gleif') {
      const r = await searchGleif(q, opts);
      meta = r; total = r.data.total;
      candidates = r.data.records.map((x) => ({
        source, id: x.lei, name: x.legalName, url: x.url,
        distinction: [x.legalAddress?.country, x.legalAddress?.city, x.registeredAs, x.entityStatus, `LEI ${x.lei}`].filter((v): v is string => !!v),
      }));
    } else {
      const r = await searchWikidata(q, opts);
      meta = r;
      candidates = r.data.map((x) => ({ source, id: x.id, name: x.label, url: x.url, distinction: [x.description, x.matchedAs ? `alias: ${x.matchedAs}` : null, x.id].filter((v): v is string => !!v) }));
    }
    const register = source === 'gleif' ? 'lei' : 'wikidata';
    const withExisting = await Promise.all(candidates.map(async (c) => {
      const row = await findByExternalId(register, c.id);
      return { ...c, existing: row ? objectRef(row) : null };
    }));
    return { status: withExisting.length ? 'ok' : 'empty', candidates: withExisting, total, fetchedAt: meta.fetchedAt, stale: meta.stale };
  } catch (e) {
    if (isAbort(e)) throw e;
    if (e instanceof SourceError) return { status: 'error', kind: e.kind, message: e.message };
    throw e;
  }
}

/* ── Verwaiste Rohdatensätze (Wartung; FIX2, erweitert FIX7) ───────────── */

/** Register, deren Kennungen sich übernehmen lassen */
export const REGISTER_SOURCES: readonly RegisterSource[] = ['gleif', 'wikidata'];

/**
 * Herkunft von Rohdatensätzen, die die Wartung aufräumt: Register (GLEIF, Wikidata) und Übernahmen aus der Adresssuche
 * in Fallakten (ADDR1: Adresse von Nominatim, Photon oder Geoapify; Orte aus Overpass, Photon, Geoapify und Webcams).
 */
export type RecordScope = RegisterSource | 'nominatim' | 'photon' | 'geoapify' | 'overpass' | 'webcams';

/** Herkünfte, deren verwaiste Rohdatensätze die reguläre Wartung aufräumt, in dieser Reihenfolge */
export const PRUNED_RECORD_SCOPES: readonly RecordScope[] = ['gleif', 'wikidata', 'nominatim', 'photon', 'geoapify', 'overpass', 'webcams'];

/** Auswahl je Herkunft; mehrere Bedingungslisten heißen mehrere Abfragen (der Kern verknüpft Bedingungen nur mit UND). */
const SCOPE_WHERE: Record<RecordScope, Where[][]> = {
  gleif: [[['source_id', '=', 'gleif']]],
  wikidata: [[['source_id', '=', 'wikidata']]],
  nominatim: [[['source_id', '=', 'nominatim']]],
  photon: [[['source_id', '=', 'photon']]],
  geoapify: [[['source_id', '=', 'geoapify']]],
  // je Instanz eine Quelle (`overpass-vk`, `overpass-coffee` …), ohne bekannte Instanz `overpass`
  overpass: [[['source_id', '=', 'overpass']], [['source_id', 'like', 'overpass-%']]],
  // Kameras aus der Umgebungssuche: Quelle ist die Kameraquelle (z. B. `windy`), Herkunft `webcam:<Kamera>`
  webcams: [[['origin_key', 'like', 'webcam:%']]],
};

/** Zeilen je Abfrage beim seitenweisen Lesen (Kern: höchstens 50.000) */
const PAGE = 5_000;
/** Datensätze je Verweisprüfung (`in`-Liste; Kern: höchstens 10.000) */
const BATCH = 500;
/** Höchstzahl Zeilen einer Verweisabfrage; wird sie erreicht, zählt die Prüfung je Datensatz */
const REF_LIMIT = 50_000;

async function listAll(table: 'source_records' | 'audit_logs' | 'merge_log', where: Where[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await db.list(table, { where, orderBy: [{ col: 'id' }], limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

/** Welche dieser Datensätze heute noch eine Eigenschaft oder Fundstelle belegen */
async function referencedNow(ids: string[]): Promise<Set<string>> {
  const used = new Set<string>();
  for (const table of ['entity_properties', 'evidence'] as const) {
    const where: Where[] = [['source_record_id', 'in', ids]];
    if ((await db.count(table, where)) === 0) continue;
    const rows = await db.list(table, { where, limit: REF_LIMIT });
    if (rows.length < REF_LIMIT) {
      for (const r of rows) if (typeof r.source_record_id === 'string') used.add(r.source_record_id);
      continue;
    }
    // so viele Verweise, dass die Liste abgeschnitten sein kann: je Datensatz zählen
    for (const id of ids) if (!used.has(id) && (await db.count(table, [['source_record_id', '=', id]])) > 0) used.add(id);
  }
  return used;
}

/** Alle Werte unter dem Schlüssel `source_record_id`, auch in verschachtelten Zeilen (Schnappschüsse, `__cascade`) */
function recordRefs(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) { for (const v of value) recordRefs(v, out); return; }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    if (k === 'source_record_id' && typeof v === 'string') out.add(v);
    else if (v && typeof v === 'object') recordRefs(v, out);
  }
}

/**
 * Die Protokollsuche findet eine Kennung nur, wenn JSON sie unverändert schreibt. Mit Anführungszeichen, Backslash oder
 * Steuerzeichen bliebe ein Verweis unentdeckt; solche Datensätze entfernt die Wartung nie.
 */
const searchable = (id: string) => !/["\\\u0000-\u001f]/.test(id);

/**
 * Quellendatensätze, auf die eine Zeile wieder zeigen kann, die es heute nicht gibt: Rückgängig (`undone` 0, Vorher-Stand)
 * und Wiederholen (`undone` 1, Nachher-Stand, auch mitgelöschte Kinder in `__cascade`) schreiben gespeicherte Zeilen zurück,
 * ein offenes Entflechten (`merge_log.undone_at` leer) die Angaben aus seinem Schnappschuss. Erst verworfene Schritte
 * (`undone` 2) zählen nicht mehr. Gesucht wird je Präfix `<Quelle>:` der Kennungen, Kennungen ohne dieses Präfix einzeln;
 * das Muster grenzt grob ein (`_` und `%` passen auf mehr), entschieden wird am gelesenen Wert.
 */
async function restorableRecordRefs(candidates: Row[]): Promise<Set<string>> {
  const patterns = new Set<string>();
  for (const r of candidates) {
    const id = r.id as string;
    const prefix = `${String(r.source_id)}:`;
    patterns.add(id.startsWith(prefix) && searchable(prefix) ? `%"source_record_id":"${prefix}%` : `%"source_record_id":"${id}"%`);
  }
  const refs = new Set<string>();
  for (const pattern of patterns) {
    const [before, after, merges] = await Promise.all([
      listAll('audit_logs', [['undone', '!=', 2], ['before_json', 'like', pattern]]),
      listAll('audit_logs', [['undone', '!=', 2], ['after_json', 'like', pattern]]),
      listAll('merge_log', [['undone_at', 'isnull'], ['snapshot_json', 'like', pattern]]),
    ]);
    for (const a of before) recordRefs(a.before_json, refs);
    for (const a of after) recordRefs(a.after_json, refs);
    for (const m of merges) recordRefs(m.snapshot_json, refs);
  }
  return refs;
}

/**
 * Entfernt Quellendatensätze einer Herkunft, auf die nichts mehr zeigt und auch nichts mehr zeigen kann. Liefert die Anzahl.
 *
 * Läuft mit der regulären Wartung (`datasources/logic/service.ts`), nicht beim Löschen eines Objekts oder beim Rückgängigmachen
 * einer Übernahme: Das Löschen nimmt Eigenschaften und eigene Fundstellen in einem Rückgängig-Schritt mit (Kern, `repo.rs`), der
 * Datensatz selbst bleibt. Solange Rückgängig, Wiederholen oder Entflechten eine Angabe mit Verweis auf ihn zurückbringen kann,
 * bleibt er auch hier stehen; Quellendatensätze stehen nicht im Änderungsprotokoll und kämen sonst nicht mit zurück.
 * Geprüft wird in Runden (`BATCH`); unmittelbar vor dem Löschen einer Runde noch einmal, ob inzwischen etwas darauf zeigt.
 */
export async function pruneOrphanRecords(scope: RecordScope): Promise<number> {
  const seen = new Set<string>();
  const records: Row[] = [];
  for (const where of SCOPE_WHERE[scope]) {
    for (const r of await listAll('source_records', where)) {
      if (typeof r.id !== 'string' || seen.has(r.id)) continue;
      seen.add(r.id);
      records.push(r);
    }
  }
  const candidates: Row[] = [];
  for (let i = 0; i < records.length; i += BATCH) {
    const part = records.slice(i, i + BATCH);
    const used = await referencedNow(part.map((r) => r.id as string));
    candidates.push(...part.filter((r) => !used.has(r.id as string) && searchable(r.id as string)));
  }
  if (!candidates.length) return 0;
  const restorable = await restorableRecordRefs(candidates);
  const doomed = candidates.map((r) => r.id as string).filter((id) => !restorable.has(id));
  let removed = 0;
  for (let i = 0; i < doomed.length; i += BATCH) {
    const part = doomed.slice(i, i + BATCH);
    const usedMeanwhile = await referencedNow(part);
    for (const id of part) {
      if (usedMeanwhile.has(id)) continue;
      removed += (await rpc('repo.delete', { table: 'source_records', id, actor: 'system' })).deleted;
    }
  }
  return removed;
}

/**
 * Für die reguläre Wartung: alle Herkünfte nacheinander (`PRUNED_RECORD_SCOPES`). Scheitert eine, laufen die übrigen weiter;
 * der Fehler steht im Protokoll. Liefert die Anzahl entfernter Datensätze.
 */
export async function pruneSourceRecords(): Promise<number> {
  let removed = 0;
  for (const scope of PRUNED_RECORD_SCOPES) {
    try {
      removed += await pruneOrphanRecords(scope);
    } catch (e) {
      console.error(`Wartung: verwaiste Rohdatensätze (${scope}) nicht aufgeräumt`, e);
    }
  }
  return removed;
}
