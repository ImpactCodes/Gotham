/**
 * Baut aus einer Rechercheakte das Berichtsmodell mit den 15 Abschnitten aus Anforderung 28.
 *
 * Regeln:
 * - Jede belegpflichtige Aussage (Aussagen/claims, bestätigte Beziehungen, Objektbeschreibungen, Notizen) verweist über
 *   Fußnoten auf konkrete Fundstellen. Fehlt ein Beleg, heißt sie „unbelegt“ und steht zusätzlich unter „Unsicherheiten“.
 * - Vorgeschlagene Beziehungen und ungeprüfte KI-Inhalte fehlen standardmäßig in „Dokumentierte Zusammenhänge“ und in den
 *   Erkenntnissen; mit Option erscheinen sie gekennzeichnet. Im Beziehungsgraphen sind Vorschläge gestrichelt.
 * - Abschnitte ohne Inhalt bleiben mit einem ehrlichen Hinweis stehen. Es gibt keinen erzeugten Fließtext: Die Executive
 *   Summary besteht nur aus Texten, die der Nutzer geschrieben oder ausdrücklich übernommen hat.
 * - Alle Texte und Adressen laufen durch die Bereinigung (`sanitize.ts`): keine Schlüssel, keine lokalen Pfade.
 */
import type { Row } from '@/core/contracts';
import { fmtDate } from '@/core/format';
import { registry } from '@/core/registry-store';
import { getSetting } from '@/core/settings';
import type { Bi } from '@/core/types';
import { objectTypeLabel } from '@/modules/graph/logic';
import { loadCaseData, type CaseData } from './load';
import { createSanitizer, type Sanitizer } from './sanitize';
import { Citations, hostOf, independentOf } from './sources';
import {
  REPORT_FORMAT, REPORT_VERSION, SECTION_ORDER, SECTION_TITLES,
  type Block, type ChronologyRow, type DataSourceRow, type Flag, type OrganizationRow, type PlaceRow, type ReportGraph, type ReportModel,
  type ReportOptions, type Section, type SectionId, type SourceEntry, type Statement, type TimeBasis,
} from './types';

/** Objekttypen, die als Organisation gelten (Abschnitt 7); Liste aus `OBJECT_TYPES` der Graph-Logik */
export const ORGANIZATION_TYPES = ['organization', 'company', 'authority'];
/** Titel einer Einschätzung, die als Executive Summary gilt */
const SUMMARY_TITLE = /zusammenfassung|summary|fazit|kurzfassung|ergebnis/i;
/** Status einer Notiz, deren Text von der KI stammt und vom Nutzer übernommen wurde */
const AI_NOTE_STATUS = new Set(['ai', 'ai_accepted', 'ki']);
/** Status, mit denen eine Frage als beantwortet gilt */
const ANSWERED = new Set(['answered', 'closed', 'done', 'beantwortet', 'erledigt']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bi = (de: string, en: string): Bi => ({ de, en });
const STATUS: Record<string, string> = { open: 'offen', active: 'in Bearbeitung', review: 'in Prüfung', closed: 'abgeschlossen', archived: 'archiviert' };
const PRIORITY: Record<string, string> = { low: 'niedrig', normal: 'normal', high: 'hoch', critical: 'kritisch' };
/** Herkunft eines Objekts oder einer Beziehung (Spalte `origin`) */
export const ORIGIN_LABEL: Record<string, string> = { manual: 'manuell erfasst', import: 'importiert', source: 'aus Datenquelle', ai: 'KI-Vorschlag' };
const norm = (s: unknown) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');

export async function buildReport(caseId: string, options: ReportOptions = {}): Promise<ReportModel> {
  return assemble(await loadCaseData(caseId), options);
}

/** Baut das Modell aus bereits geladenen Daten (für Tests und eigene Ladewege). */
export function assemble(data: CaseData, options: ReportOptions = {}): ReportModel {
  return new Builder(data, options).build();
}

class Builder {
  private clean: Sanitizer = createSanitizer();
  private cite: Citations;
  private includeProposed: boolean;
  private includeAi: boolean;
  private now: number;
  /** belegpflichtige Aussagen ohne Beleg, gesammelt für „Unsicherheiten“ */
  private unsourced: Statement[] = [];
  private single: Statement[] = [];
  private missing: Statement[] = [];
  private statements: Statement[] = [];
  private aiOmitted = 0;
  private proposedOmitted = 0;
  private chronology: ChronologyRow[] = [];
  private sourceRows: DataSourceRow[] = [];
  private organizations: OrganizationRow[] = [];
  private places: PlaceRow[] = [];
  private evidenceBy = { claim: new Map<string, Row[]>(), relationship: new Map<string, Row[]>(), entity: new Map<string, Row[]>(), event: new Map<string, Row[]>() };

  constructor(private data: CaseData, private options: ReportOptions) {
    this.cite = new Citations(data, this.clean);
    this.includeProposed = !!options.includeProposed;
    this.includeAi = !!options.includeAi;
    this.now = options.now ?? Date.now();
    for (const e of data.evidence) {
      for (const [col, map] of [['claim_id', this.evidenceBy.claim], ['relationship_id', this.evidenceBy.relationship], ['entity_id', this.evidenceBy.entity], ['event_id', this.evidenceBy.event]] as const) {
        const id = e[col];
        if (!id) continue;
        const list = map.get(id);
        if (list) list.push(e); else map.set(id, [e]);
      }
    }
  }

  /* ── Hilfen ─────────────────────────────────────────────────────────── */
  private entityName(id: string | null | undefined): string {
    if (!id) return '–';
    let e = this.data.entities.get(id);
    for (let i = 0; e?.merged_into && i < 5; i++) e = this.data.entities.get(e.merged_into) ?? e;
    return e ? this.clean.text(e.name) || id : `[${id}]`;
  }

  /** Aussage mit Belegen: setzt Fußnoten, Unabhängigkeit und Kennzeichen; ohne Beleg „unbelegt“ */
  private sourced(base: Omit<Statement, 'basis' | 'refs' | 'flags'> & { flags?: Flag[] }, evidence: Row[] | SourceEntry[], section: SectionId): Statement {
    const entries = (evidence as (Row | SourceEntry)[]).map((e) => ('n' in e && 'key' in e ? (e as SourceEntry) : this.cite.evidence(e as Row)));
    const flags = new Set<Flag>(base.flags ?? []);
    if (entries.some((e) => e.missing)) flags.add('missing_source');
    const usable = entries.filter((e) => !e.missing);
    const independent = independentOf(usable);
    const st: Statement = {
      ...base, section, refs: [...new Set(entries.map((e) => e.n))].sort((a, b) => a - b),
      basis: usable.length ? 'sourced' : 'unsourced', flags: [], independent: usable.length ? independent : 0,
    };
    if (usable.length && independent === 1) flags.add('single_source');
    st.flags = [...flags];
    this.statements.push(st);
    if (st.basis === 'unsourced') this.unsourced.push(st);
    else if (flags.has('single_source')) this.single.push(st);
    if (flags.has('missing_source')) this.missing.push(st);
    return st;
  }

  private plain(st: Omit<Statement, 'refs'> & { refs?: number[] }, section: SectionId): Statement {
    const out: Statement = { refs: [], ...st, section };
    this.statements.push(out);
    return out;
  }

  private section(id: SectionId, blocks: Block[], empty: Bi): Section {
    const has = blocks.some((b) => b.type !== 'note');
    return { id, n: SECTION_ORDER.indexOf(id) + 1, title: SECTION_TITLES[id], blocks, empty: has ? null : empty };
  }

  /* ── Aufbau ─────────────────────────────────────────────────────────── */
  build(): ReportModel {
    const { data, clean } = this;
    const k = data.case;
    const caseNo = clean.text(k.case_no) || '–';
    const title = clean.text(k.title) || caseNo;
    const author = clean.text(this.options.author ?? getSetting('reports.author') ?? '');

    // Reihenfolge der Abschnitte = Reihenfolge der Fußnoten
    const summary = this.summary();
    const question = this.question();
    this.sourceRows = datasourcesRows(this.data, clean);
    const datasources = this.section('datasources', this.sourceRows.length ? [{ type: 'table', table: 'datasources' }] : [],
      bi('Die Akte enthält keine Dokumente, Meldungen, Ereignisse, Registerdaten oder Weblinks.', 'The case contains no documents, articles, events, register data or web links.'));
    const findings = this.findings();
    const organizations = this.organizationsSection();
    const chronology = this.chronologySection();
    const period = this.period();
    const maps = this.mapsSection();
    const graph = this.graph();
    this.graphCache = graph; // vor `relations()`: die Fußnoten der Beziehungen landen auch im Graphen
    const graphs = this.graphsSection(graph);
    const relations = this.relations();
    const contradictions = this.contradictions();
    const questions = this.openQuestions();
    const uncertainties = this.uncertainties();
    const bibliography = this.section('bibliography', this.cite.list.length ? [{ type: 'table', table: 'sources' }] : [],
      bi('Keine Fundstellen zitiert: Die Akte enthält keine Belege, Dokumente, Meldungen oder Ereignisse.', 'No sources cited: the case holds no evidence, documents, articles or events.'));

    const sections: Record<SectionId, Section> = {
      title: this.titlePage(caseNo, title, author, period),
      summary, question, period: this.periodSection(period), datasources, findings, organizations, chronology, maps, graphs, relations,
      contradictions, uncertainties, questions, bibliography,
    };
    const st = this.statements;
    const model: ReportModel = {
      format: REPORT_FORMAT, version: REPORT_VERSION, id: null, caseId: String(k.id), caseNo, title, author, createdAt: this.now,
      caseUpdatedAt: num(k.updated_at), options: { includeProposed: this.includeProposed, includeAi: this.includeAi }, period,
      sections: SECTION_ORDER.map((id) => sections[id]),
      sources: this.cite.list,
      tables: { chronology: this.chronology, organizations: this.organizations, places: this.places, datasources: this.sourceRows },
      graph,
      stats: {
        statements: st.length, sourced: st.filter((s) => s.basis === 'sourced').length, unsourced: st.filter((s) => s.basis === 'unsourced').length,
        assessments: st.filter((s) => s.basis === 'assessment').length,
        aiMarked: st.filter((s) => s.flags.includes('ai') || s.flags.includes('ai_accepted')).length,
        proposedOmitted: this.proposedOmitted, aiOmitted: this.aiOmitted,
        contradictions: sections.contradictions.blocks.filter((b) => b.type === 'statements').reduce((n, b) => n + (b.type === 'statements' ? b.items.length : 0), 0),
        sources: this.cite.list.length, redactions: 0,
      },
    };
    // Erst jetzt: alle Texte sind bereinigt, auch die der Tabellen
    model.stats.redactions = clean.count;
    if (clean.count) {
      const u = model.sections.find((s) => s.id === 'uncertainties')!;
      u.blocks.push({ type: 'note', text: bi(
        `${clean.count} Stelle(n) mit Zugangsdaten oder lokalen Dateipfaden wurden für den Export entfernt.`,
        `${clean.count} occurrence(s) of credentials or local file paths were removed for export.`) });
    }
    return model;
  }

  /* 1 ── Titelblatt ────────────────────────────────────────────────────── */
  private titlePage(caseNo: string, title: string, author: string, period: ReportModel['period']): Section {
    const k = this.data.case;
    const tags = Array.isArray(k.tags_json) ? k.tags_json.map((t: unknown) => this.clean.text(String(t))).filter(Boolean) : [];
    const range = period.from != null || period.to != null
      ? `${period.from != null ? fmtDate(period.from) : '…'} – ${period.to != null ? fmtDate(period.to) : '…'}` : 'nicht festgelegt';
    const rows: { label: Bi; value: string }[] = [
      { label: bi('Titel', 'Title'), value: title },
      { label: bi('Aktenzeichen', 'Case number'), value: caseNo },
      { label: bi('Bearbeiter', 'Analyst'), value: author || 'nicht angegeben (Einstellung „Berichte → Autor“)' },
      { label: bi('Erstellt', 'Created'), value: fmtDate(this.now) },
      { label: bi('Status der Akte', 'Case status'), value: STATUS[String(k.status)] ?? (this.clean.text(k.status) || '–') },
      { label: bi('Priorität', 'Priority'), value: PRIORITY[String(k.priority)] ?? (this.clean.text(k.priority) || '–') },
      { label: bi('Untersuchungszeitraum', 'Period'), value: range },
      { label: bi('Umfang', 'Scope'), value: `${this.data.graph.nodes.length} Objekte, ${this.data.graph.edges.length} Beziehungen, ${this.data.evidence.length} Belege, ${this.data.items.length} abgelegte Einträge` },
    ];
    if (tags.length) rows.push({ label: bi('Schlagwörter', 'Tags'), value: tags.join(', ') });
    return this.section('title', [{ type: 'facts', rows }], bi('', ''));
  }

  /* 2 ── Executive Summary ─────────────────────────────────────────────── */
  private summary(): Section {
    const { notes, case: k } = this.data;
    const chosen = this.options.summaryNoteIds
      ? notes.filter((n) => this.options.summaryNoteIds!.includes(n.id))
      : notes.filter((n) => n.kind === 'assessment' && SUMMARY_TITLE.test(String(n.title ?? '')));
    const blocks: Block[] = [];
    for (const n of chosen) {
      const ai = AI_NOTE_STATUS.has(String(n.status ?? '').toLowerCase());
      const text = this.clean.text(n.body);
      if (!text) continue;
      blocks.push({ type: 'text', text, label: n.title ? { de: this.clean.text(n.title), en: this.clean.text(n.title) } : undefined, flags: ai ? ['ai_accepted'] : [], basis: 'assessment' });
      this.plain({ id: `note:${n.id}`, text, basis: 'assessment', flags: ai ? ['ai_accepted'] : [], ref: { table: 'notes', id: n.id } }, 'summary');
    }
    if (!blocks.length && this.clean.text(k.description)) {
      blocks.push({ type: 'text', text: this.clean.text(k.description), label: bi('Beschreibung der Akte', 'Case description'), basis: 'user' });
    }
    return this.section('summary', blocks, bi(
      'Keine Zusammenfassung verfasst. Eine Einschätzung mit „Zusammenfassung“ im Titel erscheint hier; eine KI-Zusammenfassung ist ein eigener Schritt und erscheint erst nach Übernahme durch den Nutzer.',
      'No summary written. An assessment titled “Summary” appears here; an AI summary is a separate step and appears only after the user accepts it.'));
  }

  /* 3 ── Recherchefrage ────────────────────────────────────────────────── */
  private question(): Section {
    const q = this.clean.text(this.data.case.question);
    return this.section('question', q ? [{ type: 'text', text: q, basis: 'user' }] : [],
      bi('Keine Recherchefrage in der Akte hinterlegt.', 'No research question recorded in the case.'));
  }

  /* 4 ── Untersuchungszeitraum ─────────────────────────────────────────── */
  private period(): ReportModel['period'] {
    const k = this.data.case;
    const from = num(k.period_from), to = num(k.period_to);
    if (from != null || to != null) return { from, to, basis: 'case' };
    const times = this.chronology.map((c) => c.at).filter((t): t is number => t != null);
    if (!times.length) return { from: null, to: null, basis: 'none' };
    return { from: Math.min(...times), to: Math.max(...times), basis: 'derived' };
  }
  private periodSection(p: ReportModel['period']): Section {
    if (p.basis === 'none') return this.section('period', [], bi('Kein Zeitraum festgelegt und keine datierten Einträge in der Akte.', 'No period set and no dated entries in the case.'));
    const range = `${p.from != null ? fmtDate(p.from) : 'offen'} – ${p.to != null ? fmtDate(p.to) : 'offen'}`;
    const dated = this.chronology.filter((c) => c.at != null).length;
    return this.section('period', [
      { type: 'facts', rows: [
        { label: bi('Zeitraum', 'Period'), value: range },
        { label: bi('Grundlage', 'Basis'), value: p.basis === 'case' ? 'in der Akte festgelegt' : `abgeleitet aus ${dated} datierten Einträgen der Chronologie (kein Zeitraum festgelegt)` },
      ] },
    ], bi('', ''));
  }

  /* 6 ── Wesentliche Erkenntnisse ──────────────────────────────────────── */
  private findings(): Section {
    const { claims, notes } = this.data;
    const blocks: Block[] = [];
    const claimItems: Statement[] = [];
    for (const c of claims) {
      const ai = c.origin === 'ai';
      if (c.status !== 'supported') continue; // offen → Unsicherheiten, bestritten → Widersprüche, verworfen → nicht berichtet
      claimItems.push(this.sourced({
        id: `claim:${c.id}`, text: this.claimText(c), flags: ai ? ['ai_accepted'] : [], detail: validity(c), ref: { table: 'claims', id: c.id },
      }, this.evidenceBy.claim.get(c.id) ?? [], 'findings'));
    }
    if (claimItems.length) blocks.push({ type: 'statements', title: bi('Geprüfte Aussagen', 'Verified statements'), items: claimItems });

    const assessments = notes.filter((n) => n.kind === 'assessment' && !this.isSummary(n)).flatMap((n) => {
      const text = noteText(n, this.clean);
      if (!text) return [];
      const ai = AI_NOTE_STATUS.has(String(n.status ?? '').toLowerCase());
      return [this.plain({ id: `note:${n.id}`, text, basis: 'assessment', flags: ai ? ['ai_accepted'] : [], ref: { table: 'notes', id: n.id } }, 'findings')];
    });
    if (assessments.length) blocks.push({ type: 'statements', title: bi('Einschätzungen des Bearbeiters', 'Analyst assessments'), items: assessments });

    // Notizen können Tatsachen enthalten, haben aber keinen Beleg: nie stillschweigend als Tatsache drucken
    const plainNotes = notes.filter((n) => (n.kind ?? 'note') === 'note').flatMap((n) => {
      const text = noteText(n, this.clean);
      return text ? [this.sourced({ id: `note:${n.id}`, text, ref: { table: 'notes', id: n.id } }, [], 'findings')] : [];
    });
    if (plainNotes.length) blocks.push({ type: 'statements', title: bi('Notizen (ohne Quellenbeleg)', 'Notes (without evidence)'), items: plainNotes });

    const aiOpen = claims.filter((c) => c.origin === 'ai' && c.status === 'open').length;
    if (aiOpen) blocks.push({ type: 'note', text: bi(`${aiOpen} ungeprüfte KI-Aussage(n) sind nicht als Erkenntnis aufgeführt (siehe Unsicherheiten).`, `${aiOpen} unreviewed AI statement(s) are not listed as findings (see uncertainties).`) });
    return this.section('findings', blocks, bi(
      'Keine geprüften Aussagen, Einschätzungen oder Notizen in der Akte. Offene Aussagen stehen unter „Unsicherheiten“.',
      'No verified statements, assessments or notes in the case. Open statements are listed under “Uncertainties”.'));
  }
  private isSummary(n: Row) {
    return this.options.summaryNoteIds ? this.options.summaryNoteIds.includes(n.id) : SUMMARY_TITLE.test(String(n.title ?? ''));
  }
  private claimText(c: Row): string {
    const subject = this.entityName(c.subject_id);
    const predicate = this.clean.text(c.predicate);
    const value = c.object_id ? this.entityName(c.object_id) : this.clean.text(c.value);
    return `${subject} – ${predicate}${value ? `: ${value}` : ''}`;
  }

  /* 7 ── Relevante Organisationen ──────────────────────────────────────── */
  private organizationsSection(): Section {
    const orgs = [...this.data.entities.values()]
      .filter((e) => !e.merged_into && ORGANIZATION_TYPES.includes(String(e.type)))
      .filter((e) => this.includeAi || e.origin !== 'ai' || this.inCase(e.id))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'de'));
    const statements: Statement[] = [];
    for (const e of orgs) {
      const description = this.clean.maybe(e.description);
      const flags: Flag[] = e.origin === 'ai' ? ['ai'] : [];
      const ev = this.evidenceBy.entity.get(e.id) ?? [];
      let refs: number[] = [];
      if (description) {
        const st = this.sourced({ id: `entity:${e.id}`, text: `${this.clean.text(e.name)}: ${description}`, flags, ref: { table: 'entities', id: e.id } }, ev, 'organizations');
        statements.push(st);
        refs = st.refs;
        flags.push(...st.flags.filter((f) => !flags.includes(f)));
      } else {
        refs = ev.map((x) => this.cite.evidence(x).n);
      }
      const ext = (e.external_ids_json && typeof e.external_ids_json === 'object') ? e.external_ids_json as Record<string, unknown> : {};
      this.organizations.push({
        id: e.id, name: this.clean.text(e.name), type: String(e.type), typeLabel: objectTypeLabel(String(e.type)).de, country: e.country ?? null,
        description, aliases: Array.isArray(e.aliases_json) ? e.aliases_json.map((a: unknown) => this.clean.text(String(a))) : [],
        externalIds: Object.fromEntries(Object.entries(ext).map(([key, v]) => [this.clean.text(key), this.clean.text(String(v))])),
        origin: ORIGIN_LABEL[String(e.origin ?? 'manual')] ?? this.clean.text(e.origin), refs: [...new Set(refs)].sort((a, b) => a - b), flags: [...new Set(flags)],
      });
    }
    const blocks: Block[] = [];
    if (this.organizations.length) blocks.push({ type: 'table', table: 'organizations' });
    if (statements.length) blocks.push({ type: 'statements', title: bi('Beschreibungen', 'Descriptions'), items: statements });
    const others = [...this.data.entities.values()].filter((e) => !e.merged_into && !ORGANIZATION_TYPES.includes(String(e.type))).length;
    if (others) blocks.push({ type: 'note', text: bi(`${others} weitere Objekte (Personen, Orte, Projekte u. a.) stehen im Beziehungsgraphen.`, `${others} further objects (people, places, projects etc.) appear in the relationship graph.`) });
    return this.section('organizations', blocks, bi('Die Akte enthält keine Organisationen, Unternehmen oder Behörden.', 'The case contains no organisations, companies or authorities.'));
  }
  private inCase(entityId: string) {
    return this.data.items.some((i) => i.kind === 'entity' && i.ref_id === entityId);
  }

  /* 8 ── Chronologie ───────────────────────────────────────────────────── */
  private chronologySection(): Section {
    const { items, documents, articles, events, claims } = this.data;
    const rows: ChronologyRow[] = [];
    const push = (r: ChronologyRow) => rows.push(r);
    for (const item of items) {
      if (item.kind === 'event') {
        const ev = (item.ref_id && events.get(item.ref_id)) || eventFromPayload(item);
        if (!ev) continue;
        const entry = this.cite.event(ev);
        const { at, basis } = eventTime(ev);
        push({ id: `event:${ev.id}`, at, basis, kind: 'event', title: this.clean.text(ev.title) || this.clean.text(item.label), place: this.clean.maybe(ev.region ?? ev.country ?? null), refs: [entry.n], flags: at == null ? ['undated'] : [] });
        if (num(ev.lat) != null && num(ev.lon) != null) this.addPlace({ id: `event:${ev.id}`, name: this.clean.text(ev.title), kind: 'event', lat: ev.lat, lon: ev.lon, at, note: null, refs: [entry.n], flags: [] });
      } else if (item.kind === 'article' && item.ref_id) {
        const a = articles.get(item.ref_id);
        if (!a) continue;
        const entry = this.cite.article(a);
        const known = a.published_at !== a.fetched_at;
        push({ id: `article:${a.id}`, at: known ? num(a.published_at) : num(a.fetched_at), basis: known ? 'published' : 'seen', kind: 'article', title: this.clean.text(a.title), place: this.clean.maybe(a.place ?? null), refs: [entry.n], flags: known ? [] : ['undated'] });
        if (num(a.lat) != null && num(a.lon) != null) this.addPlace({ id: `article:${a.id}`, name: this.clean.text(a.place ?? a.title), kind: 'article', lat: a.lat, lon: a.lon, at: known ? a.published_at : null, note: this.clean.text(a.title), refs: [entry.n], flags: [] });
      } else if (item.kind === 'document' && item.ref_id) {
        const d = documents.get(item.ref_id);
        if (!d) continue;
        const date = documentDate(d);
        if (date == null) continue;
        push({ id: `document:${d.id}`, at: date, basis: 'document', kind: 'document', title: this.clean.text(d.title ?? d.file_name), place: null, refs: [this.cite.document(d).n], flags: [] });
      }
    }
    for (const c of claims) {
      if (c.status === 'rejected' || (c.origin === 'ai' && c.status === 'open' && !this.includeAi)) continue;
      const from = num(c.valid_from), to = num(c.valid_to);
      if (from == null && to == null) continue;
      const refs = (this.evidenceBy.claim.get(c.id) ?? []).map((e) => this.cite.evidence(e).n);
      const flags: Flag[] = [];
      if (!refs.length) flags.push('confirmed_unsourced');
      if (c.status === 'disputed') flags.push('disputed');
      if (c.status === 'open') flags.push('open');
      push({ id: `claim:${c.id}`, at: from ?? to, basis: from != null ? 'valid_from' : 'valid_to', kind: 'claim', title: this.claimText(c), place: null, refs, flags });
    }
    for (const e of this.data.graph.edges) {
      if (e.status !== 'confirmed' && !this.includeProposed) continue;
      const from = num(e.valid_from), to = num(e.valid_to);
      if (from == null && to == null) continue;
      const refs = (this.evidenceBy.relationship.get(e.id) ?? []).map((x) => this.cite.evidence(x).n);
      const flags: Flag[] = e.status === 'confirmed' ? (refs.length ? [] : ['confirmed_unsourced']) : ['proposed'];
      push({ id: `rel:${e.id}`, at: from ?? to, basis: from != null ? 'valid_from' : 'valid_to', kind: 'relationship', title: this.relationText(e), place: null, refs, flags });
    }
    rows.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.id.localeCompare(b.id));
    this.chronology = rows;
    const undated = rows.filter((r) => r.at == null).length;
    const blocks: Block[] = rows.length ? [{ type: 'table', table: 'chronology' }] : [];
    if (undated) blocks.push({ type: 'note', text: bi(`${undated} Einträge ohne Datum stehen am Ende der Tabelle.`, `${undated} undated entries are listed at the end of the table.`) });
    return this.section('chronology', blocks, bi('Keine datierbaren Einträge: Die Akte enthält keine Ereignisse, Meldungen, datierten Dokumente oder Aussagen mit Gültigkeit.', 'No datable entries: the case contains no events, articles, dated documents or statements with validity.'));
  }
  private addPlace(p: PlaceRow) {
    if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180) || this.places.some((x) => x.id === p.id)) return;
    this.places.push(p);
  }

  /* 9 ── Kartenansichten ───────────────────────────────────────────────── */
  private mapsSection(): Section {
    const { locations, mapLayouts } = this.data;
    for (const l of locations) {
      const lat = num(l.lat), lon = num(l.lon);
      if (lat == null || lon == null) continue;
      this.addPlace({ id: `location:${l.id}`, name: this.clean.text(l.name), kind: 'location', lat, lon, at: null, note: this.clean.maybe(l.note ?? l.address ?? null), refs: [], flags: [] });
    }
    for (const e of this.data.entities.values()) {
      const lat = num(e.lat), lon = num(e.lon);
      if (e.merged_into || lat == null || lon == null) continue;
      const refs = (this.evidenceBy.entity.get(e.id) ?? []).map((x) => this.cite.evidence(x).n);
      this.addPlace({ id: `entity:${e.id}`, name: this.clean.text(e.name), kind: 'entity', lat, lon, at: null, note: objectTypeLabel(String(e.type)).de, refs, flags: e.origin === 'ai' ? ['ai'] : [] });
    }
    const blocks: Block[] = [];
    if (this.places.length) {
      blocks.push({ type: 'figure', figure: 'map', title: bi('Orte der Akte', 'Places of the case'), caption: bi(
        `Schematische Übersicht mit ${this.places.length} Orten; Ländergrenzen: Natural Earth (gemeinfrei). Kein Kartenausschnitt der App.`,
        `Schematic overview of ${this.places.length} places; borders: Natural Earth (public domain). Not a screenshot of the app map.`) });
      blocks.push({ type: 'table', table: 'places' });
    }
    if (mapLayouts.length) {
      blocks.push({ type: 'facts', rows: mapLayouts.map((m) => ({ label: bi('Gespeicherte Kartenansicht', 'Saved map view'), value: `${this.clean.text(m.name)}${describeView(m.data_json)}` })) });
    }
    return this.section('maps', blocks, bi('Die Akte enthält keine Orte mit Koordinaten und keine gespeicherten Kartenansichten.', 'The case contains no places with coordinates and no saved map views.'));
  }

  /* 10 ── Beziehungsgraphen ────────────────────────────────────────────── */
  private graph(): ReportGraph {
    const { clean } = this;
    const nodes = this.data.graph.nodes.map((n) => ({
      id: String(n.id), name: clean.text(n.name) || String(n.id), type: String(n.type || 'custom'), country: n.country ?? null,
      lat: num(n.lat), lon: num(n.lon), origin: String(n.origin ?? 'manual'), description: clean.maybe(n.description ?? null),
    }));
    const edges = this.data.graph.edges.filter((e) => e.status === 'confirmed' || e.status === 'proposed').map((e) => ({
      id: String(e.id), from_id: String(e.from_id), to_id: String(e.to_id), type: clean.text(e.type), label: clean.maybe(e.label ?? null),
      status: e.status as 'confirmed' | 'proposed', origin: String(e.origin ?? 'manual'), confidence: num(e.confidence),
      valid_from: num(e.valid_from), valid_to: num(e.valid_to), rationale: clean.maybe(e.rationale ?? null),
      evidenceCount: num(e.evidenceCount), evidenceIndependent: num(e.evidenceIndependent), refs: [] as number[],
    }));
    return { nodes, edges, truncated: !!this.data.graph.truncated };
  }
  private graphsSection(g: ReportGraph): Section {
    const blocks: Block[] = [];
    const proposed = g.edges.filter((e) => e.status === 'proposed').length;
    if (g.nodes.length) {
      blocks.push({ type: 'figure', figure: 'graph', title: bi('Beziehungsgraph der Akte', 'Relationship graph of the case'), caption: bi(
        `${g.nodes.length} Objekte, ${g.edges.length - proposed} bestätigte Beziehungen${proposed ? `, ${proposed} unbestätigte Vorschläge (gestrichelt)` : ''}.`,
        `${g.nodes.length} objects, ${g.edges.length - proposed} confirmed relationships${proposed ? `, ${proposed} unconfirmed proposals (dashed)` : ''}.`) });
    }
    if (this.data.graphLayouts.length) {
      blocks.push({ type: 'facts', rows: this.data.graphLayouts.map((l) => ({ label: bi('Gespeicherte Graphansicht', 'Saved graph view'), value: this.clean.text(l.name) })) });
    }
    if (g.truncated) blocks.push({ type: 'note', text: bi('Der Graph ist gekürzt; nicht alle Beziehungen sind abgebildet.', 'The graph is truncated; not all relationships are shown.') });
    return this.section('graphs', blocks, bi('Die Akte enthält keine Objekte, also auch keinen Beziehungsgraphen.', 'The case contains no objects and therefore no relationship graph.'));
  }

  /* 11 ── Dokumentierte Zusammenhänge ──────────────────────────────────── */
  private relationText(e: Row): string {
    const label = this.clean.text(e.label) || this.clean.text(e.type);
    return `${this.entityName(e.from_id)} – ${label} – ${this.entityName(e.to_id)}`;
  }
  private relations(): Section {
    const edges = this.data.graph.edges;
    const confirmed = edges.filter((e) => e.status === 'confirmed').map((e) => {
      const st = this.sourced({ id: `rel:${e.id}`, text: this.relationText(e), detail: relationDetail(e, this.clean), flags: e.origin === 'ai' ? ['ai_accepted'] : [], ref: { table: 'relationships', id: e.id } },
        this.evidenceBy.relationship.get(e.id) ?? [], 'relations');
      if (st.basis === 'unsourced') st.flags.push('confirmed_unsourced');
      const g = this.graphEdge(e.id);
      if (g) g.refs = st.refs;
      return st;
    });
    const blocks: Block[] = [];
    if (confirmed.length) blocks.push({ type: 'statements', items: confirmed });
    const proposed = edges.filter((e) => e.status === 'proposed');
    if (proposed.length && this.includeProposed) {
      const items = proposed.map((e) => {
        const ev = this.evidenceBy.relationship.get(e.id) ?? [];
        const st = this.sourced({ id: `rel:${e.id}`, text: this.relationText(e), detail: relationDetail(e, this.clean), flags: e.origin === 'ai' ? ['proposed', 'ai'] : ['proposed'], ref: { table: 'relationships', id: e.id } }, ev, 'relations');
        const g = this.graphEdge(e.id);
        if (g) g.refs = st.refs;
        return st;
      });
      blocks.push({ type: 'statements', title: bi('Vorgeschlagen, nicht bestätigt', 'Proposed, not confirmed'), items });
    } else if (proposed.length) {
      this.proposedOmitted = proposed.length;
      blocks.push({ type: 'note', text: bi(
        `${proposed.length} vorgeschlagene, nicht bestätigte Beziehung(en) sind nicht aufgeführt; im Beziehungsgraphen erscheinen sie gestrichelt.`,
        `${proposed.length} proposed, unconfirmed relationship(s) are not listed; they appear dashed in the relationship graph.`) });
    }
    return this.section('relations', blocks, bi('Keine bestätigten Beziehungen in der Akte.', 'No confirmed relationships in the case.'));
  }
  private graphEdge(id: string) { return this.graphCache?.edges.find((e) => e.id === id); }
  private graphCache: ReportGraph | null = null;

  /* 12 ── Widersprüche ─────────────────────────────────────────────────── */
  private contradictions(): Section {
    const { claims, proposals } = this.data;
    const blocks: Block[] = [];
    const disputed = claims.filter((c) => c.status === 'disputed').map((c) => this.sourced({
      id: `claim:${c.id}`, text: this.claimText(c), flags: c.origin === 'ai' ? ['disputed', 'ai_accepted'] : ['disputed'], detail: validity(c), ref: { table: 'claims', id: c.id },
    }, this.evidenceBy.claim.get(c.id) ?? [], 'contradictions'));
    if (disputed.length) blocks.push({ type: 'statements', title: bi('Bestrittene Aussagen', 'Disputed statements'), items: disputed });

    // Gleiches Objekt, gleiche Eigenschaft, verschiedene Werte: jede Angabe mit ihrer eigenen Herkunft
    const groups = new Map<string, Row[]>();
    for (const c of claims) {
      if (c.status === 'rejected' || !c.subject_id || (c.origin === 'ai' && c.status === 'open' && !this.includeAi)) continue;
      const key = `${c.subject_id}\n${norm(c.predicate)}`;
      const list = groups.get(key);
      if (list) list.push(c); else groups.set(key, [c]);
    }
    const conflicting: Statement[] = [];
    for (const list of groups.values()) {
      const values = new Set(list.map((c) => norm(c.object_id ?? c.value)));
      if (values.size < 2) continue;
      for (const c of list) {
        if (c.status === 'disputed') continue; // steht schon oben
        conflicting.push(this.sourced({
          id: `conflict:${c.id}`, text: this.claimText(c), detail: `Widerspricht ${list.length - 1} weiteren Angabe(n) zu „${this.clean.text(c.predicate)}“`,
          flags: c.status === 'open' ? ['open'] : [], ref: { table: 'claims', id: c.id },
        }, this.evidenceBy.claim.get(c.id) ?? [], 'contradictions'));
      }
    }
    if (conflicting.length) blocks.push({ type: 'statements', title: bi('Abweichende Angaben zum selben Merkmal', 'Diverging values for the same attribute'), items: conflicting });

    const ai = proposals.filter((p) => p.kind === 'contradiction' && p.status !== 'rejected');
    const shown = ai.filter((p) => p.status === 'accepted' || this.includeAi);
    if (shown.length) {
      blocks.push({ type: 'statements', title: bi('Von GOTHAM AI erkannte Widersprüche', 'Contradictions found by GOTHAM AI'), items: shown.map((p) => {
        const entries = p.document_id && this.data.documents.get(p.document_id)
          ? [this.cite.evidence({ id: `proposal:${p.id}`, document_id: p.document_id, page: p.page, quote: p.quote, created_at: p.created_at })] : [];
        return this.sourced({
          id: `proposal:${p.id}`, text: this.clean.text(p.rationale ?? payloadText(p.payload_json)) || 'Widerspruch ohne Beschreibung',
          flags: [p.status === 'accepted' ? 'ai_accepted' : 'ai'], ref: { table: 'ai_proposals', id: p.id },
        }, entries, 'contradictions');
      }) });
    }
    const hidden = ai.length - shown.length;
    if (hidden) {
      this.aiOmitted += hidden;
      blocks.push({ type: 'note', text: bi(`${hidden} von GOTHAM AI vermutete(r) Widerspruch/Widersprüche ist/sind noch nicht geprüft und nicht aufgeführt.`, `${hidden} contradiction(s) suggested by GOTHAM AI are not yet reviewed and not listed.`) });
    }
    return this.section('contradictions', blocks, bi('Keine bestrittenen oder einander widersprechenden Aussagen in der Akte.', 'No disputed or contradicting statements in the case.'));
  }

  /* 14 ── Offene Fragen ────────────────────────────────────────────────── */
  private openQuestions(): Section {
    const items = this.data.notes.filter((n) => n.kind === 'question' && !ANSWERED.has(String(n.status ?? '').toLowerCase())).flatMap((n) => {
      const text = noteText(n, this.clean);
      return text ? [this.plain({ id: `note:${n.id}`, text, basis: 'question', flags: [], ref: { table: 'notes', id: n.id } }, 'questions')] : [];
    });
    return this.section('questions', items.length ? [{ type: 'statements', items }] : [], bi('Keine offenen Fragen in der Akte erfasst.', 'No open questions recorded in the case.'));
  }

  /* 13 ── Unsicherheiten ───────────────────────────────────────────────── */
  private uncertainties(): Section {
    const { claims, notes, proposals } = this.data;
    const blocks: Block[] = [];
    const ref = (s: Statement): Statement => ({ ...s, id: `u:${s.id}`, detail: [s.detail, `siehe Abschnitt ${SECTION_ORDER.indexOf(s.section!) + 1} „${SECTION_TITLES[s.section!].de}“`].filter(Boolean).join(' · ') });
    // Dieselbe Aussage kann in zwei Abschnitten stehen (Erkenntnis und Widerspruch): je Liste nur einmal nennen
    const once = (list: Statement[]) => {
      const seen = new Set<string>();
      return list.filter((s) => {
        const key = s.ref ? `${s.ref.table}:${s.ref.id}` : s.id;
        return s.section !== 'uncertainties' && !seen.has(key) && !!seen.add(key);
      });
    };
    // Offene Aussagen stehen nur hier; sie tragen ihre Kennzeichen (unbelegt, eine Quelle) selbst
    const open = claims.filter((c) => c.status === 'open' && (c.origin !== 'ai' || this.includeAi)).map((c) => this.sourced({
      id: `claim:${c.id}`, text: this.claimText(c), flags: c.origin === 'ai' ? ['open', 'ai'] : ['open'], detail: validity(c), ref: { table: 'claims', id: c.id },
    }, this.evidenceBy.claim.get(c.id) ?? [], 'uncertainties'));
    const unsourced = once(this.unsourced);
    if (unsourced.length) blocks.push({ type: 'statements', title: bi('Aussagen ohne Beleg', 'Statements without evidence'), items: unsourced.map(ref) });
    if (open.length) blocks.push({ type: 'statements', title: bi('Noch nicht geprüfte Aussagen', 'Statements not yet verified'), items: open });
    const aiOpen = claims.filter((c) => c.status === 'open' && c.origin === 'ai').length + proposals.filter((p) => p.status === 'pending' && p.kind !== 'contradiction').length;
    if (aiOpen && !this.includeAi) {
      this.aiOmitted += aiOpen;
      blocks.push({ type: 'note', text: bi(`${aiOpen} ungeprüfte KI-Vorschläge (Aussagen, Objekte, Beziehungen) sind nicht in den Bericht übernommen.`, `${aiOpen} unreviewed AI suggestions (statements, objects, relationships) are not included.`) });
    }
    const single = once(this.single), missing = once(this.missing);
    if (single.length) blocks.push({ type: 'statements', title: bi('Nur eine unabhängige Quelle', 'Single independent source'), items: single.map(ref) });
    if (missing.length) blocks.push({ type: 'statements', title: bi('Belege mit gelöschter Fundstelle', 'Evidence pointing to deleted entries'), items: missing.map(ref) });
    const hypotheses = notes.filter((n) => n.kind === 'hypothesis').flatMap((n) => {
      const text = noteText(n, this.clean);
      return text ? [this.plain({ id: `note:${n.id}`, text, basis: 'hypothesis', flags: [], ref: { table: 'notes', id: n.id } }, 'uncertainties')] : [];
    });
    if (hypotheses.length) blocks.push({ type: 'statements', title: bi('Hypothesen', 'Hypotheses'), items: hypotheses });
    const undated = this.chronology.filter((c) => c.at == null).length;
    if (undated) blocks.push({ type: 'note', text: bi(`${undated} Einträge der Chronologie haben kein Datum.`, `${undated} chronology entries have no date.`) });
    return this.section('uncertainties', blocks, bi(
      'Keine der geprüften Unsicherheiten trifft zu: Jede Aussage hat einen Beleg mit mehr als einer unabhängigen Herkunft, es gibt keine offenen Aussagen, Hypothesen oder gelöschten Fundstellen.',
      'None of the checked uncertainties applies: every statement has evidence from more than one independent origin; there are no open statements, hypotheses or deleted sources.'));
  }

}

/* ── kleine Hilfen ─────────────────────────────────────────────────────── */
function noteText(n: Row, clean: Sanitizer): string {
  const title = clean.text(n.title);
  const body = clean.text(n.body);
  return title && body ? `${title}: ${body}` : title || body;
}

function validity(c: Row): string | undefined {
  const from = num(c.valid_from), to = num(c.valid_to);
  if (from == null && to == null) return undefined;
  return `gültig ${from != null ? `ab ${fmtDate(from)}` : ''}${from != null && to != null ? ' ' : ''}${to != null ? `bis ${fmtDate(to)}` : ''}`.trim();
}

function relationDetail(e: Row, clean: Sanitizer): string | undefined {
  const parts = [validity(e), clean.text(e.rationale) ? `Begründung: ${clean.text(e.rationale)}` : '', num(e.confidence) != null ? `Konfidenz ${Math.round(e.confidence * 100)} %` : '']
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

function payloadText(p: unknown): string {
  if (p && typeof p === 'object') {
    const o = p as Record<string, unknown>;
    for (const k of ['text', 'summary', 'description', 'statement']) if (typeof o[k] === 'string') return o[k] as string;
  }
  return '';
}

/** Kartenobjekt, das ohne gespeicherten Verlauf in der Akte liegt (`addToCase` legt das GeoItem ab) */
function eventFromPayload(item: Row): Row | null {
  const p = item.payload_json;
  if (!p || typeof p !== 'object' || typeof (p as Row).title !== 'string') return null;
  const g = p as Row;
  return {
    id: g.id ?? item.ref_id ?? item.id, title: g.title, source_id: g.sourceId ?? null, sourceName: g.sourceName ?? null, url: g.url ?? null,
    event_time: g.eventTime ?? null, published_at: g.publishedAt ?? null, fetched_at: g.fetchedAt ?? null, first_seen_at: null,
    lat: g.lat ?? null, lon: g.lon ?? null, country: g.country ?? null, region: g.region ?? null, group_key: g.groupKey ?? null,
  };
}

function eventTime(ev: Row): { at: number | null; basis: TimeBasis } {
  if (num(ev.event_time) != null) return { at: ev.event_time, basis: 'event' };
  if (num(ev.published_at) != null) return { at: ev.published_at, basis: 'published' };
  if (num(ev.first_seen_at) != null) return { at: ev.first_seen_at, basis: 'seen' };
  return { at: null, basis: 'none' };
}

/** Datum aus den Metadaten eines Dokuments (Erstellung laut Datei), sonst null; der Import ist kein Ereignis */
function documentDate(d: Row): number | null {
  const meta = d.meta_json && typeof d.meta_json === 'object' ? d.meta_json as Record<string, unknown> : {};
  for (const k of ['date', 'created', 'creationDate', 'CreationDate', 'issued']) {
    const v = meta[k];
    const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isFinite(t) && t > 0) return t;
  }
  return null;
}

function describeView(v: unknown): string {
  if (!v || typeof v !== 'object') return '';
  const o = v as Record<string, any>;
  const view = o.view ?? o;
  const parts: string[] = [];
  if (Number.isFinite(view.lat) && Number.isFinite(view.lon)) parts.push(`Mitte ${Number(view.lat).toFixed(3)}, ${Number(view.lon).toFixed(3)}`);
  if (Number.isFinite(view.zoom)) parts.push(`Zoom ${Number(view.zoom).toFixed(1)}`);
  if (Array.isArray(o.layers)) parts.push(`${o.layers.length} Ebenen`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** Tabelle „Verwendete Datenquellen“: je Art die tatsächlich in der Akte vorkommenden Quellen mit Anzahl */
function datasourcesRows(d: CaseData, clean: Sanitizer): DataSourceRow[] {
  const rows: DataSourceRow[] = [];
  for (const doc of d.documents.values()) {
    rows.push({ kind: 'document', name: clean.text(doc.title ?? doc.file_name), detail: `Datei ${clean.text(doc.file_name)}, ${doc.page_count ?? '?'} Seiten, Version ${doc.current_version ?? 1}`, count: d.evidence.filter((e) => e.document_id === doc.id).length, license: null });
  }
  const publishers = new Map<string, number>();
  for (const a of d.articles.values()) publishers.set(clean.text(a.publisher), (publishers.get(clean.text(a.publisher)) ?? 0) + 1);
  for (const [name, count] of publishers) rows.push({ kind: 'news', name, detail: 'Nachrichtenfeed (gespeicherte Meldungen)', count, license: null });
  const datasets = new Map<string, number>();
  const payloadEvents = d.items.filter((i) => i.kind === 'event' && !(i.ref_id && d.events.has(i.ref_id))).map(eventFromPayload).filter((e): e is Row => !!e);
  for (const ev of [...d.events.values(), ...payloadEvents]) {
    const id = String(ev.source_id ?? 'unbekannt');
    datasets.set(id, (datasets.get(id) ?? 0) + 1);
  }
  for (const r of d.records.values()) {
    const id = String(r.source_id ?? 'unbekannt');
    datasets.set(`register:${id}`, (datasets.get(`register:${id}`) ?? 0) + 1);
  }
  for (const [key, count] of datasets) {
    const register = key.startsWith('register:');
    const id = register ? key.slice(9) : key;
    const def = registryName(id);
    rows.push({ kind: register ? 'register' : 'dataset', name: clean.text(def.name), detail: register ? 'Registerdaten' : 'Ereignisse/Kartenobjekte', count, license: clean.maybe(def.license) });
  }
  const hosts = new Map<string, number>();
  for (const url of [...d.evidence.filter((e) => e.url && !e.article_id && !e.document_id && !e.source_record_id).map((e) => e.url), ...d.items.filter((i) => i.kind === 'url').map((i) => i.ref_id ?? i.payload_json?.url)]) {
    const clean_ = clean.url(url);
    if (!clean_) continue;
    hosts.set(hostOf(clean_), (hosts.get(hostOf(clean_)) ?? 0) + 1);
  }
  for (const [host, count] of hosts) rows.push({ kind: 'web', name: host, detail: 'Weblink', count, license: null });
  return rows;
}

function registryName(id: string): { name: string; license: string | null } {
  const def = registry.sources.get(id);
  return def ? { name: def.name, license: [def.license, def.attribution].filter(Boolean).join(' · ') || null } : { name: id, license: null };
}
