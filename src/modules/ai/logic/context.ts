/**
 * Kontext einer Anfrage: Was genau würde gesendet? Aus Frage und Kontextverweisen entstehen die Inhaltsblöcke der
 * Nutzernachricht und eine Aufstellung der Abschnitte mit Größe (Anforderung 23.3 „Kontextumfang“ und 23.8 „Anzeige des
 * Datenumfangs“). Fremde Inhalte stehen nur in Datenblöcken. Bilder werden nie gesendet: Es entstehen keine `image`-Blöcke,
 * und Bilddaten in mitgegebenen Objekten (Kamerabilder) werden entfernt.
 */
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages';
import type { AiContextRef } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { rpc } from '@/core/rpc';
import { estimateTokens } from './budget';
import { AiError } from './errors';
import { cleanMeta, DATA_NOTICE, dataBlock } from './prompt';
import { DEFAULT_CONTEXT_TOKENS, documentBlocks, retrieve, type Passage, type Selection } from './rag';

export type SectionKind = 'system' | 'tools' | 'history' | 'prompt' | 'document' | 'case' | 'entity' | 'article' | 'event' | 'geoitem' | 'report';
export interface ContextSection {
  kind: SectionKind;
  id?: string;
  label: string;
  /** Zusatz für die Anzeige, z. B. „3 Abschnitte, Seiten 2–4“ */
  detail?: string;
  chars: number;
  /** lokale Schätzung */
  tokens: number;
  /** eigener Inhalt des Nutzers (Dokumente, Fallmaterial, Objekte der eigenen Datenbank) im Unterschied zu öffentlichen Meldungen */
  own: boolean;
}

export interface BuiltContext {
  /** Inhalt der Nutzernachricht: Datenblöcke, fester Hinweis, Frage */
  content: ContentBlockParam[];
  /** gesendete Dokumentabschnitte in der Reihenfolge ihrer Dokumentblöcke */
  passages: Passage[];
  sections: ContextSection[];
  selection: Selection | null;
  /** Die Nachricht enthält fremde Inhalte (alles außer der Frage selbst). */
  foreign: boolean;
  notes: string[];
}

export const MAX_PROMPT_CHARS = 20_000;
export const MAX_CONTEXT_REFS = 20;
const MAX_BLOCK_CHARS = 2500;

/** Entfernt Bild- und Binärdaten aus mitgegebenen Objekten. Kamerabilder und andere Bilder gehen nie an die KI. */
export function stripBinary(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (typeof value === 'string') {
    if (/^data:/i.test(value) || /^blob:/i.test(value)) return undefined;
    if (value.length > 400 && /^[A-Za-z0-9+/=\s]+$/.test(value)) return undefined; // Base64-Block
    return value;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => stripBinary(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    if (value instanceof Uint8Array || value instanceof ArrayBuffer || (typeof Blob !== 'undefined' && value instanceof Blob)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (/(image|img|snapshot|frame|thumb|thumbnail|still|preview|clip|stream|hls)(_?(url|data|src))?$/i.test(k)) continue;
      const clean = stripBinary(v, depth + 1);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
}

const lines = (pairs: [string, unknown][]): string =>
  pairs.filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n').slice(0, MAX_BLOCK_CHARS);
const iso = (t: unknown) => (typeof t === 'number' && t > 0 ? new Date(t).toISOString() : null);

async function refBlock(ref: AiContextRef): Promise<{ text: string; section: ContextSection } | null> {
  const label = cleanMeta(ref.label, 160);
  const section = (kind: SectionKind, text: string, own: boolean): ContextSection => ({ kind, id: ref.id, label, chars: text.length, tokens: estimateTokens(text), own });
  switch (ref.kind) {
    case 'entity': {
      const r = await rpc('repo.get', { table: 'entities', id: ref.id });
      if (!r) return null;
      const text = lines([['Name', r.name], ['Typ', r.type], ['Land', r.country], ['Weitere Namen', (r.aliases_json as string[] | undefined)?.slice(0, 10).join('; ')], ['Beschreibung', r.description], ['Kennungen', r.external_ids_json], ['Herkunft', r.origin]]);
      return { text, section: section('entity', text, true) };
    }
    case 'article': {
      const r = await rpc('repo.get', { table: 'news_articles', id: ref.id });
      if (!r) return null;
      const text = lines([['Titel', r.title], ['Redaktion', r.publisher], ['Veröffentlicht', iso(r.published_at)], ['Abgerufen', iso(r.fetched_at)], ['Ort', r.place], ['Land', r.country], ['Anriss', r.summary], ['Adresse', r.url]]);
      return { text, section: section('article', text, false) };
    }
    case 'event': {
      const r = await rpc('repo.get', { table: 'events', id: ref.id });
      const row: Row | null = r ?? (ref.data && typeof ref.data === 'object' ? (stripBinary(ref.data) as Row) : null);
      if (!row) return null;
      const text = lines([['Titel', row.title], ['Zusammenfassung', row.summary], ['Status', row.status], ['Schwere', row.severity], ['Ereigniszeit', iso(row.event_time ?? row.eventTime)], ['Veröffentlicht', iso(row.published_at ?? row.publishedAt)],
        ['Abgerufen', iso(row.fetched_at ?? row.fetchedAt)], ['Land', row.country], ['Region', row.region], ['Koordinaten', row.lat != null ? `${row.lat}, ${row.lon}` : null], ['Quelle', row.source_id ?? row.sourceName], ['Adresse', row.url]]);
      return { text, section: section('event', text, false) };
    }
    case 'geoitem': case 'report': {
      const data = stripBinary(ref.data);
      const text = data == null ? label : JSON.stringify(data).slice(0, MAX_BLOCK_CHARS);
      return { text, section: section(ref.kind, text, ref.kind === 'report') };
    }
    default:
      return null;
  }
}

export interface BuildOptions {
  prompt: string;
  refs?: AiContextRef[];
  /** Budget für Dokumentabschnitte in (geschätzten) Tokens */
  contextTokens?: number;
}

/** Baut Inhalt und Aufstellung. Liest nur lokal (Kern); sendet nichts. Wirft `invalid_input` bei unzulässiger Frage. */
export async function buildContext(o: BuildOptions): Promise<BuiltContext> {
  const prompt = o.prompt.trim();
  if (!prompt) throw new AiError('invalid_input', 'Die Frage ist leer.');
  if (prompt.length > MAX_PROMPT_CHARS) throw new AiError('invalid_input', `Die Frage ist zu lang (höchstens ${MAX_PROMPT_CHARS} Zeichen).`);
  const refs = (o.refs ?? []).filter((r) => r && typeof r.id === 'string' && r.id).slice(0, MAX_CONTEXT_REFS);
  const notes: string[] = [];
  if ((o.refs?.length ?? 0) > MAX_CONTEXT_REFS) notes.push(`Nur die ersten ${MAX_CONTEXT_REFS} Kontextverweise werden berücksichtigt.`);

  const content: ContentBlockParam[] = [];
  const sections: ContextSection[] = [];

  // Dokumente und Fall: Abschnitte über das lokale RAG
  const documentIds = [...new Set(refs.filter((r) => r.kind === 'document').map((r) => r.id))];
  const caseRef = refs.find((r) => r.kind === 'case');
  let selection: Selection | null = null;
  let passages: Passage[] = [];
  if (documentIds.length || caseRef) {
    selection = await retrieve(prompt, { documentIds: documentIds.length ? documentIds : undefined, caseId: documentIds.length ? undefined : caseRef?.id, budgetTokens: o.contextTokens ?? DEFAULT_CONTEXT_TOKENS });
    passages = selection.passages;
    content.push(...documentBlocks(passages));
    const byDoc = new Map<string, Passage[]>();
    for (const p of passages) byDoc.set(p.documentId, [...(byDoc.get(p.documentId) ?? []), p]);
    for (const [id, list] of byDoc) {
      const pages = [...new Set(list.map((p) => p.page))].sort((a, b) => a - b);
      const chars = list.reduce((n, p) => n + p.text.length, 0);
      sections.push({
        kind: 'document', id, label: cleanMeta(list[0].documentTitle, 160), own: true, chars, tokens: list.reduce((n, p) => n + p.tokens, 0),
        detail: `${list.length} Abschnitt(e), Version ${list[0].version}, Seite(n) ${pages.slice(0, 12).join(', ')}${pages.length > 12 ? ' …' : ''}`,
      });
    }
    if (selection.overBudget) notes.push(`${selection.overBudget} weitere(r) Abschnitt(e) passen nicht in das Kontextbudget von ${selection.budgetTokens} Tokens und werden nicht gesendet.`);
    if (selection.duplicates) notes.push(`${selection.duplicates} wortgleiche(r) Abschnitt(e) wurden lokal entfernt.`);
    for (const id of selection.withoutText) notes.push(`Dokument ${cleanMeta(refs.find((r) => r.id === id)?.label ?? id, 80)} hat keinen durchsuchbaren Text und wird nicht gesendet.`);
    if (!passages.length) notes.push('Zu den ausgewählten Dokumenten wurde kein Textabschnitt gefunden; es wird kein Dokumentinhalt gesendet.');
  }
  if (caseRef) {
    const c = await rpc('repo.get', { table: 'cases', id: caseRef.id });
    if (c) {
      const text = lines([['Fallnummer', c.case_no], ['Titel', c.title], ['Recherchefrage', c.question], ['Beschreibung', c.description], ['Status', c.status], ['Zeitraum von', iso(c.period_from)], ['Zeitraum bis', iso(c.period_to)]]);
      content.push(dataBlock('fall', { id: caseRef.id }, text));
      sections.push({ kind: 'case', id: caseRef.id, label: cleanMeta(c.title ?? caseRef.label, 160), chars: text.length, tokens: estimateTokens(text), own: true });
    } else notes.push(`Fall ${cleanMeta(caseRef.label, 80)} wurde nicht gefunden.`);
  }

  for (const ref of refs) {
    if (ref.kind === 'document' || ref.kind === 'case') continue;
    const built = await refBlock(ref);
    if (!built) { notes.push(`${cleanMeta(ref.label, 80)} wurde nicht gefunden und wird nicht gesendet.`); continue; }
    const art = { entity: 'objekt', article: 'nachricht', event: 'ereignis', geoitem: 'kartenobjekt', report: 'bericht' }[ref.kind as 'entity' | 'article' | 'event' | 'geoitem' | 'report'];
    content.push(dataBlock(art, { id: ref.id }, built.text));
    sections.push(built.section);
  }

  const foreign = content.length > 0;
  if (foreign) content.push({ type: 'text', text: DATA_NOTICE });
  content.push({ type: 'text', text: prompt });
  sections.push({ kind: 'prompt', label: 'Frage', chars: prompt.length, tokens: estimateTokens(prompt), own: false });
  return { content, passages, sections, selection, foreign, notes };
}
