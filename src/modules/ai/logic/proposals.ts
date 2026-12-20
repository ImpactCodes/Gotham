/**
 * Prüfliste der KI-Vorschläge (`ai_proposals`): auflisten, übernehmen, verwerfen. Erst die Übernahme durch den Nutzer legt
 * etwas im Bestand an, und zwar über die Logik des Objektmoduls (gleiche Prüfungen wie bei eigener Eingabe), mit
 * Herkunft `ai`, Handelnder `user` und einer Änderungsgruppe (ein Schritt für Strg+Z). Eine Fundstelle (`evidence`) entsteht
 * nur aus einem geprüften Zitat; ein unbelegter Vorschlag wird ohne Fundstelle übernommen und als unbelegt gemeldet.
 *
 * Arten: entity (Objekt), relationship (Beziehung), event und fact (Aussage in `claims`), contradiction (bleibt Vorschlag;
 * übernommen erscheint er im Bericht als „von GOTHAM AI erkannt, geprüft“).
 */
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { addEvidence, addRelationship, createObject, ObjectInputError, setRelationshipStatus } from '@/modules/objects/logic';
import { OBJECT_TYPES } from '@/modules/graph/logic/model';
import { AiError, scrub } from './errors';
import type { ProposalKind } from './extract';
import { cleanMeta } from './prompt';
import { RELATION_TYPES } from './tools';
import { safeUrl, type WebSource } from './web';

export type ProposalStatus = 'pending' | 'accepted' | 'rejected';
export interface ProposalLocation { documentId: string | null; version: number | null; page: number | null; startChar: number | null; endChar: number | null }
/** Webquelle eines Vorschlags aus der Websuche: Beleg ist die Adresse mit dem zitierten Wortlaut der Suche */
export interface WebEvidence {
  url: string; title: string; domain: string | null;
  /** zitierter Wortlaut laut Suche; nicht lokal geprüft */
  citedText: string;
  /** Abrufzeit (Ankunft des Suchergebnisses) */
  retrievedAt: number | null;
  /** Seitenstand laut Suche (Text des Anbieters) */
  pageAge: string | null;
  query: string | null;
  conversationId: string; messageId: string;
}
export interface ProposalView {
  id: string; kind: ProposalKind; status: ProposalStatus;
  createdAt: number; decidedAt: number | null; caseId: string | null;
  documentId: string | null; page: number | null; quote: string | null; rationale: string | null;
  /** Zitat steht wörtlich im gespeicherten Dokument; sonst „unbelegt“. Webvorschläge sind nie lokal geprüft (`false`). */
  verified: boolean;
  location: ProposalLocation | null;
  /** Anzeigetext */
  label: string;
  payload: Record<string, any>;
  /** Herkunft: Dokumentaufgabe, Werkzeug des Modells oder Webquelle aus der Websuche */
  origin: 'document' | 'tool' | 'web';
  /** nur bei Herkunft `web`: Adresse, Titel, Zitat und Abrufzeit; wird bei der Übernahme zur Fundstelle mit URL */
  web: WebEvidence | null;
}

const webOf = (payload: Record<string, any>): WebEvidence | null => {
  const w = payload.origin === 'web' ? payload.web : null;
  const url = safeUrl(w?.url);
  if (!w || !url) return null;
  return {
    url, title: String(w.title ?? ''), domain: w.domain ?? null, citedText: String(w.citedText ?? ''), retrievedAt: typeof w.retrievedAt === 'number' ? w.retrievedAt : null,
    pageAge: w.pageAge ?? null, query: w.query ?? null, conversationId: String(w.conversationId ?? ''), messageId: String(w.messageId ?? ''),
  };
};

const toView = (r: Row): ProposalView => {
  const payload = (r.payload_json && typeof r.payload_json === 'object' ? r.payload_json : {}) as Record<string, any>;
  const label = payload.summary ?? (payload.fromName && payload.toName ? `${payload.fromName} → ${payload.toName} (${payload.type})` : payload.name ?? r.kind);
  return {
    id: r.id, kind: r.kind, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at ?? null, caseId: r.case_id ?? null,
    documentId: r.document_id ?? null, page: r.page ?? null, quote: r.quote ?? null, rationale: r.rationale ?? null,
    verified: payload.verified === true, location: payload.location ?? null, label: String(label), payload,
    origin: payload.origin === 'web' ? 'web' : payload.origin === 'tool' ? 'tool' : 'document', web: webOf(payload),
  };
};

export interface ProposalQuery { status?: ProposalStatus; kind?: ProposalKind; documentId?: string; caseId?: string; limit?: number }
/** Vorschläge, neueste zuerst */
export async function listProposals(q: ProposalQuery = {}): Promise<ProposalView[]> {
  const where: [string, '=', unknown][] = [];
  if (q.status) where.push(['status', '=', q.status]);
  if (q.kind) where.push(['kind', '=', q.kind]);
  if (q.documentId) where.push(['document_id', '=', q.documentId]);
  if (q.caseId) where.push(['case_id', '=', q.caseId]);
  const rows = await db.list('ai_proposals', { where, orderBy: [{ col: 'created_at', desc: true }], limit: Math.min(Math.max(q.limit ?? 500, 1), 5000) });
  return rows.map(toView);
}

export interface Candidate { id: string; name: string; type: string; country: string | null }
export type Decision =
  /** `webSource`: Fundstelle ist eine Webadresse (Vorschlag aus der Websuche), kein geprüftes Dokumentzitat */
  | { status: 'accepted'; created: { table: string; id: string }[]; unsupported: boolean; webSource?: boolean }
  | { status: 'rejected' }
  /** Es gibt gleichnamige Objekte oder die Enden einer Beziehung fehlen: Auswahl des Nutzers nötig */
  | { status: 'needs_decision'; reason: 'possible_duplicate' | 'ends_missing'; candidates: { field: 'entity' | 'from' | 'to'; name: string; options: Candidate[] }[] }
  | { status: 'already_decided'; decision: ProposalStatus }
  | { status: 'not_found' }
  | { status: 'invalid'; message: string };

export interface AcceptChoice {
  /** Fundstelle an dieses vorhandene Objekt hängen statt ein neues anzulegen */
  entityId?: string;
  /** trotz gleichnamiger Objekte neu anlegen */
  createNew?: boolean;
  /** Enden einer Beziehung aus der Extraktion */
  fromId?: string; toId?: string;
  /** Objekt, auf das sich eine Aussage bezieht (optional) */
  subjectId?: string;
  /** Objekttyp abweichend vom Vorschlag (Wert aus OBJECT_TYPES) */
  type?: string;
}

async function load(id: string): Promise<Row | null> { return rpc('repo.get', { table: 'ai_proposals', id }); }

/** Gleichnamige Objekte (Groß-/Kleinschreibung egal) als Auswahl */
async function sameName(name: string, type?: string): Promise<Candidate[]> {
  const clean = name.trim();
  if (!clean) return [];
  const rows = await db.list('entities', { where: [['name', 'like', clean.replace(/[%_]/g, ' ').trim()], ['merged_into', 'isnull']], limit: 20 });
  return rows.filter((r) => !type || r.type === type).map((r) => ({ id: r.id, name: r.name, type: r.type, country: r.country ?? null }));
}

/**
 * Fundstelle zur Übernahme: ein geprüftes Dokumentzitat oder, bei Vorschlägen aus der Websuche, die Adresse der Webseite mit dem
 * zitierten Wortlaut der Suche (Webquelle, nicht lokal geprüft; der Nutzer hat sie mit der Übernahme bestätigt).
 */
const evidenceOf = (p: ProposalView): { documentId?: string; version?: number; page?: number; startChar?: number; endChar?: number; quote?: string; url?: string } | null => {
  if (p.web) return { url: p.web.url, quote: p.web.citedText || undefined };
  return p.verified && p.location?.documentId && p.quote
    ? { documentId: p.location.documentId, version: p.location.version ?? undefined, page: p.location.page ?? undefined, startChar: p.location.startChar ?? undefined, endChar: p.location.endChar ?? undefined, quote: p.quote }
    : null;
};

async function finish(p: ProposalView, status: 'accepted' | 'rejected', extra: Record<string, unknown> = {}): Promise<void> {
  await rpc('repo.upsert', { table: 'ai_proposals', actor: 'user', row: { id: p.id, status, decided_at: Date.now(), payload_json: { ...p.payload, ...extra } } });
  bus.emit('data:changed', { table: 'ai_proposals', id: p.id });
}

/**
 * Übernimmt einen Vorschlag in den Bestand. Ohne nötige Auswahl (gleichnamige Objekte, fehlende Enden) kommt
 * `needs_decision` mit Vorschlägen zurück und es wird nichts geschrieben.
 */
export async function acceptProposal(id: string, choice: AcceptChoice = {}): Promise<Decision> {
  const row = await load(id);
  if (!row) return { status: 'not_found' };
  const p = toView(row);
  if (p.status !== 'pending') return { status: 'already_decided', decision: p.status };
  const group = `ai-accept-${p.id}`;
  const opts = { actor: 'user' as const, group };
  const ev = evidenceOf(p);
  const created: { table: string; id: string }[] = [];
  try {
    switch (p.kind) {
      case 'entity': {
        const type = choice.type ?? p.payload.entityType ?? 'custom';
        if (!Object.hasOwn(OBJECT_TYPES, type)) return { status: 'invalid', message: tr(`Unbekannter Objekttyp „${type}“.`, `Unknown object type "${type}".`) };
        let entityId: string | undefined = choice.entityId;
        if (!entityId) {
          const candidates = await sameName(String(p.payload.name ?? ''), type);
          if (candidates.length && !choice.createNew) return { status: 'needs_decision', reason: 'possible_duplicate', candidates: [{ field: 'entity', name: String(p.payload.name), options: candidates }] };
          const out = await createObject({ type, name: String(p.payload.name ?? '').slice(0, 300), country: p.payload.country ?? null, origin: 'ai' }, opts);
          const newId: string = out.status === 'created' ? out.object.id : out.existing.id;
          entityId = newId;
          if (out.status === 'created') created.push({ table: 'entities', id: newId });
        }
        if (ev) created.push({ table: 'evidence', id: (await addEvidence({ entityId, ...ev }, opts)).id });
        await finish(p, 'accepted', { acceptedEntityId: entityId, created });
        return { status: 'accepted', created, unsupported: !ev, ...(p.web ? { webSource: true } : {}) };
      }
      case 'relationship': {
        if (p.payload.relationshipId) {
          // Vorschlag eines Werkzeugs: die Beziehung steht schon als `proposed` im Graphen
          await setRelationshipStatus(String(p.payload.relationshipId), 'confirmed');
          await finish(p, 'accepted');
          return { status: 'accepted', created: [{ table: 'relationships', id: String(p.payload.relationshipId) }], unsupported: !p.verified };
        }
        const fromId = choice.fromId ?? p.payload.fromId;
        const toId = choice.toId ?? p.payload.toId;
        if (!fromId || !toId) {
          const [from, to] = await Promise.all([sameName(String(p.payload.from ?? '')), sameName(String(p.payload.to ?? ''))]);
          return {
            status: 'needs_decision', reason: 'ends_missing',
            candidates: [...(!fromId ? [{ field: 'from' as const, name: String(p.payload.from ?? ''), options: from }] : []), ...(!toId ? [{ field: 'to' as const, name: String(p.payload.to ?? ''), options: to }] : [])],
          };
        }
        const rel = await addRelationship({ fromId, toId, type: String(p.payload.relation ?? 'related_to'), status: 'confirmed', origin: 'ai', rationale: p.rationale }, opts);
        created.push({ table: 'relationships', id: rel.id });
        if (ev) created.push({ table: 'evidence', id: (await addEvidence({ relationshipId: rel.id, ...ev }, opts)).id });
        await finish(p, 'accepted', { created });
        return { status: 'accepted', created, unsupported: !ev, ...(p.web ? { webSource: true } : {}) };
      }
      case 'event': case 'fact': {
        const claim = await db.save('claims', {
          subject_id: choice.subjectId ?? null, predicate: String(p.payload.category ?? p.kind), value: String(p.payload.value ?? p.payload.name ?? '').slice(0, 1000),
          status: ev ? 'supported' : 'open', origin: 'ai', case_id: p.caseId,
        }, opts);
        created.push({ table: 'claims', id: claim.id });
        if (ev) created.push({ table: 'evidence', id: (await addEvidence({ claimId: claim.id, ...ev }, opts)).id });
        await finish(p, 'accepted', { created });
        return { status: 'accepted', created, unsupported: !ev, ...(p.web ? { webSource: true } : {}) };
      }
      case 'contradiction':
        await finish(p, 'accepted');
        return { status: 'accepted', created: [], unsupported: !p.verified };
      default:
        return { status: 'invalid', message: tr(`Unbekannte Vorschlagsart „${String(p.kind)}“.`, `Unknown proposal kind "${String(p.kind)}".`) };
    }
  } catch (e) {
    if (e instanceof ObjectInputError) return { status: 'invalid', message: e.message };
    throw e;
  }
}

/** Verwirft einen Vorschlag. Eine schon als `proposed` gespeicherte Beziehung wird `rejected` (bleibt nachvollziehbar). */
export async function rejectProposal(id: string): Promise<Decision> {
  const row = await load(id);
  if (!row) return { status: 'not_found' };
  const p = toView(row);
  if (p.status !== 'pending') return { status: 'already_decided', decision: p.status };
  if (p.kind === 'relationship' && p.payload.relationshipId) await setRelationshipStatus(String(p.payload.relationshipId), 'rejected');
  await finish(p, 'rejected');
  return { status: 'rejected' };
}

/* ── Vorschläge aus der Websuche ──────────────────────────────────────── */
export type WebProposalKind = 'entity' | 'fact' | 'event' | 'relationship';
export const WEB_PROPOSAL_KINDS: readonly WebProposalKind[] = ['entity', 'fact', 'event', 'relationship'];
export interface WebProposalInput {
  convId: string;
  /** Antwort, in der die Webquelle steht (`ChatMessage.id`) */
  messageId: string;
  /** Nummer der Webquelle in dieser Antwort (`WebSource.n`) */
  source: number;
  kind: WebProposalKind;
  /** entity: Name des Objekts */
  name?: string;
  /** entity: Objekttyp (Wert aus OBJECT_TYPES, Standard `custom`) */
  entityType?: string;
  /** fact/event: die Aussage, wie sie in die Akte soll */
  value?: string;
  /** fact/event: Art der Aussage (Prädikat), Standard `web` */
  category?: string;
  /** relationship: Namen der beiden Enden (Auswahl der Objekte bei der Übernahme) und Art der Beziehung */
  from?: string; to?: string; relation?: string;
  /** Begründung; Standard nennt Titel, Domain und Abrufzeit der Webquelle */
  rationale?: string;
  caseId?: string | null;
}

const need = (v: unknown, max: number, what: string): string => {
  const s = typeof v === 'string' ? scrub(v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()) : '';
  if (!s) throw new AiError('invalid_input', tr(`${what} fehlt.`, `${what} is missing.`));
  if (s.length > max) throw new AiError('invalid_input', tr(`${what} ist zu lang (höchstens ${max} Zeichen).`, `${what} is too long (at most ${max} characters).`));
  return s;
};

/**
 * Legt aus einer Webquelle einer Antwort einen offenen Vorschlag an (`ai_proposals`), auf ausdrückliche Handlung des Nutzers.
 * Webinhalte gehen nie direkt in Akten: Erst `acceptProposal` legt Objekt, Aussage oder Beziehung an, mit der URL als
 * Fundstelle. Wirft `invalid_input`, wenn Antwort oder Quelle fehlen, die Adresse kein `http(s)` ist oder Angaben fehlen.
 */
export async function proposeFromWeb(p: WebProposalInput): Promise<ProposalView> {
  if (!WEB_PROPOSAL_KINDS.includes(p.kind)) throw new AiError('invalid_input', tr('Unbekannte Vorschlagsart.', 'Unknown proposal kind.'));
  const row = await rpc('repo.get', { table: 'ai_messages', id: p.messageId });
  if (!row || row.conversation_id !== p.convId || row.role !== 'assistant') throw new AiError('invalid_input', tr('Diese Antwort gibt es nicht (mehr).', 'This answer no longer exists.'));
  const meta = (row.meta_json ?? {}) as { webSources?: WebSource[] };
  const src = (meta.webSources ?? []).find((s) => s.n === p.source);
  if (!src) throw new AiError('invalid_input', tr('Diese Webquelle gibt es in der Antwort nicht.', 'This web source does not exist in the answer.'));
  const url = safeUrl(src.url);
  if (!url) throw new AiError('invalid_input', tr('Die Webquelle hat keine gültige http(s)-Adresse und kann kein Beleg sein.', 'The web source has no valid http(s) address and cannot be evidence.'));

  const payload: Record<string, unknown> = {
    origin: 'web', verified: false,
    web: {
      url, title: cleanMeta(src.title, 300), domain: src.domain, citedText: cleanMeta(src.citedText, 600), retrievedAt: src.retrievedAt, pageAge: src.pageAge,
      query: src.query, conversationId: p.convId, messageId: p.messageId, source: src.n,
    },
  };
  switch (p.kind) {
    case 'entity': {
      const type = p.entityType ?? 'custom';
      if (!Object.hasOwn(OBJECT_TYPES, type)) throw new AiError('invalid_input', tr(`Unbekannter Objekttyp „${cleanMeta(type, 40)}“.`, `Unknown object type "${cleanMeta(type, 40)}".`));
      const name = need(p.name, 300, tr('Der Name', 'The name'));
      Object.assign(payload, { name, entityType: type, summary: name });
      break;
    }
    case 'fact': case 'event': {
      const value = need(p.value, 1000, tr('Die Aussage', 'The statement'));
      const category = p.category != null ? need(p.category, 80, tr('Die Art der Aussage', 'The kind of statement')) : 'web';
      Object.assign(payload, { value, category, summary: value.length > 160 ? `${value.slice(0, 159)}…` : value });
      break;
    }
    case 'relationship': {
      const from = need(p.from, 300, tr('Das Ausgangsobjekt', 'The source object'));
      const to = need(p.to, 300, tr('Das Zielobjekt', 'The target object'));
      const relation = p.relation ?? 'related_to';
      if (!(RELATION_TYPES as readonly string[]).includes(relation)) throw new AiError('invalid_input', tr(`Unbekannte Beziehungsart „${cleanMeta(relation, 40)}“.`, `Unknown relationship type "${cleanMeta(relation, 40)}".`));
      Object.assign(payload, { from, to, relation, summary: `${from} → ${to} (${relation})` });
      break;
    }
  }
  const when = src.retrievedAt ? new Date(src.retrievedAt).toLocaleString('de-DE') : tr('unbekannt', 'unknown');
  const rationale = p.rationale != null && p.rationale.trim()
    ? need(p.rationale, 600, tr('Die Begründung', 'The rationale'))
    : tr(`Aus der Websuche übernommen: „${cleanMeta(src.title, 160)}“ (${src.domain ?? url}), abgerufen ${when}.`, `Taken from web search: "${cleanMeta(src.title, 160)}" (${src.domain ?? url}), retrieved ${when}.`);
  const saved = await rpc('repo.upsert', {
    table: 'ai_proposals', actor: 'user',
    row: { kind: p.kind, status: 'pending', case_id: p.caseId ?? null, document_id: null, page: null, quote: cleanMeta(src.citedText, 600) || null, rationale, payload_json: payload },
  });
  bus.emit('data:changed', { table: 'ai_proposals', id: saved.id });
  return toView(saved);
}

/** Für Fehlermeldungen der Oberfläche: ungültige Kennung früh ablehnen */
export function assertProposalId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !id) throw new AiError('invalid_input', tr('Ungültige Vorschlagskennung.', 'Invalid proposal id.'));
}
