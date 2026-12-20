/**
 * Globale Suche über den Kern (`search.query`, `search.suggest`).
 *
 * Drei Zustände bleiben getrennt: `invalid` (Abfrage fehlerhaft, nicht ausgeführt), `error` (Suche schlug fehl) und
 * `empty` (ausgeführt, kein exakter Treffer). Vorschläge der unscharfen Suche und Treffer aus KI-Texten werden nie mit
 * exakten Treffern aus Originaltext vermischt gezählt.
 *
 * Einhängepunkt für die optionale semantische Suche (L-AI, Einstellung `search.aiExpansion`): Sie ist hier nicht gebaut.
 * Geplant ist eine Begriffserweiterung über Claude. Sie gehört vor `runSearch`: L-AI erzeugt aus dem Text zusätzliche
 * Begriffe, ruft `runSearch` ein zweites Mal mit `(begriff1 OR begriff2 …)` und `record: false` auf und zeigt dessen Treffer
 * als eigene, gekennzeichnete Liste. Die Treffer der Erweiterung dürfen nicht in `exact` oder `total` dieser Antwort landen.
 */
import type { SearchHit, SearchQuery } from '@/core/contracts';
import { db } from '@/core/db';
import { registry } from '@/core/registry-store';
import { CoreError, rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import type { Bi } from '@/core/types';
import { OBJECT_TYPES } from '@/modules/graph/logic/model';
import { analyzeQuery, highlight, LOCAL_CALENDAR, SEARCH_FIELDS, snippetParts, tokenize, type Calendar, type QueryAnalysis } from './syntax';
import type {
  QueryProblem, SearchFailure, SearchHitView, SearchKind, SearchOutcome, SearchPage, SearchRequest, Suggestion, SuggestResult,
} from './types';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 500;
/** Der Kern blättert höchstens bis zu dieser Stelle. */
export const MAX_OFFSET = 100_000;

export const KIND_LABEL: Record<SearchKind, Bi> = {
  entity: { de: 'Objekt', en: 'Object' }, document: { de: 'Dokument', en: 'Document' }, article: { de: 'Nachricht', en: 'News article' },
  event: { de: 'Ereignis', en: 'Event' }, case: { de: 'Fall', en: 'Case' }, note: { de: 'Notiz', en: 'Note' },
  location: { de: 'Ort', en: 'Location' }, report: { de: 'Bericht', en: 'Report' },
};
export const SEARCH_KINDS = Object.keys(KIND_LABEL) as SearchKind[];

/** Was das Datum eines Treffers bedeutet. Abruf- und Änderungszeiten sind keine Ereigniszeiten. */
export const DATE_LABEL: Record<NonNullable<SearchHit['atKind']>, Bi> = {
  event: { de: 'Ereignis am', en: 'Event on' },
  published: { de: 'Veröffentlicht am', en: 'Published on' },
  seen: { de: 'Zuerst abgerufen am', en: 'First fetched on' },
  updated: { de: 'Geändert am', en: 'Changed on' },
  created: { de: 'Importiert am', en: 'Imported on' },
};

export function searchFailure(e: unknown): SearchFailure {
  if (e instanceof CoreError) {
    const kind = e.code === 'db' ? 'database' : e.code === 'network' || e.code === 'unknown' ? 'unreachable' : 'internal';
    return { kind, code: e.code, message: e.message };
  }
  return { kind: 'internal', code: 'unknown', message: e instanceof Error ? e.message : String(e) };
}

function typeLabel(hit: SearchHit): Bi | null {
  if (!hit.type) return null;
  // nur bei Objekten ist `type` ein Objekttyp; bei Dokumenten ist es der MIME-Typ, bei Nachrichten die Kategorie
  return hit.kind === 'entity' ? OBJECT_TYPES[hit.type] ?? { de: hit.type, en: hit.type } : { de: hit.type, en: hit.type };
}

export function viewOf(hit: SearchHit, terms: QueryAnalysis['terms']): SearchHitView {
  return {
    ...hit,
    key: `${hit.kind}:${hit.refId}`,
    origin: hit.fuzzy ? 'suggestion' : 'exact',
    isAi: hit.matchedIn === 'ai',
    snippetParts: snippetParts(hit.snippet ?? ''),
    // Vorschläge passen nur ungefähr: ihr Titel enthält das Suchwort nicht
    titleParts: hit.fuzzy ? [{ text: hit.title, match: false }] : highlight(hit.title, terms),
    kindLabel: KIND_LABEL[hit.kind] ?? { de: hit.kind, en: hit.kind },
    typeLabel: typeLabel(hit),
    dateLabel: hit.at != null && hit.atKind ? DATE_LABEL[hit.atKind] ?? null : null,
  };
}

const validBbox = (b: unknown): b is [number, number, number, number] =>
  Array.isArray(b) && b.length === 4 && b.every((x) => typeof x === 'number' && Number.isFinite(x))
  && Math.abs(b[0]) <= 180 && Math.abs(b[2]) <= 180 && Math.abs(b[1]) <= 90 && Math.abs(b[3]) <= 90 && b[1] <= b[3];

/** Rechteck um einen Punkt für den Geofilter (Umkreis als Rechteck, an den Polen begrenzt). */
export function bboxAround(lat: number, lon: number, radiusKm: number): [number, number, number, number] {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;
  return dLon >= 180
    ? [-180, Math.max(-90, lat - dLat), 180, Math.min(90, lat + dLat)]
    : [wrap(lon - dLon), Math.max(-90, lat - dLat), wrap(lon + dLon), Math.min(90, lat + dLat)];
}

const problem = (code: QueryProblem['code'], level: QueryProblem['level'], de: string, en: string): QueryProblem => ({ code, level, message: { de, en } });

/** Baut aus der Anfrage der Oberfläche die Abfrage für den Kern. Datumsgrenzen entstehen im Kalender der Oberfläche. */
export function buildQuery(request: SearchRequest, analysis: QueryAnalysis): { query: SearchQuery; problems: QueryProblem[] } {
  const problems: QueryProblem[] = [];
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(request.pageSize ?? DEFAULT_PAGE_SIZE)));
  const page = Math.max(0, Math.floor(request.page ?? 0));
  const bounds = (list: (number | null | undefined)[], pick: (...n: number[]) => number) => {
    const set = list.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    return set.length ? pick(...set) : undefined;
  };
  const after = bounds([analysis.after, request.from], Math.max);
  const before = bounds([analysis.before, request.to], Math.min);
  if (after != null && before != null && after >= before && !analysis.problems.some((p) => p.code === 'empty_range')) {
    problems.push(problem('empty_range', 'error', 'Der Zeitraum ist leer: Beginn liegt nicht vor dem Ende.', 'The time range is empty: start is not before end.'));
  }
  if (request.bbox != null && !validBbox(request.bbox)) {
    problems.push(problem('bad_bbox', 'error', 'Der Kartenausschnitt ist ungültig (west, süd, ost, nord in Grad).', 'The map section is invalid (west, south, east, north in degrees).'));
  }
  if (page * pageSize > MAX_OFFSET) {
    problems.push(problem('ignored_by_core', 'error', `Weiter als Treffer ${MAX_OFFSET} wird nicht geblättert. Bitte die Abfrage eingrenzen.`, `Paging stops at hit ${MAX_OFFSET}. Please narrow the query.`));
  }
  const types = (request.types ?? []).map((t) => t.trim()).filter(Boolean);
  const query: SearchQuery = {
    text: analysis.coreText,
    limit: pageSize,
    offset: page * pageSize,
    fuzzy: request.fuzzy ?? getSetting('search.fuzzy'),
    includeAi: request.includeAi ?? true,
    tzOffsetMin: analysis.tzOffsetMin,
  };
  if (request.kinds?.length) query.kinds = [...request.kinds];
  if (types.length) query.type = types.join('|');
  if (request.country?.trim()) query.country = request.country.trim();
  if (request.source?.trim()) query.source = request.source.trim();
  if (after != null) query.after = after;
  if (before != null) query.before = before;
  if (request.bbox && validBbox(request.bbox)) query.bbox = request.bbox;
  return { query, problems };
}

/** Hinweise aus der Rückmeldung des Kerns, wie er die Abfrage verstanden hat. */
function coreWarnings(parsed: string): QueryProblem[] {
  const out: QueryProblem[] = [];
  if (parsed.includes('(field filters apply to the whole query)')) {
    out.push(problem('filter_scope', 'warning',
      'Feldfilter (type:, country:, source: …) gelten für die ganze Abfrage, nicht nur für den Zweig, in dem sie stehen.',
      'Field filters (type:, country:, source: …) apply to the whole query, not only to the branch they are written in.'));
  }
  for (const m of parsed.matchAll(/ignored (\w+):(\S+)/g)) {
    out.push(problem('ignored_by_core', 'warning', `Der Filter ${m[1]}:${m[2]} wurde nicht ausgewertet.`, `The filter ${m[1]}:${m[2]} was not applied.`));
  }
  return out;
}

async function recordHistory(text: string, hits: number): Promise<void> {
  const [last] = await db.list('search_history', { orderBy: [{ col: 'id', desc: true }], limit: 1 });
  const row = last && last.query === text ? { id: last.id, hits, at: Date.now() } : { query: text, hits, at: Date.now() };
  await db.save('search_history', row, { actor: 'system' });
}

export interface RunOptions {
  calendar?: Calendar;
  /** false spart die zweite Zählung ohne KI-Texte; `aiTotal` ist dann null */
  countAi?: boolean;
}

/** Führt eine Suche aus. Wirft nie: Jeder Ausgang ist ein Zustand. */
export async function runSearch(input: SearchRequest | string, opts: RunOptions = {}): Promise<SearchOutcome> {
  const request: SearchRequest = typeof input === 'string' ? { text: input } : input;
  const analysis = analyzeQuery(request.text ?? '', opts.calendar ?? LOCAL_CALENDAR);
  const { query, problems } = buildQuery(request, analysis);
  const all = [...analysis.problems, ...problems];
  const errors = all.filter((p) => p.level === 'error');
  if (errors.length) return { state: 'invalid', request, problems: all };
  const hasFilter = !!(query.kinds?.length || query.type || query.country || query.source || query.after != null || query.before != null || query.bbox);
  if (!analysis.hasContent && !hasFilter) return { state: 'idle', request };

  const warnings = all.filter((p) => p.level === 'warning');
  try {
    const includeAi = query.includeAi !== false;
    const wantCount = includeAi && (opts.countAi ?? true) && query.text.trim() !== '';
    const [result, textOnly] = await Promise.all([
      rpc('search.query', query),
      // Zweite Zählung ohne KI-Texte: nur so ist bekannt, wie viele Treffer es allein wegen KI-Texten gibt
      wantCount ? rpc('search.query', { ...query, includeAi: false, fuzzy: false, limit: 1, offset: 0 }).catch(() => null) : null,
    ]);
    const views = result.hits.map((h) => viewOf(h, analysis.terms));
    const exact = views.filter((h) => h.origin === 'exact');
    const suggestions = views.filter((h) => h.origin === 'suggestion');
    const aiTotal = !includeAi ? 0 : textOnly ? Math.max(0, result.total - textOnly.total) : null;
    const pageSize = query.limit ?? DEFAULT_PAGE_SIZE;
    const page = Math.floor((query.offset ?? 0) / pageSize);
    const outcome: SearchPage = {
      state: result.total > 0 ? 'ok' : 'empty',
      request, exact, suggestions,
      total: result.total,
      // die Zahl des Kerns gilt; fehlt sie (älterer Kern), zählen die gelieferten Vorschläge
      fuzzyTotal: result.fuzzyTotal ?? suggestions.length,
      aiTotal, textTotal: aiTotal == null ? null : result.total - aiTotal,
      facets: result.facets,
      warnings: [...warnings, ...coreWarnings(result.parsed ?? '')],
      parsed: result.parsed ?? '', tookMs: result.tookMs,
      page, pageSize, pages: Math.ceil(result.total / pageSize), hasMore: (page + 1) * pageSize < result.total,
      sent: query,
    };
    if ((request.record ?? true) && page === 0 && request.text.trim()) {
      recordHistory(request.text.trim(), result.total).catch((e) => console.error('Suchhistorie nicht geschrieben', e));
    }
    return outcome;
  } catch (e) {
    return { state: 'error', request, error: searchFailure(e), warnings };
  }
}

/* ── Autovervollständigung ────────────────────────────────────────────── */
const FIELD_HELP: Record<(typeof SEARCH_FIELDS)[number], Bi> = {
  type: { de: 'Objekttyp oder Art, z. B. type:organization', en: 'Object type or kind, e.g. type:organization' },
  kind: { de: 'Art des Eintrags, z. B. kind:document', en: 'Kind of entry, e.g. kind:document' },
  country: { de: 'Land als ISO-Kürzel, z. B. country:DE', en: 'Country as ISO code, e.g. country:DE' },
  source: { de: 'Quelle oder Herausgeber, z. B. source:Bundestag', en: 'Source or publisher, e.g. source:Bundestag' },
  location: { de: 'Ort oder Region, z. B. location:Flensburg', en: 'Place or region, e.g. location:Flensburg' },
  after: { de: 'ab Datum, z. B. after:2025-01-01', en: 'from date, e.g. after:2025-01-01' },
  before: { de: 'vor Datum (der Tag selbst zählt nicht), z. B. before:2025-07-01', en: 'before date (the day itself excluded), e.g. before:2025-07-01' },
};

function fieldValues(field: string): { value: string; label: Bi }[] {
  if (field === 'kind') return SEARCH_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }));
  if (field === 'type') {
    return [
      ...Object.entries(OBJECT_TYPES).map(([value, label]) => ({ value, label })),
      ...SEARCH_KINDS.filter((k) => !(k in OBJECT_TYPES)).map((k) => ({ value: k, label: KIND_LABEL[k] })),
    ];
  }
  if (field === 'source') return [...registry.sources.values()].map((s) => ({ value: s.id, label: { de: s.name, en: s.name } }));
  return [];
}

export interface SuggestOptions {
  limit?: number;
  /** frühere Abfragen und gespeicherte Suchen einbeziehen (Standard: ja) */
  withHistory?: boolean;
}

/**
 * Vorschläge für das Suchfeld: Feldnamen und Feldwerte, vorhandene Einträge mit passendem Titelanfang, frühere und
 * gespeicherte Abfragen. Schlägt der Kern fehl, steht das in `error`; die übrigen Vorschläge bleiben nutzbar.
 */
export async function suggest(input: string, opts: SuggestOptions = {}): Promise<SuggestResult> {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 8));
  const text = input.normalize('NFC');
  const items: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (s: Suggestion) => {
    const key = `${s.type}:${s.text.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); items.push(s); }
  };
  if (!text.trim()) return { items, error: null };

  // Das letzte, noch offene Stück der Eingabe wird ergänzt
  const tokens = tokenize(text);
  const last = tokens.at(-1);
  const open = last && last.end === text.length && !/\s$/.test(text) ? last : null;
  const head = open ? text.slice(0, open.start) : text;
  let error: SearchFailure | null = null;

  if (open?.kind === 'field' && open.field) {
    const typed = open.text.toLowerCase();
    for (const v of fieldValues(open.field)) {
      if (v.value.toLowerCase().startsWith(typed) || v.label.de.toLowerCase().startsWith(typed) || v.label.en.toLowerCase().startsWith(typed)) {
        add({ type: 'value', text: `${head}${open.field}:${/\s/.test(v.value) ? `"${v.value}"` : v.value} `, label: `${open.field}:${v.value}`, detail: v.label });
      }
    }
  } else if (open?.kind === 'word' && open.text) {
    const typed = open.text.toLowerCase();
    for (const f of SEARCH_FIELDS) {
      if (f.startsWith(typed) && typed.length < f.length + 1) add({ type: 'field', text: `${head}${f}:`, label: `${f}:`, detail: FIELD_HELP[f] });
    }
  }

  const prefix = open ? (open.kind === 'word' || open.kind === 'phrase' ? open.text : '') : '';
  if (prefix.trim().length >= 2) {
    try {
      for (const s of await rpc('search.suggest', { prefix: prefix.trim(), limit })) {
        const quoted = /[\s"():]/.test(s.title) ? `"${s.title.replaceAll('"', '')}"` : s.title;
        add({
          type: 'object', text: `${head}${quoted} `, label: s.title, kind: s.kind, refId: s.refId,
          detail: KIND_LABEL[s.kind as SearchKind] ?? { de: s.kind, en: s.kind },
        });
      }
    } catch (e) {
      error = searchFailure(e);
    }
  }

  if (opts.withHistory ?? true) {
    const needle = text.trim().toLowerCase();
    try {
      const [saved, history] = await Promise.all([
        db.list('saved_searches', { orderBy: [{ col: 'created_at', desc: true }], limit: 200 }),
        db.list('search_history', { orderBy: [{ col: 'id', desc: true }], limit: 200 }),
      ]);
      for (const s of saved) {
        if (String(s.name ?? '').toLowerCase().includes(needle) || String(s.query ?? '').toLowerCase().startsWith(needle)) {
          add({ type: 'saved', text: s.query, label: s.name, savedId: s.id, detail: { de: 'Gespeicherte Abfrage', en: 'Saved search' } });
        }
      }
      for (const h of history) {
        const q = String(h.query ?? '');
        if (q.toLowerCase().startsWith(needle) && q.toLowerCase() !== needle) add({ type: 'history', text: q, label: q, detail: { de: 'Frühere Abfrage', en: 'Earlier query' } });
      }
    } catch (e) {
      error ??= searchFailure(e);
    }
  }

  // Syntaxhilfe zuerst, dann Einträge, dann gespeicherte und frühere Abfragen. Für diese bleiben Plätze frei, damit viele
  // Einträge mit passendem Titelanfang sie nicht verdrängen; was eine Gruppe nicht braucht, füllen die anderen auf.
  const of = (...types: Suggestion['type'][]) => items.filter((i) => types.includes(i.type));
  const syntax = of('value', 'field').slice(0, limit);
  const room = limit - syntax.length;
  const earlier = [...of('saved').slice(0, 2), ...of('history').slice(0, 2)].slice(0, Math.max(0, Math.min(3, room - 1)));
  const objects = of('object').slice(0, Math.max(0, room - earlier.length));
  const rest = [...of('saved'), ...of('history')].filter((i) => !earlier.includes(i));
  return { items: [...syntax, ...objects, ...earlier, ...rest].slice(0, limit), error };
}
