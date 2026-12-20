/**
 * Begrenzter Werkzeugkatalog (Anforderung 23.7): genau 14 Werkzeuge, jedes mit JSON-Schema. Ein Modell kann nichts anderes
 * auslösen. Es gibt kein Werkzeug für Shell-Befehle, SQL, Netzabrufe oder Dateipfade, und kein Feld nimmt so etwas an.
 *
 * Ablauf je Aufruf: `validateToolCall` (Name bekannt, Schema streng, erlaubte Werte, Zusatzregeln) → `policyFor`
 * (direkt ausführen oder Bestätigung verlangen) → `executeTool` (ruft die Logik der Module bzw. den Kern) → Ergebnis als Daten.
 *
 * Regel für die Ausführung:
 *  - `read`: liest nur. Läuft direkt. Werkzeuge, die eigene Inhalte liefern (`ownData`), nur mit Datenfreigabe der Anfrage.
 *  - `view`: ändert nur, was der Nutzer sieht (Karte, Fenster, Graph). Läuft direkt, solange in der Unterhaltung noch keine
 *    fremden Inhalte gelesen wurden; danach nur mit Bestätigung.
 *  - `proposal`: legt einen prüfpflichtigen Vorschlag an, nie bestätigte Daten. Bestätigung wie bei `view`.
 *  - `change`: verändert die Anwendung oder erzeugt Dateien (Ebene schalten, Bericht). Immer nur mit Bestätigung.
 */
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { tr } from '@/core/i18n';
import { getCustom, getSetting } from '@/core/settings';
import { setLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { openWindow } from '@/core/store';
import type { BBox, Bi, GeoItem, Severity } from '@/core/types';
import { OBJECT_TYPES } from '@/modules/graph/logic/model';
import { loadDocText, locateInDoc, MIN_QUOTE_CHARS } from './quotes';
import { inRegion, placeArea, region as loadRegion, REGION_IDS } from './regions';
import { check, describeIssues, idSchema, textSchema, type Issue, type ObjectSchema, type Schema } from './validate';

export type ToolName =
  | 'search_objects' | 'search_documents' | 'search_public_events' | 'get_object_details' | 'get_related_objects' | 'get_source_excerpt'
  | 'filter_events' | 'activate_map_layer' | 'show_on_map' | 'open_public_webcam' | 'compare_documents' | 'create_graph_view'
  | 'propose_relationship' | 'generate_report';
export type ToolClass = 'read' | 'view' | 'proposal' | 'change';

export interface ToolDef extends Bi {
  name: ToolName;
  description: string;
  input_schema: ObjectSchema;
  kind: ToolClass;
  /** Das Ergebnis enthält eigene Inhalte des Nutzers (Dokumente, Objekte, Fallmaterial) und geht an das Modell zurück. */
  ownData: boolean;
}

/** Verbindliche Objekttypen aus dem Graphmodul */
export const OBJECT_TYPE_IDS: readonly string[] = Object.keys(OBJECT_TYPES);
/**
 * Beziehungsarten für Vorschläge der KI. Die ersten fünf schreibt die App bereits (Registerimporte, Berichte); die übrigen
 * decken Zuständigkeiten, Verträge und Beteiligungen aus Anforderung 23.5 ab. `related_to` ist die unbestimmte Restklasse.
 */
export const RELATION_TYPES = [
  'subsidiary_of', 'owned_by', 'ultimately_owned_by', 'funds', 'located_in',
  'responsible_for', 'supervises', 'commissioned_by', 'contract_with', 'member_of', 'partner_of', 'participates_in', 'operates', 'related_to',
] as const;
/** Ausgabeformate aus Anforderung 28; die Berichtslogik prüft beim Ausführen noch einmal gegen ihre eigene Liste. */
export const REPORT_FORMAT_IDS = ['pdf', 'html', 'markdown', 'json', 'csv', 'geojson', 'graphml'] as const;

const country: Schema = { type: 'string', pattern: '^[A-Z]{2}$', description: 'Land als ISO-3166-Code mit zwei Großbuchstaben, z. B. DE' };
const regionField: Schema = { type: 'string', enum: REGION_IDS, description: 'Benanntes Gebiet in Deutschland: Bundesland (ISO 3166-2, z. B. DE-SH) oder norddeutschland, ostdeutschland, sueddeutschland, deutschland' };
const sinceHours: Schema = { type: 'integer', minimum: 1, maximum: 8760, description: 'Zeitraum rückwärts ab jetzt in Stunden' };
const objectTypes: Schema = { type: 'array', items: { type: 'string', enum: OBJECT_TYPE_IDS }, minItems: 1, maxItems: 8, uniqueItems: true, description: 'Objekttypen' };
const obj = (properties: Record<string, Schema>, required: string[] = []): ObjectSchema => ({ type: 'object', properties, required, additionalProperties: false });

export const TOOLS: readonly ToolDef[] = [
  {
    name: 'search_objects', kind: 'read', ownData: true, de: 'Objekte suchen', en: 'Search objects',
    description: 'Sucht Objekte der lokalen Datenbank (Organisationen, Unternehmen, Behörden, Orte, Projekte …) nach Name oder Beschreibung. Liefert Kennung, Name, Typ und Land.',
    input_schema: obj({ query: textSchema(200, 'Suchtext; Wörter werden mit UND verknüpft, "Phrase" in Anführungszeichen'), types: objectTypes, country, limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['query']),
  },
  {
    name: 'search_documents', kind: 'read', ownData: true, de: 'Dokumente durchsuchen', en: 'Search documents',
    description: 'Durchsucht die importierten Dokumente nach relevanten Textabschnitten. Liefert Abschnitte mit Dokument, Version, Seite und Zeichenbereich. Optional auf Dokumente oder einen Fall beschränkt.',
    input_schema: obj({
      query: textSchema(300, 'Frage oder Suchbegriffe'), documentIds: { type: 'array', items: idSchema('Dokumentkennung'), minItems: 1, maxItems: 20, uniqueItems: true },
      caseId: idSchema('Fallkennung'), limit: { type: 'integer', minimum: 1, maximum: 20 },
    }, ['query']),
  },
  {
    name: 'search_public_events', kind: 'read', ownData: false, de: 'Öffentliche Ereignisse und Meldungen suchen', en: 'Search public events and news',
    description: 'Gespeicherte öffentliche Ereignisse und Nachrichtenmeldungen. Mit query: Volltextsuche, optional nach Zeitraum, Land und Gebiet. Ohne query: die Nachrichtenlage des Zeitraums (neueste Meldungen, gleichlautende Meldungen mehrerer Redaktionen nur einmal), optional nur Deutschland (scope DE) oder international (scope WORLD).',
    input_schema: obj({
      query: textSchema(200, 'Suchtext'), kinds: { type: 'array', items: { type: 'string', enum: ['event', 'article'] }, minItems: 1, maxItems: 2, uniqueItems: true },
      scope: { type: 'string', enum: ['DE', 'WORLD'], description: 'Bereich der Nachrichten: DE Deutschland, WORLD international' },
      sinceHours, country, region: regionField, limit: { type: 'integer', minimum: 1, maximum: 50 },
    }),
  },
  {
    name: 'get_object_details', kind: 'read', ownData: true, de: 'Objektakte lesen', en: 'Read object file',
    description: 'Liefert die Akte eines Objekts: Stammdaten, Kennungen, Eigenschaften mit Belegart, bestätigte und vorgeschlagene Beziehungen, verknüpfte Dokumente.',
    input_schema: obj({ objectId: idSchema('Objektkennung aus einem Suchergebnis oder dem Kontext') }, ['objectId']),
  },
  {
    name: 'get_related_objects', kind: 'read', ownData: true, de: 'Verbundene Objekte', en: 'Related objects',
    description: 'Liefert die Nachbarn eines Objekts im Beziehungsgraphen mit Art und Status jeder Beziehung (bestätigt oder vorgeschlagen).',
    input_schema: obj({
      objectId: idSchema('Objektkennung'), depth: { type: 'integer', minimum: 1, maximum: 3 }, types: objectTypes,
      includeProposed: { type: 'boolean', description: 'auch ungeprüfte Vorschläge liefern (als solche markiert)' }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    }, ['objectId']),
  },
  {
    name: 'get_source_excerpt', kind: 'read', ownData: true, de: 'Textstelle lesen', en: 'Read source excerpt',
    description: 'Liefert den gespeicherten Wortlaut einer Dokumentseite oder eines Zeichenbereichs daraus (höchstens 2.000 Zeichen), um eine Fundstelle zu prüfen.',
    input_schema: obj({
      documentId: idSchema('Dokumentkennung'), page: { type: 'integer', minimum: 1, maximum: 100_000 }, version: { type: 'integer', minimum: 1, maximum: 10_000 },
      startChar: { type: 'integer', minimum: 0, maximum: 50_000_000 }, endChar: { type: 'integer', minimum: 1, maximum: 50_000_000 },
    }, ['documentId', 'page']),
  },
  {
    name: 'filter_events', kind: 'read', ownData: false, de: 'Ereignisse filtern', en: 'Filter events',
    description: 'Filtert gespeicherte öffentliche Ereignisse der Kartenebenen (Warnungen, Pegel, Erdbeben, Meldungen …) nach Ebene, Zeitraum, Gebiet, Land und Mindestschwere. Sortiert nach Schwere, dann Zeit.',
    input_schema: obj({
      layerIds: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-z0-9][a-z0-9_-]*$' }, minItems: 1, maxItems: 20, uniqueItems: true, description: 'Kennungen von Kartenebenen' },
      sinceHours, region: regionField, place: textSchema(80, 'Ortsname für einen Umkreis, z. B. Hamburg'), radiusKm: { type: 'number', minimum: 1, maximum: 500 },
      bbox: { type: 'array', items: { type: 'number', minimum: -180, maximum: 180 }, minItems: 4, maxItems: 4, description: 'Rechteck West, Süd, Ost, Nord in Grad' },
      minSeverity: { type: 'integer', minimum: 0, maximum: 4, description: '0 neutral bis 4 kritisch' }, country, limit: { type: 'integer', minimum: 1, maximum: 200 },
    }),
  },
  {
    name: 'activate_map_layer', kind: 'change', ownData: false, de: 'Kartenebene schalten', en: 'Switch map layer',
    description: 'Schaltet eine Kartenebene ein oder aus. Der Nutzer muss zustimmen, weil eine Ebene Abrufe bei ihrer Datenquelle auslöst.',
    input_schema: obj({ layerId: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-z0-9][a-z0-9_-]*$', description: 'Kennung der Ebene' }, active: { type: 'boolean' } }, ['layerId', 'active']),
  },
  {
    name: 'show_on_map', kind: 'view', ownData: false, de: 'Auf der Karte zeigen', en: 'Show on map',
    description: 'Hebt Punkte auf der Karte hervor und rückt sie ins Bild. Koordinaten nur aus Werkzeugergebnissen oder dem Kontext übernehmen.',
    input_schema: obj({
      items: {
        type: 'array', minItems: 1, maxItems: 100,
        items: obj({ lat: { type: 'number', minimum: -90, maximum: 90 }, lon: { type: 'number', minimum: -180, maximum: 180 }, title: textSchema(160, 'Beschriftung'), summary: textSchema(300, 'Kurztext') }, ['lat', 'lon', 'title']),
      },
      title: textSchema(80, 'Titel der Ergebnisebene'),
    }, ['items']),
  },
  {
    name: 'open_public_webcam', kind: 'view', ownData: false, de: 'Öffentliche Webcam öffnen', en: 'Open public webcam',
    description: 'Öffnet öffentliche Webcams aus dem geprüften Kameraverzeichnis der Anwendung, gewählt nach Kennung, Suchtext oder Umkreis eines Ortes. Es werden keine Bilder an die KI übertragen.',
    input_schema: obj({
      cameraId: idSchema('Kamerakennung aus dem Verzeichnis'), query: textSchema(80, 'Name, Stadt oder Betreiber'), place: textSchema(80, 'Ortsname für einen Umkreis'),
      radiusKm: { type: 'number', minimum: 1, maximum: 200 }, country, limit: { type: 'integer', minimum: 1, maximum: 4 },
    }),
  },
  {
    name: 'compare_documents', kind: 'read', ownData: true, de: 'Dokumente vergleichen', en: 'Compare documents',
    description: 'Vergleicht zwei Dokumente oder zwei Versionen absatzweise und liefert Kennzahlen und die geänderten Stellen mit Seite.',
    input_schema: obj({
      documentIdA: idSchema('erstes Dokument'), documentIdB: idSchema('zweites Dokument'),
      versionA: { type: 'integer', minimum: 1, maximum: 10_000 }, versionB: { type: 'integer', minimum: 1, maximum: 10_000 },
    }, ['documentIdA', 'documentIdB']),
  },
  {
    name: 'create_graph_view', kind: 'view', ownData: false, de: 'Graphansicht öffnen', en: 'Open graph view',
    description: 'Öffnet den Beziehungsgraphen mit den genannten Objekten, optional mit ihren direkten Nachbarn.',
    input_schema: obj({ objectIds: { type: 'array', items: idSchema('Objektkennung'), minItems: 1, maxItems: 50, uniqueItems: true }, expand: { type: 'boolean' }, title: textSchema(80, 'Titel der Ansicht') }, ['objectIds']),
  },
  {
    name: 'propose_relationship', kind: 'proposal', ownData: false, de: 'Beziehung vorschlagen', en: 'Propose relationship',
    description: 'Schlägt eine Beziehung zwischen zwei vorhandenen Objekten vor. Sie wird als ungeprüfter KI-Vorschlag gespeichert (gestrichelt im Graphen) und gilt erst nach Prüfung durch den Nutzer. Begründung ist Pflicht; ein wörtliches Zitat aus einem Dokument wird als Fundstelle geprüft.',
    input_schema: obj({
      fromId: idSchema('Objekt, von dem die Beziehung ausgeht'), toId: idSchema('Zielobjekt'), type: { type: 'string', enum: RELATION_TYPES, description: 'Art der Beziehung' },
      label: textSchema(80, 'Beschriftung'), rationale: textSchema(600, 'nachvollziehbare Begründung', 10), confidence: { type: 'number', minimum: 0, maximum: 1 },
      evidence: obj({ documentId: idSchema('Dokument mit der Fundstelle'), page: { type: 'integer', minimum: 1, maximum: 100_000 }, quote: textSchema(400, 'wörtliches Zitat', MIN_QUOTE_CHARS) }, ['documentId', 'quote']),
    }, ['fromId', 'toId', 'type', 'rationale']),
  },
  {
    name: 'generate_report', kind: 'change', ownData: false, de: 'Bericht erzeugen', en: 'Generate report',
    description: 'Erzeugt aus einer Rechercheakte einen Bericht im gewünschten Format und speichert ihn. Der Nutzer muss zustimmen.',
    input_schema: obj({
      caseId: idSchema('Fallkennung'), format: { type: 'string', enum: REPORT_FORMAT_IDS },
      includeProposed: { type: 'boolean', description: 'vorgeschlagene Beziehungen aufnehmen (gekennzeichnet)' }, includeAi: { type: 'boolean', description: 'ungeprüfte KI-Inhalte aufnehmen (gekennzeichnet)' },
    }, ['caseId', 'format']),
  },
];
const BY_NAME = new Map<string, ToolDef>(TOOLS.map((t) => [t.name, t]));
export const toolDef = (name: string): ToolDef | undefined => BY_NAME.get(name);

/** Ebenen, die ein Werkzeug nennen darf: registriert und nicht dauerhaft gesperrt */
export const layerIds = (): string[] => [...registry.layers.keys()].sort();

/** Strenge Schemata an der API (`strict: true`); abschaltbar über die freie Einstellung `ai.strictTools`, falls ein Konto sie ablehnt. */
export const strictTools = (): boolean => getCustom<boolean>('ai.strictTools', true) !== false;

/**
 * Höchstzahl optionaler Parameter über alle Werkzeuge mit `strict: true` einer Anfrage. Die Referenz nennt die Grenze nicht;
 * Quelle ist die Fehlermeldung der API vom 18.12.2026 (HTTP 400 `invalid_request_error`, `request_id`
 * req_011CiA1aDoffomiQB47ktHgm, docs/TESTPROTOKOLL-KI.md, Befund 1): „Schemas contains too many optional parameters (47), which
 * would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24).“
 * Die Grenze gilt je Anfrage über alle strengen Werkzeuge zusammen, nicht je Werkzeug. Das Server-Werkzeug `web_search` (ohne
 * eigenes Schema, ohne `strict`) zählt nicht mit: Live-Test vom 19.12.2026, 10 strenge Werkzeuge mit zusammen 24 optionalen
 * Parametern plus Websuche, HTTP 200.
 */
export const STRICT_OPTIONAL_PARAMS_LIMIT = 24;

/**
 * Optionale Parameter eines Schemas, gezählt wie die API: jede Eigenschaft, die nicht in `required` steht, auch in
 * verschachtelten Objekten und in Listeneinträgen. Nachgezählt über den ganzen Katalog ergibt das genau die 47 der Meldung.
 */
export function optionalParamCount(schema: unknown): number {
  if (!schema || typeof schema !== 'object') return 0;
  const s = schema as { properties?: Record<string, unknown>; required?: readonly string[]; items?: unknown; anyOf?: unknown[]; oneOf?: unknown[]; allOf?: unknown[] };
  let n = 0;
  if (s.properties) {
    const required = new Set(s.required ?? []);
    for (const [key, sub] of Object.entries(s.properties)) n += (required.has(key) ? 0 : 1) + optionalParamCount(sub);
  }
  if (s.items) n += optionalParamCount(s.items);
  for (const sub of [...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])]) n += optionalParamCount(sub);
  return n;
}

/** Vorrang für `strict`: zuerst Werkzeuge mit Wirkung, lesende zuletzt (Folgen eines fehlerhaften Aufrufs) */
const STRICT_RANK: Record<ToolClass, number> = { change: 0, proposal: 1, view: 2, read: 3 };

/**
 * Welche Werkzeuge `strict: true` bekommen, ohne die Grenze der API zu überschreiten: geordnet nach Folgen (verändernd,
 * Vorschlag, Ansicht, lesend; innerhalb einer Klasse in Katalogreihenfolge) wird jedes aufgenommen, dessen optionale Parameter
 * noch in die Grenze passen; passt eines nicht, kommen die folgenden trotzdem noch in Betracht. Das Ergebnis hängt nur von den
 * Schemata ab, nicht von Zeitpunkt oder Reihenfolge der Aufrufe, und bleibt damit für den Prompt-Cache stabil.
 */
export function strictSelection(tools: readonly { name: ToolName; kind: ToolClass; input_schema: unknown }[], limit = STRICT_OPTIONAL_PARAMS_LIMIT): Set<ToolName> {
  const order = tools.map((t, i) => ({ t, i })).sort((a, b) => STRICT_RANK[a.t.kind] - STRICT_RANK[b.t.kind] || a.i - b.i);
  const chosen = new Set<ToolName>();
  let used = 0;
  for (const { t } of order) {
    const n = optionalParamCount(t.input_schema);
    if (used + n > limit) continue;
    chosen.add(t.name);
    used += n;
  }
  return chosen;
}

/**
 * Werkzeugdefinitionen für die API (SDK-Typ `Tool`). Die Liste der Ebenen wird als erlaubte Werte eingesetzt, damit das
 * Modell keine Kennungen erfinden muss; geprüft wird trotzdem noch einmal lokal. Reihenfolge und Inhalt sind stabil
 * (Cache-Präfix, Bindung der Denkblöcke an den Verlauf).
 * Nach der Referenz (`tool-use.md`, `tool-use-concepts.md`):
 *  - `strict: true` mit einem Schema in API-Form: Grenzen wie Länge, Muster und Wertebereich kennt die strenge Prüfung der API
 *    nicht; die SDK-Hilfe `transformJSONSchema` verschiebt sie in die Beschreibung. `strict` bekommen nur die Werkzeuge aus
 *    `strictSelection` (Grenze `STRICT_OPTIONAL_PARAMS_LIMIT`), die übrigen gehen mit ihrem vollen Schema ohne `strict`.
 *    Lokal gilt für alle Werkzeuge immer das volle Schema (`validateToolCall`).
 *  - `eager_input_streaming: true`, weil gestreamt wird. Die API prüft die Eingabe dann nicht vorab; `validateToolCall`
 *    prüft jede Eingabe, `chat.ts` führt bei `max_tokens` und `refusal` nichts aus, `client.ts` stellt eine unlesbare Eingabe neu.
 */
export function toolDefinitions(strict = strictTools()): Tool[] {
  const layers = layerIds();
  const withLayers = (s: ObjectSchema): ObjectSchema => {
    if (!layers.length) return s;
    const p = { ...s.properties };
    if (p.layerId?.type === 'string') p.layerId = { ...p.layerId, enum: layers };
    if (p.layerIds?.type === 'array' && p.layerIds.items.type === 'string') p.layerIds = { ...p.layerIds, items: { ...p.layerIds.items, enum: layers } };
    return { ...s, properties: p };
  };
  const schemas = TOOLS.map((t) => ({ name: t.name, kind: t.kind, input_schema: withLayers(t.input_schema) }));
  const strictOnes = strict ? strictSelection(schemas) : new Set<ToolName>();
  return TOOLS.map((t, i) => {
    const schema = schemas[i].input_schema;
    const isStrict = strictOnes.has(t.name);
    return {
      name: t.name, description: t.description,
      input_schema: (isStrict ? transformJSONSchema(schema as unknown as Record<string, unknown>) : schema) as unknown as Tool.InputSchema,
      eager_input_streaming: true,
      ...(isStrict ? { strict: true } : {}),
    };
  });
}

/* ── Validierung ──────────────────────────────────────────────────────── */
export type Validation = { ok: true; tool: ToolDef; input: Record<string, any> } | { ok: false; tool: ToolDef | null; issues: Issue[]; message: string };

function extraRules(name: ToolName, i: Record<string, any>): Issue[] {
  const issues: Issue[] = [];
  const bad = (path: string, message: string) => issues.push({ path, message });
  const knownLayer = (id: string, path: string) => { if (!registry.layers.has(id)) bad(path, `unbekannte Ebene; erlaubt: ${layerIds().slice(0, 60).join(', ') || '(keine registriert)'}`); };
  switch (name) {
    case 'filter_events': {
      (i.layerIds as string[] | undefined)?.forEach((id, n) => knownLayer(id, `layerIds[${n}]`));
      if (i.bbox) {
        const [w, s, e, n] = i.bbox as number[];
        if (Math.abs(s) > 90 || Math.abs(n) > 90) bad('bbox', 'Breite außerhalb von -90 bis 90');
        else if (!(w < e) || !(s < n)) bad('bbox', 'Reihenfolge West, Süd, Ost, Nord mit West < Ost und Süd < Nord');
      }
      if ([i.region, i.place, i.bbox].filter((x) => x != null).length > 1) bad('region', 'nur eines von region, place und bbox angeben');
      if (i.radiusKm != null && i.place == null) bad('radiusKm', 'nur zusammen mit place');
      break;
    }
    case 'activate_map_layer': {
      knownLayer(i.layerId, 'layerId');
      const reason = registry.layers.get(i.layerId)?.blocked?.();
      if (i.active && reason) bad('layerId', `Ebene nicht nutzbar: ${reason.de}`);
      break;
    }
    case 'open_public_webcam':
      if (i.cameraId == null && i.query == null && i.place == null) bad('(Eingabe)', 'eines von cameraId, query oder place ist nötig');
      if (i.radiusKm != null && i.place == null) bad('radiusKm', 'nur zusammen mit place');
      break;
    case 'get_source_excerpt':
      if (i.endChar != null && i.endChar <= (i.startChar ?? 0)) bad('endChar', 'muss größer als startChar sein');
      break;
    case 'compare_documents':
      if (i.documentIdA === i.documentIdB && (i.versionA ?? null) === (i.versionB ?? null)) bad('documentIdB', 'zwei verschiedene Dokumente oder Versionen angeben');
      break;
    case 'propose_relationship':
      if (i.fromId === i.toId) bad('toId', 'eine Beziehung braucht zwei verschiedene Objekte');
      break;
    case 'search_public_events':
      if (i.region != null && i.country != null && i.country !== 'DE') bad('country', 'region liegt in Deutschland');
      if (i.query == null && (i.region != null || i.kinds != null)) bad('query', 'region und kinds gelten nur für die Volltextsuche mit query');
      if (i.query != null && i.scope != null) bad('scope', 'scope gilt nur für die Nachrichtenlage ohne query');
      break;
    default:
  }
  return issues;
}

/** Prüft Name und Eingabe eines Werkzeugaufrufs. Unbekannte Werkzeuge und Felder werden abgewiesen, nichts wird umgedeutet. */
export function validateToolCall(name: string, input: unknown): Validation {
  const tool = BY_NAME.get(name);
  if (!tool) {
    return { ok: false, tool: null, issues: [{ path: 'name', message: 'unbekanntes Werkzeug' }], message: `Unbekanntes Werkzeug „${String(name).slice(0, 60)}“. Verfügbar: ${TOOLS.map((t) => t.name).join(', ')}.` };
  }
  const issues = check(tool.input_schema, input);
  if (!issues.length) issues.push(...extraRules(tool.name, input as Record<string, any>));
  if (issues.length) return { ok: false, tool, issues, message: `Eingabe für ${tool.name} abgelehnt: ${describeIssues(issues)}` };
  return { ok: true, tool, input: input as Record<string, any> };
}

/* ── Regel: direkt oder mit Bestätigung ───────────────────────────────── */
export interface PolicyContext {
  /** In dieser Unterhaltung hat das Modell bereits fremde Inhalte gelesen (Dokumentkontext, Werkzeugergebnisse). */
  tainted: boolean;
  /** Datenfreigabe der Anfrage: dürfen Werkzeuge eigene Inhalte an das Modell zurückgeben? */
  ownDataAllowed: boolean;
}
export type Policy = { run: 'direct' } | { run: 'confirm'; reason: Bi } | { run: 'deny'; reason: Bi };

export function policyFor(tool: ToolDef, ctx: PolicyContext): Policy {
  if (tool.ownData && !ctx.ownDataAllowed) {
    return { run: 'deny', reason: { de: 'Für diese Anfrage sind eigene Inhalte nicht freigegeben. Der Nutzer kann die Datenfreigabe im Umfang der Anfrage einschalten.', en: 'Own content is not released for this request. The user can enable it in the request scope.' } };
  }
  if (tool.kind === 'read') return { run: 'direct' };
  if (tool.kind === 'change') return { run: 'confirm', reason: { de: 'Dieses Werkzeug verändert die Anwendung oder erzeugt Dateien.', en: 'This tool changes the application or creates files.' } };
  if (ctx.tainted) return { run: 'confirm', reason: { de: 'Der Aufruf entstand, nachdem fremde Inhalte gelesen wurden.', en: 'The call was made after foreign content had been read.' } };
  return { run: 'direct' };
}

/* ── Ausführung ───────────────────────────────────────────────────────── */
export interface ToolContext { signal?: AbortSignal; now?: number; caseId?: string | null }
/** Wirkung in der Anwendung, für die Anzeige im Verlauf */
export interface ToolEffect { kind: 'map' | 'window' | 'graph' | 'layer' | 'proposal' | 'report'; label: string; ref?: string }
export interface ToolOutcome { ok: boolean; data: unknown; effects: ToolEffect[]; /** Ergebnis enthält fremde Inhalte (macht die Unterhaltung „tainted“) */ foreign: boolean }

export class ToolFailure extends Error {
  constructor(message: string, readonly code: 'not_found' | 'failed' | 'unavailable' | 'invalid' = 'failed') { super(message); this.name = 'ToolFailure'; }
}

const HOUR = 3_600_000;
const clip = (s: unknown, max: number): string | null => {
  if (s == null) return null;
  const t = String(s).replace(/[\u0001\u0002]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const ok = (data: unknown, effects: ToolEffect[] = [], foreign = true): ToolOutcome => ({ ok: true, data, effects, foreign });

async function areaOf(i: Record<string, any>): Promise<{ bbox?: BBox; inside?: (lat: number, lon: number) => Promise<boolean>; label?: string }> {
  if (i.bbox) return { bbox: i.bbox as BBox };
  if (i.region) {
    const r = await loadRegion(i.region);
    if (!r) throw new ToolFailure(`Gebiet ${i.region} ist im lokalen Ortsverzeichnis nicht bestimmbar.`, 'unavailable');
    return { bbox: r.bbox, inside: (lat, lon) => inRegion(r, lat, lon), label: r.name };
  }
  if (i.place) {
    const a = await placeArea(i.place, i.radiusKm ?? 25, i.country);
    if (!a) throw new ToolFailure(`Der Ort „${i.place}“ ist im lokalen Ortsverzeichnis nicht eindeutig zu finden.`, 'not_found');
    return { bbox: a.bbox, label: `${a.name} (${a.radiusKm} km)` };
  }
  return {};
}

const eventView = (r: Row) => ({
  id: r.id, layerId: r.layer_id, title: clip(r.title, 200), summary: clip(r.summary, 300), severity: r.severity ?? 0, status: r.status ?? null,
  eventTime: r.event_time ?? null, publishedAt: r.published_at ?? null, firstSeenAt: r.first_seen_at ?? null, endedAt: r.ended_at ?? null,
  lat: r.lat ?? null, lon: r.lon ?? null, country: r.country ?? null, region: r.region ?? null, sourceId: r.source_id, url: r.url ?? null,
});

/** Nachrichtenlage ohne Suchwort: neueste gespeicherte Meldungen, je Gruppe gleichlautender Meldungen (`cluster_id`) nur eine. */
async function newsSituation(i: Record<string, any>, now: number) {
  const limit = i.limit ?? 30;
  const hours = i.sinceHours ?? 24;
  const where: [string, '>=' | '=', unknown][] = [['published_at', '>=', now - hours * HOUR]];
  if (i.scope) where.push(['scope', '=', i.scope]);
  if (i.country) where.push(['country', '=', i.country]);
  const rows = await rpc('repo.list', { table: 'news_articles', where, orderBy: [{ col: 'priority', desc: true }, { col: 'published_at', desc: true }], limit: Math.min(2000, limit * 8) });
  const groups = new Map<string, { lead: Row; publishers: Set<string> }>();
  for (const r of rows) {
    const key = String(r.cluster_id ?? r.id);
    const g = groups.get(key);
    if (g) g.publishers.add(String(r.publisher)); else groups.set(key, { lead: r, publishers: new Set([String(r.publisher)]) });
  }
  const list = [...groups.values()];
  return {
    sinceHours: hours, scope: i.scope ?? null, articles: rows.length, reports: list.length, truncated: list.length > limit,
    hits: list.slice(0, limit).map(({ lead: r, publishers }) => ({
      kind: 'article', id: r.id, title: clip(r.title, 200), excerpt: clip(r.summary, 300), publisher: r.publisher, publishers: publishers.size, category: r.category,
      priority: r.priority ?? 0, publishedAt: r.published_at, country: r.country ?? null, place: r.place ?? null, lat: r.lat ?? null, lon: r.lon ?? null, url: r.url,
    })),
  };
}

type Executor = (i: Record<string, any>, ctx: ToolContext) => Promise<ToolOutcome>;

const EXECUTORS: Record<ToolName, Executor> = {
  async search_objects(i) {
    const { runSearch } = await import('@/modules/search/logic/run');
    const r = await runSearch({ text: i.query, kinds: ['entity'], types: i.types, country: i.country, pageSize: i.limit ?? 20, record: false, includeAi: false });
    if (r.state === 'invalid') throw new ToolFailure(`Suchtext nicht auswertbar: ${r.problems.map((p) => p.message.de).join('; ')}`, 'invalid');
    if (r.state === 'error') throw new ToolFailure(`Die Suche ist fehlgeschlagen (${r.error.kind}). Das ist kein „keine Treffer“.`);
    if (r.state === 'idle') return ok({ total: 0, objects: [] });
    return ok({
      total: r.total,
      objects: r.exact.map((h) => ({ id: h.refId, name: clip(h.title, 200), type: h.type, country: h.country, excerpt: clip(h.snippet, 240) })),
      suggestions: r.suggestions.slice(0, 5).map((h) => ({ id: h.refId, name: clip(h.title, 200), type: h.type, note: 'ähnlich geschrieben, kein Treffer' })),
    });
  },

  async search_documents(i, ctx) {
    const hits = await rpc('docs.search_chunks', { text: i.query, documentIds: i.documentIds, caseId: i.caseId ?? (i.documentIds ? undefined : ctx.caseId ?? undefined), limit: i.limit ?? 8 });
    return ok({
      total: hits.length,
      passages: hits.map((h) => ({ documentId: h.documentId, title: clip(h.documentTitle, 200), version: h.version, page: h.page, startChar: h.startChar, endChar: h.endChar, text: clip(h.text, 900) })),
    });
  },

  async search_public_events(i, ctx) {
    const { runSearch } = await import('@/modules/search/logic/run');
    const now = ctx.now ?? Date.now();
    if (i.query == null) return ok(await newsSituation(i, now));
    const area = await areaOf(i);
    const r = await runSearch({
      text: i.query, kinds: i.kinds ?? ['event', 'article'], country: i.region ? 'DE' : i.country, from: i.sinceHours ? now - i.sinceHours * HOUR : undefined, to: i.sinceHours ? now + 60_000 : undefined,
      bbox: area.bbox, pageSize: Math.min(200, (i.limit ?? 20) * (area.inside ? 4 : 1)), record: false, includeAi: false, fuzzy: false,
    });
    if (r.state === 'invalid') throw new ToolFailure(`Suchtext nicht auswertbar: ${r.problems.map((p) => p.message.de).join('; ')}`, 'invalid');
    if (r.state === 'error') throw new ToolFailure(`Die Suche ist fehlgeschlagen (${r.error.kind}). Das ist kein „keine Treffer“.`);
    if (r.state === 'idle') return ok({ total: 0, hits: [] });
    let hits = r.exact;
    if (area.inside) {
      const keep = await Promise.all(hits.map((h) => (h.lat != null && h.lon != null ? area.inside!(h.lat, h.lon) : Promise.resolve(false))));
      hits = hits.filter((_, n) => keep[n]);
    }
    return ok({
      total: area.inside ? hits.length : r.total, area: area.label ?? null,
      hits: hits.slice(0, i.limit ?? 20).map((h) => ({
        kind: h.kind, id: h.refId, title: clip(h.title, 200), excerpt: clip(h.snippet, 300), source: h.source, country: h.country, place: h.place,
        at: h.at, atKind: h.atKind, lat: h.lat, lon: h.lon,
      })),
    });
  },

  async get_object_details(i) {
    const { loadObject } = await import('@/modules/objects/logic/file');
    const f = await loadObject(i.objectId, { historyLimit: 0 });
    if (!f) throw new ToolFailure(`Kein Objekt mit der Kennung ${i.objectId}.`, 'not_found');
    const rel = (r: (typeof f.relationships.confirmed)[number]) => ({
      id: r.id, type: r.type, label: r.label, direction: r.direction, status: r.status, origin: r.origin, evidence: r.evidence.length, unsupported: r.unsupported,
      other: r.other ? { id: r.other.id, name: clip(r.other.name, 160), type: r.other.type } : null,
    });
    return ok({
      id: f.id, redirectedFrom: f.redirectedFrom, name: clip(f.name, 200), type: f.type, country: f.country, lat: f.lat, lon: f.lon, origin: f.origin,
      aliases: f.aliases.slice(0, 20).map((a) => clip(a, 120)), description: clip(f.description, 600),
      externalIds: f.externalIds.slice(0, 20).map((x) => ({ register: x.register, value: x.value })),
      properties: f.properties.slice(0, 40).map((p) => ({
        key: p.key, contradiction: p.contradiction,
        values: p.values.filter((v) => v.current).slice(0, 5).map((v) => ({ value: clip(v.value, 300), basis: v.basis, origin: v.origin, source: v.source?.sourceName ?? null })),
      })),
      relationships: { confirmed: f.relationships.confirmed.slice(0, 40).map(rel), proposed: f.relationships.proposed.slice(0, 20).map(rel), rejected: f.relationships.rejectedCount },
      documents: f.documents.slice(0, 20).map((d) => ({ id: d.id, title: clip(d.title, 160), page: d.page })),
      claims: f.claims.slice(0, 20).map((c) => ({ id: c.id, predicate: c.predicate, value: clip(c.value, 200), status: c.status, origin: c.origin, evidence: c.evidence.length })),
      aiSummary: f.aiSummary ? { text: clip(f.aiSummary.text, 600), note: 'KI-Text, ungeprüft' } : null,
      traceability: f.traceability, partial: f.partial.map((p) => p.section),
    });
  },

  async get_related_objects(i) {
    const g = await rpc('graph.neighbors', { ids: [i.objectId], depth: i.depth ?? 1, entityTypes: i.types, includeProposed: i.includeProposed ?? false, limit: i.limit ?? 50 });
    if (!g.nodes.length) throw new ToolFailure(`Kein Objekt mit der Kennung ${i.objectId} oder keine Daten dazu.`, 'not_found');
    return ok({
      objects: g.nodes.map((n) => ({ id: n.id, name: clip(n.name, 160), type: n.type, country: n.country ?? null })),
      relationships: g.edges.map((e) => ({ id: e.id, from: e.from_id, to: e.to_id, type: e.type, label: e.label ?? null, status: e.status, origin: e.origin, evidence: e.evidenceCount ?? null })),
      truncated: g.truncated, omitted: g.omitted,
    });
  },

  async get_source_excerpt(i) {
    const doc = await loadDocText(i.documentId, i.version);
    if (!doc) throw new ToolFailure(`Kein Dokument mit der Kennung ${i.documentId}.`, 'not_found');
    const page = doc.pages.find((p) => p.page === i.page);
    if (!page) throw new ToolFailure(`Seite ${i.page} gibt es in Version ${doc.version} nicht (Seiten: ${doc.pages.length}).`, 'not_found');
    const start = Math.min(i.startChar ?? 0, page.text.length);
    const end = Math.min(i.endChar ?? start + 2000, start + 2000, page.text.length);
    return ok({ documentId: doc.documentId, title: clip(doc.title, 200), version: doc.version, page: page.page, startChar: start, endChar: end, pageChars: page.text.length, text: page.text.slice(start, end) });
  },

  async filter_events(i, ctx) {
    const now = ctx.now ?? Date.now();
    const area = await areaOf(i);
    const limit = i.limit ?? 50;
    const rows = await rpc('events.query', {
      layerIds: i.layerIds, from: now - (i.sinceHours ?? 24) * HOUR, to: now + 60_000, bbox: area.bbox, minSeverity: i.minSeverity,
      country: i.region ? 'DE' : i.country, limit: Math.min(2000, area.inside ? limit * 6 : limit * 2),
    });
    let list = rows;
    if (area.inside) {
      const keep = await Promise.all(rows.map((r) => (r.lat != null && r.lon != null ? area.inside!(r.lat, r.lon) : Promise.resolve(false))));
      list = rows.filter((_, n) => keep[n]);
    }
    const time = (r: Row) => r.event_time ?? r.published_at ?? r.first_seen_at ?? r.fetched_at ?? 0;
    list = [...list].sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0) || time(b) - time(a));
    return ok({ total: list.length, area: area.label ?? null, sinceHours: i.sinceHours ?? 24, events: list.slice(0, limit).map(eventView), truncated: list.length > limit });
  },

  async activate_map_layer(i) {
    const def = registry.layers.get(i.layerId);
    if (!def) throw new ToolFailure(`Unbekannte Ebene ${i.layerId}.`, 'not_found');
    setLayer(def.id, i.active);
    return ok({ layerId: def.id, name: def.de, active: getSetting('map.activeLayers').includes(def.id) }, [{ kind: 'layer', label: `${def.de}: ${i.active ? 'ein' : 'aus'}`, ref: def.id }], false);
  },

  async show_on_map(i, ctx) {
    const now = ctx.now ?? Date.now();
    const items: GeoItem[] = (i.items as { lat: number; lon: number; title: string; summary?: string }[]).map((p, n) => ({
      id: `ai:${now}:${n}`, layerId: 'ai-results', lat: p.lat, lon: p.lon, title: p.title, summary: p.summary, severity: 0 as Severity,
      fetchedAt: now, sourceId: 'ai', sourceName: 'GOTHAM AI',
    }));
    showOnMap(items, i.title ?? tr('Ergebnis von GOTHAM AI', 'GOTHAM AI result'));
    return ok({ shown: items.length }, [{ kind: 'map', label: `${items.length} Punkt(e) auf der Karte` }], false);
  },

  async open_public_webcam(i) {
    const cams = await import('@/modules/webcams/logic/catalog');
    const all = Object.values(cams.useCatalog.getState().groups).flat();
    let chosen = all;
    if (i.cameraId) {
      const cam = cams.cameraById(i.cameraId);
      if (!cam) throw new ToolFailure(`Keine Kamera mit der Kennung ${i.cameraId} im Verzeichnis.`, 'not_found');
      chosen = [cam];
    } else {
      const area = i.place ? await placeArea(i.place, i.radiusKm ?? 30, i.country) : null;
      if (i.place && !area) throw new ToolFailure(`Der Ort „${i.place}“ ist im lokalen Ortsverzeichnis nicht eindeutig zu finden.`, 'not_found');
      const list = cams.filterCameras(all, cams.useCatalog.getState().checks, { text: i.query, country: i.country, bbox: area?.bbox });
      // bekannte Ausfälle zuletzt, sonst nächstgelegene zuerst
      const dist = (c: { lat: number; lon: number }) => (area ? (c.lat - area.lat) ** 2 + ((c.lon - area.lon) * Math.cos((area.lat * Math.PI) / 180)) ** 2 : 0);
      chosen = [...list].sort((a, b) => Number(a.status === 'offline') - Number(b.status === 'offline') || dist(a) - dist(b));
    }
    if (!chosen.length) return ok({ opened: 0, cameras: [], note: 'Im Kameraverzeichnis gibt es dazu keine öffentliche Kamera.' }, [], false);
    const open = chosen.slice(0, i.limit ?? (i.cameraId ? 1 : 2));
    for (const c of open) openWindow('webcam', { cameraId: c.id }, { id: `geo:webcam:${c.id}` });
    return ok(
      { opened: open.length, available: chosen.length, cameras: open.map((c) => ({ id: c.id, name: clip(c.name, 120), city: c.city ?? null, country: c.country ?? null, operator: clip(c.operator, 80), kind: c.kind })) },
      open.map((c) => ({ kind: 'window' as const, label: `Kamera: ${c.name}`, ref: c.id })), false,
    );
  },

  async compare_documents(i, ctx) {
    const { compareDocuments } = await import('@/modules/documents/logic/diff');
    const [a, b] = await Promise.all([rpc('repo.get', { table: 'documents', id: i.documentIdA }), rpc('repo.get', { table: 'documents', id: i.documentIdB })]);
    if (!a) throw new ToolFailure(`Kein Dokument mit der Kennung ${i.documentIdA}.`, 'not_found');
    if (!b) throw new ToolFailure(`Kein Dokument mit der Kennung ${i.documentIdB}.`, 'not_found');
    const diff = await compareDocuments({ documentId: i.documentIdA, version: i.versionA }, { documentId: i.documentIdB, version: i.versionB }, ctx.signal);
    const changed = diff.blocks.filter((x) => x.type !== 'equal');
    const span = (s?: { page: number; start: number; end: number; text: string }) => (s ? { page: s.page, startChar: s.start, endChar: s.end, text: clip(s.text, 400) } : null);
    return ok({
      a: { documentId: a.id, title: clip(a.title, 200), version: i.versionA ?? a.current_version }, b: { documentId: b.id, title: clip(b.title, 200), version: i.versionB ?? b.current_version },
      stats: diff.stats, identical: changed.length === 0,
      changes: changed.slice(0, 40).map((x) => ({ type: x.type, a: span('before' in x ? x.before : undefined), b: span('after' in x ? x.after : undefined) })),
      truncated: changed.length > 40,
    });
  },

  async create_graph_view(i) {
    const ids = i.objectIds as string[];
    const rows = await rpc('repo.list', { table: 'entities', where: [['id', 'in', ids]], limit: ids.length });
    const found = new Set(rows.map((r) => r.id as string));
    const known = ids.filter((id) => found.has(id));
    if (!known.length) throw new ToolFailure('Keine der genannten Objektkennungen existiert.', 'not_found');
    bus.emit('graph:open', { entityIds: known, expand: i.expand ?? false, title: i.title });
    return ok({ opened: known.length, unknown: ids.filter((id) => !found.has(id)) }, [{ kind: 'graph', label: `Graph mit ${known.length} Objekt(en)` }], false);
  },

  async propose_relationship(i, ctx) {
    const [from, to] = await Promise.all([rpc('repo.get', { table: 'entities', id: i.fromId }), rpc('repo.get', { table: 'entities', id: i.toId })]);
    if (!from) throw new ToolFailure(`Kein Objekt mit der Kennung ${i.fromId}.`, 'not_found');
    if (!to) throw new ToolFailure(`Kein Objekt mit der Kennung ${i.toId}.`, 'not_found');
    // Fundstelle prüfen, bevor etwas geschrieben wird: ein Zitat, das nicht im Dokument steht, wird kein Beleg
    let location: ReturnType<typeof locateInDoc> = null;
    let evidenceNote = 'ohne Fundstelle';
    if (i.evidence) {
      const doc = await loadDocText(i.evidence.documentId);
      location = doc ? locateInDoc(doc, i.evidence.quote, { page: i.evidence.page }) : null;
      evidenceNote = location ? 'Fundstelle im Dokument geprüft' : 'Zitat steht nicht wörtlich im Dokument und wurde nicht als Beleg gespeichert';
    }
    const group = `ai-proposal-${crypto.randomUUID()}`;
    const rel = await rpc('repo.upsert', {
      table: 'relationships', actor: 'ai', group,
      row: { from_id: from.id, to_id: to.id, type: i.type, label: i.label ?? null, status: 'proposed', origin: 'ai', confidence: i.confidence ?? null, rationale: i.rationale },
    });
    if (location) {
      await rpc('repo.upsert', {
        table: 'evidence', actor: 'ai', group,
        row: { relationship_id: rel.id, document_id: location.documentId, version: location.version, page: location.page, start_char: location.startChar, end_char: location.endChar, quote: location.quote },
      });
    }
    // Prüfliste: dieselbe Beziehung als offener Vorschlag mit Fundstelle und Begründung (Entscheidung über `proposals.ts`)
    await rpc('repo.upsert', {
      table: 'ai_proposals', actor: 'ai',
      row: {
        kind: 'relationship', status: 'pending', case_id: ctx.caseId ?? null,
        document_id: location?.documentId ?? i.evidence?.documentId ?? null, page: location?.page ?? i.evidence?.page ?? null,
        quote: location?.quote ?? i.evidence?.quote ?? null, rationale: i.rationale,
        payload_json: {
          origin: 'tool', relationshipId: rel.id, fromId: from.id, toId: to.id, fromName: from.name, toName: to.name, type: i.type, label: i.label ?? null,
          confidence: i.confidence ?? null, verified: !!location,
          location: location ? { documentId: location.documentId, version: location.version, page: location.page, startChar: location.startChar, endChar: location.endChar, match: location.match } : null,
        },
      },
    });
    bus.emit('data:changed', { table: 'relationships', id: rel.id });
    bus.emit('data:changed', { table: 'ai_proposals' });
    return ok(
      { relationshipId: rel.id, status: 'proposed', note: `Als ungeprüfter Vorschlag gespeichert (${evidenceNote}). Der Nutzer entscheidet über die Übernahme.`, evidenceVerified: !!location },
      [{ kind: 'proposal', label: `Vorschlag: ${clip(from.name, 60)} → ${clip(to.name, 60)} (${i.type})`, ref: rel.id }], false,
    );
  },

  async generate_report(i) {
    const reports = await import('@/modules/reports/logic');
    if (!reports.REPORT_FORMATS.includes(i.format)) throw new ToolFailure(`Format ${i.format} wird nicht unterstützt.`, 'invalid');
    let model;
    try {
      model = await reports.buildReport(i.caseId, { includeProposed: i.includeProposed ?? false, includeAi: i.includeAi ?? false });
    } catch (e) {
      if (e instanceof reports.CaseNotFound) throw new ToolFailure(`Kein Fall mit der Kennung ${i.caseId}.`, 'not_found');
      throw e;
    }
    const saved = await reports.saveReport(model);
    const paths = await reports.exportReport(saved, i.format);
    const written = paths.filter((p): p is string => !!p).length;
    return ok(
      { reportId: (saved as { id?: string }).id ?? null, title: clip(model.title, 200), format: i.format, files: paths.length, written, note: written ? 'Bericht gespeichert und exportiert.' : 'Bericht gespeichert; die Datei konnte in dieser Umgebung nicht geschrieben werden.' },
      [{ kind: 'report', label: `Bericht (${i.format}): ${clip(model.title, 80)}` }], false,
    );
  },
};

/** Führt einen bereits validierten Aufruf aus. Wirft `ToolFailure` mit einer Meldung, die an das Modell zurückgehen darf. */
export async function executeTool(v: Extract<Validation, { ok: true }>, ctx: ToolContext = {}): Promise<ToolOutcome> {
  if (ctx.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return EXECUTORS[v.tool.name](v.input, ctx);
}
