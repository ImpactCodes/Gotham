/**
 * Fälle anlegen, ändern, archivieren, duplizieren; Fallobjekte, Notizen und Hypothesen. Eingaben werden geprüft, bevor
 * sie den Kern erreichen. Die Fallnummer vergibt der Kern nach dem Schema GTH-JJJJ-NNNN.
 */
import type { CaseItemKind } from '@/core/actions';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { CoreError, rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';

export const CASE_STATUS: Record<string, Bi> = {
  open: { de: 'Offen', en: 'Open' },
  active: { de: 'In Bearbeitung', en: 'In progress' },
  review: { de: 'In Prüfung', en: 'In review' },
  closed: { de: 'Abgeschlossen', en: 'Closed' },
  archived: { de: 'Archiviert', en: 'Archived' },
};
export const CASE_PRIORITY: Record<string, Bi> = {
  low: { de: 'Niedrig', en: 'Low' },
  normal: { de: 'Normal', en: 'Normal' },
  high: { de: 'Hoch', en: 'High' },
  critical: { de: 'Kritisch', en: 'Critical' },
};
export type CaseStatus = 'open' | 'active' | 'review' | 'closed' | 'archived';
export type CasePriority = 'low' | 'normal' | 'high' | 'critical';
const PRIORITY_RANK: Record<string, number> = { critical: 3, high: 2, normal: 1, low: 0 };

export const CASE_ITEM_KINDS: Record<CaseItemKind, Bi> = {
  entity: { de: 'Objekt', en: 'Object' }, document: { de: 'Dokument', en: 'Document' }, article: { de: 'Nachricht', en: 'News article' },
  event: { de: 'Ereignis', en: 'Event' }, location: { de: 'Ort', en: 'Location' }, map_view: { de: 'Kartenansicht', en: 'Map view' },
  graph_view: { de: 'Graphansicht', en: 'Graph view' }, search: { de: 'Suche', en: 'Search' }, webcam: { de: 'Webcam', en: 'Webcam' },
  conversation: { de: 'KI-Unterhaltung', en: 'AI conversation' }, report: { de: 'Bericht', en: 'Report' }, url: { de: 'Verweis', en: 'Link' },
};

export const NOTE_KINDS: Record<string, Bi> = {
  note: { de: 'Notiz', en: 'Note' }, hypothesis: { de: 'Hypothese', en: 'Hypothesis' }, question: { de: 'Offene Frage', en: 'Open question' },
  assessment: { de: 'Einschätzung', en: 'Assessment' },
};
export const HYPOTHESIS_STATUS: Record<string, Bi> = {
  open: { de: 'Ungeprüft', en: 'Untested' }, supported: { de: 'Gestützt', en: 'Supported' }, refuted: { de: 'Widerlegt', en: 'Refuted' },
  uncertain: { de: 'Unklar', en: 'Uncertain' },
};

/** Schema der Fallnummer: GTH-JJJJ-NNNN, fortlaufend je Kalenderjahr */
export const CASE_NO = /^GTH-(\d{4})-(\d{4,})$/;
export function parseCaseNo(caseNo: string): { year: number; seq: number } | null {
  const m = CASE_NO.exec(caseNo.trim());
  return m ? { year: Number(m[1]), seq: Number(m[2]) } : null;
}

export class CaseInputError extends Error {
  readonly field: string;
  constructor(field: string, de: string, en: string) {
    super(tr(de, en));
    this.name = 'CaseInputError';
    this.field = field;
  }
}

export interface CaseInput {
  title: string;
  description?: string | null;
  /** Recherchefrage */
  question?: string | null;
  priority?: CasePriority;
  tags?: string[];
  /** Untersuchungszeitraum */
  periodFrom?: number | null; periodTo?: number | null;
}

export function cleanTags(tags: unknown): string[] {
  const out: string[] = [];
  for (const t of Array.isArray(tags) ? tags : []) {
    const v = typeof t === 'string' ? t.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, 30);
}

function checkTitle(title: unknown): string {
  const t = typeof title === 'string' ? title.trim() : '';
  if (!t) throw new CaseInputError('title', 'Der Titel fehlt.', 'The title is missing.');
  if (t.length > 300) throw new CaseInputError('title', 'Der Titel ist länger als 300 Zeichen.', 'The title is longer than 300 characters.');
  return t;
}
function checkPriority(p: unknown): CasePriority {
  if (typeof p !== 'string' || !(p in CASE_PRIORITY)) throw new CaseInputError('priority', `Unbekannte Priorität „${String(p)}“.`, `Unknown priority "${String(p)}".`);
  return p as CasePriority;
}
function checkPeriod(from: number | null | undefined, to: number | null | undefined) {
  if (from != null && to != null && from > to) throw new CaseInputError('periodTo', 'Der Zeitraum endet vor seinem Beginn.', 'The period ends before it starts.');
}

const changed = (caseId: string) => {
  bus.emit('case:changed', { caseId });
};

/** Legt einen Fall an. Der Kern vergibt die Fallnummer. */
export async function createCase(input: CaseInput): Promise<Row> {
  const title = checkTitle(input.title);
  const priority = checkPriority(input.priority ?? 'normal');
  checkPeriod(input.periodFrom, input.periodTo);
  let row = await rpc('cases.create', {
    title, priority, tags: cleanTags(input.tags),
    description: input.description?.trim() || undefined, question: input.question?.trim() || undefined,
  });
  if (input.periodFrom != null || input.periodTo != null) {
    row = await rpc('repo.upsert', { table: 'cases', row: { id: row.id, period_from: input.periodFrom ?? null, period_to: input.periodTo ?? null } });
  }
  bus.emit('data:changed', { table: 'cases', id: row.id });
  return row;
}

export interface CasePatch extends Partial<CaseInput> { status?: CaseStatus }

/** Ändert Felder eines Falls; nicht genannte bleiben. Archivieren läuft über `archive`. */
export async function updateCase(id: string, patch: CasePatch): Promise<Row> {
  const row: Row = { id };
  if (patch.title !== undefined) row.title = checkTitle(patch.title);
  if (patch.description !== undefined) row.description = patch.description?.trim() || null;
  if (patch.question !== undefined) row.question = patch.question?.trim() || null;
  if (patch.priority !== undefined) row.priority = checkPriority(patch.priority);
  if (patch.tags !== undefined) row.tags_json = cleanTags(patch.tags);
  if (patch.periodFrom !== undefined) row.period_from = patch.periodFrom;
  if (patch.periodTo !== undefined) row.period_to = patch.periodTo;
  checkPeriod(patch.periodFrom, patch.periodTo);
  if (patch.status !== undefined) {
    if (!(patch.status in CASE_STATUS)) throw new CaseInputError('status', `Unbekannter Status „${patch.status}“.`, `Unknown status "${patch.status}".`);
    row.status = patch.status;
    row.archived_at = patch.status === 'archived' ? Date.now() : null;
  }
  if (Object.keys(row).length === 1) throw new CaseInputError('patch', 'Keine Änderung angegeben.', 'No change given.');
  const saved = await db.save('cases', row);
  changed(id);
  return saved;
}

/** Archiviert einen Fall: Er bleibt vollständig erhalten und durchsuchbar, erscheint aber nicht mehr unter den laufenden. */
export const archive = (id: string) => updateCase(id, { status: 'archived' });

/** Holt einen Fall aus dem Archiv zurück, mit dem Status, den er vor dem Archivieren hatte (laut Protokoll), sonst „offen“. */
export async function unarchive(id: string): Promise<Row> {
  const log = await db.list('audit_logs', { where: [['table_name', '=', 'cases'], ['row_id', '=', id], ['action', '=', 'update']], orderBy: [{ col: 'id', desc: true }], limit: 200 })
    .catch(() => [] as Row[]);
  const step = log.find((l) => l.after_json?.status === 'archived' && l.before_json?.status && l.before_json.status !== 'archived');
  const previous = step && step.before_json.status in CASE_STATUS ? (step.before_json.status as CaseStatus) : 'open';
  return updateCase(id, { status: previous });
}

/** Löscht einen Fall samt Fallobjekten (rückgängig über Strg+Z). Notizen, Aussagen und Ansichten des Falls gehen mit. */
export async function deleteCase(id: string): Promise<void> {
  const group = crypto.randomUUID();
  for (const table of ['notes', 'claims', 'graph_layouts', 'map_layouts', 'reports'] as const) {
    for (const r of await db.list(table, { where: [['case_id', '=', id]], limit: 50_000 })) await rpc('repo.delete', { table, id: r.id, group });
  }
  // Orte und Unterhaltungen gehören auch anderen Ansichten: Sie bleiben und verlieren nur den Bezug
  for (const table of ['locations', 'ai_conversations'] as const) {
    for (const r of await db.list(table, { where: [['case_id', '=', id]], limit: 50_000 })) await rpc('repo.upsert', { table, row: { id: r.id, case_id: null }, group });
  }
  await db.remove('cases', id, group);
  changed(id);
}

export interface DuplicateResult {
  case: Row;
  /** was über die Kopie des Kerns (Fall, Fallobjekte, Notizen) hinaus übernommen wurde */
  copied: { claims: number; evidence: number; graphLayouts: number; mapLayouts: number; locations: number };
  /** nicht kopiert: gehören zum ursprünglichen Fall */
  notCopied: { conversations: number; reports: number };
}

/**
 * Dupliziert einen Fall mit neuer Fallnummer. Der Kern kopiert Fall, Fallobjekte und Notizen; Aussagen samt Fundstellen,
 * gespeicherte Karten- und Graphansichten und Orte kommen hier dazu. KI-Unterhaltungen und Berichte bleiben beim Original.
 */
export async function duplicate(caseId: string): Promise<DuplicateResult> {
  const created = await rpc('cases.duplicate', { caseId });
  const newId = created.id as string;
  const group = crypto.randomUUID();
  const own = (table: 'claims' | 'graph_layouts' | 'map_layouts' | 'locations' | 'ai_conversations' | 'reports') => db.list(table, { where: [['case_id', '=', caseId]], limit: 50_000 });
  const [claims, graphs, maps, locations, conversations, reports] = await Promise.all([own('claims'), own('graph_layouts'), own('map_layouts'), own('locations'), own('ai_conversations'), own('reports')]);
  const fresh = ({ id: _id, created_at: _c, updated_at: _u, ...rest }: Row): Row => ({ ...rest, case_id: newId });
  // Kopiert der Kern einen Teil eines Tages selbst, wird er hier nicht ein zweites Mal angelegt
  const missing = async (table: 'claims' | 'graph_layouts' | 'map_layouts' | 'locations') => (await db.count(table, [['case_id', '=', newId]])) === 0;
  const copyAll = async (table: 'graph_layouts' | 'map_layouts' | 'locations', rows: Row[]) =>
    (rows.length && (await missing(table)) ? (await rpc('repo.upsert_many', { table, rows: rows.map(fresh), group })).count : 0);

  let evidence = 0;
  const copyClaims = claims.length > 0 && (await missing('claims'));
  for (const claim of copyClaims ? claims : []) {
    const copy = await rpc('repo.upsert', { table: 'claims', row: fresh(claim), group });
    const proofs = await db.list('evidence', { where: [['claim_id', '=', claim.id]], limit: 10_000 });
    if (proofs.length) {
      evidence += (await rpc('repo.upsert_many', { table: 'evidence', rows: proofs.map(({ id: _id, created_at: _c, ...rest }) => ({ ...rest, claim_id: copy.id })), group })).count;
    }
  }
  const copied = { claims: copyClaims ? claims.length : 0, evidence, graphLayouts: await copyAll('graph_layouts', graphs), mapLayouts: await copyAll('map_layouts', maps), locations: await copyAll('locations', locations) };
  bus.emit('data:changed', { table: 'cases', id: newId });
  return { case: created, copied, notCopied: { conversations: conversations.length, reports: reports.length } };
}

/* ── Fallobjekte ──────────────────────────────────────────────────────── */
export interface CaseItemInput { kind: CaseItemKind; refId?: string | null; label: string; payload?: unknown }
export type AddItemResult = { status: 'added'; item: Row } | { status: 'exists' };

/**
 * Legt etwas im Fall ab, ohne Meldung an den Nutzer (dafür gibt es `addToCase` in `@/core/actions`, das dieselbe Tabelle
 * schreibt und dasselbe Ereignis `case:changed` sendet). Ein Verweis liegt je Fall nur einmal.
 */
export async function addItem(caseId: string, input: CaseItemInput, group?: string): Promise<AddItemResult> {
  if (!(input.kind in CASE_ITEM_KINDS)) throw new CaseInputError('kind', `Unbekannte Art „${input.kind}“.`, `Unknown kind "${input.kind}".`);
  const label = input.label?.trim();
  if (!label) throw new CaseInputError('label', 'Die Bezeichnung fehlt.', 'The label is missing.');
  if (input.kind === 'url' && !/^https?:\/\//i.test(input.refId ?? '')) throw new CaseInputError('refId', 'Ein Verweis braucht eine Adresse mit http:// oder https://.', 'A link needs an address starting with http:// or https://.');
  try {
    const item = await rpc('repo.upsert', { table: 'case_items', row: { case_id: caseId, kind: input.kind, ref_id: input.refId ?? null, label: label.slice(0, 500), payload_json: input.payload ?? null }, group });
    bus.emit('data:changed', { table: 'case_items', id: item.id });
    changed(caseId);
    return { status: 'added', item };
  } catch (e) {
    if (e instanceof CoreError && e.code === 'conflict') return { status: 'exists' };
    throw e;
  }
}
export async function removeItem(caseId: string, itemId: string): Promise<void> {
  await db.remove('case_items', itemId);
  changed(caseId);
}
/** Speichert eine Karten-, Graph- oder Suchansicht als Fallobjekt; `payload` ist der Zustand der Ansicht. */
export const saveView = (caseId: string, kind: 'map_view' | 'graph_view' | 'search', label: string, payload: unknown) => addItem(caseId, { kind, label, payload });

/* ── Notizen, Hypothesen, offene Fragen ───────────────────────────────── */
export interface CaseNoteInput { kind?: 'note' | 'hypothesis' | 'question' | 'assessment'; title?: string | null; body: string; status?: string | null; entityId?: string | null; documentId?: string | null }

export async function addNote(caseId: string, n: CaseNoteInput): Promise<Row> {
  const kind = n.kind ?? 'note';
  if (!(kind in NOTE_KINDS)) throw new CaseInputError('kind', `Unbekannte Art „${kind}“.`, `Unknown kind "${kind}".`);
  if (!n.body?.trim() && !n.title?.trim()) throw new CaseInputError('body', 'Die Notiz ist leer.', 'The note is empty.');
  if (kind === 'hypothesis' && n.status != null && !(n.status in HYPOTHESIS_STATUS)) throw new CaseInputError('status', `Unbekannter Stand „${n.status}“.`, `Unknown state "${n.status}".`);
  const saved = await db.save('notes', {
    case_id: caseId, kind, title: n.title?.trim() || null, body: n.body?.trim() ?? '', entity_id: n.entityId ?? null, document_id: n.documentId ?? null,
    status: n.status ?? (kind === 'hypothesis' || kind === 'question' ? 'open' : null),
  });
  changed(caseId);
  return saved;
}
export async function updateNote(caseId: string, noteId: string, patch: Partial<Pick<CaseNoteInput, 'title' | 'body' | 'status'>>): Promise<Row> {
  const row: Row = { id: noteId };
  if (patch.title !== undefined) row.title = patch.title?.trim() || null;
  if (patch.body !== undefined) row.body = patch.body.trim();
  if (patch.status !== undefined) row.status = patch.status;
  const saved = await db.save('notes', row);
  changed(caseId);
  return saved;
}
export async function removeNote(caseId: string, noteId: string): Promise<void> {
  await db.remove('notes', noteId);
  changed(caseId);
}

/* ── Liste ────────────────────────────────────────────────────────────── */
export interface CaseSummary {
  id: string; caseNo: string; title: string; description: string | null; question: string | null;
  status: string; statusLabel: Bi; priority: string; priorityLabel: Bi; tags: string[];
  periodFrom: number | null; periodTo: number | null;
  createdAt: number; updatedAt: number; archivedAt: number | null;
  /** Die Fallnummer folgt dem Schema (importierte Fälle können abweichen) */
  caseNoValid: boolean;
}
export const caseSummary = (r: Row): CaseSummary => ({
  id: r.id, caseNo: r.case_no, title: r.title, description: r.description ?? null, question: r.question ?? null,
  status: r.status, statusLabel: CASE_STATUS[r.status] ?? { de: r.status, en: r.status },
  priority: r.priority, priorityLabel: CASE_PRIORITY[r.priority] ?? { de: r.priority, en: r.priority },
  tags: cleanTags(r.tags_json), periodFrom: r.period_from ?? null, periodTo: r.period_to ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at ?? null, caseNoValid: CASE_NO.test(r.case_no ?? ''),
});

export interface CaseListQuery {
  /** Standard: alle außer archivierten */
  status?: string[];
  archived?: 'exclude' | 'include' | 'only';
  priority?: string[];
  /** Fälle, die jedes dieser Tags tragen */
  tags?: string[];
  /** Teil von Titel, Fallnummer, Beschreibung oder Recherchefrage */
  text?: string;
  sort?: 'updated' | 'created' | 'caseNo' | 'priority' | 'title';
  desc?: boolean;
}

/** Fälle nach Filtern. Wirft bei einem Fehler des Kerns; eine leere Liste heißt „keine Fälle“. */
export async function listCases(q: CaseListQuery = {}): Promise<CaseSummary[]> {
  const rows = await db.list('cases', { orderBy: [{ col: 'updated_at', desc: true }], limit: 50_000 });
  const needle = q.text?.trim().toLowerCase();
  const tags = cleanTags(q.tags).map((t) => t.toLowerCase());
  const archived = q.archived ?? 'exclude';
  const list = rows.map(caseSummary).filter((c) => {
    const isArchived = c.status === 'archived';
    if (archived === 'exclude' && isArchived && !q.status?.includes('archived')) return false;
    if (archived === 'only' && !isArchived) return false;
    if (q.status?.length && !q.status.includes(c.status)) return false;
    if (q.priority?.length && !q.priority.includes(c.priority)) return false;
    if (tags.length && !tags.every((t) => c.tags.some((x) => x.toLowerCase() === t))) return false;
    if (needle && ![c.title, c.caseNo, c.description, c.question].some((v) => v?.toLowerCase().includes(needle))) return false;
    return true;
  });
  const key = q.sort ?? 'updated';
  const order = (a: CaseSummary, b: CaseSummary) =>
    key === 'created' ? a.createdAt - b.createdAt
      : key === 'caseNo' ? a.caseNo.localeCompare(b.caseNo, undefined, { numeric: true })
        : key === 'priority' ? (PRIORITY_RANK[a.priority] ?? -1) - (PRIORITY_RANK[b.priority] ?? -1)
          : key === 'title' ? a.title.localeCompare(b.title)
            : a.updatedAt - b.updatedAt;
  const desc = q.desc ?? (key === 'updated' || key === 'created' || key === 'priority');
  return list.sort((a, b) => (desc ? -order(a, b) : order(a, b)) || a.caseNo.localeCompare(b.caseNo, undefined, { numeric: true }));
}
