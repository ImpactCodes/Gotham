import { fmtDateTime } from '@/core/format';
import { bi, tr } from '@/core/i18n';
import { objectTypeLabel, type EdgeAttrs, type GothamGraph, type NodeAttrs, type Visibility } from './model';

export interface ExportOptions {
  /** Standard: alles außer ausgeblendeten Knoten */
  visible?: Visibility;
  title?: string;
  /** Zeitpunkt des Exports, steht in der Datei */
  at?: number;
}

/** Sortierter Ausschnitt; gleiche Ansicht ergibt dieselbe Datei. */
function select(graph: GothamGraph, visible?: Visibility) {
  const nodes = graph.filterNodes((id, a) => (visible ? visible.nodes.has(id) : !a.hidden)).sort();
  const known = new Set(nodes);
  const edges = graph.filterEdges((id, _, s, t) => known.has(s) && known.has(t) && (!visible || visible.edges.has(id))).sort();
  return { nodes, edges };
}

/** In XML 1.0 verbotene Zeichen: Steuerzeichen, U+FFFE/U+FFFF und einzelne Ersatzzeichen */
const INVALID_XML = /[^\t\n\r\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu;
const ENTITIES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;',
};
export const escapeXml = (text: string) => text.replace(INVALID_XML, '�').replace(/[&<>"'\t\n\r]/g, (c) => ENTITIES[c]);

/* ── GraphML ──────────────────────────────────────────────────────────── */
type AttrType = 'string' | 'double' | 'boolean';
type Value = string | number | boolean | null | undefined;
interface Field<A> { name: string; type: AttrType; read: (a: A, id: string) => Value }

const iso = (t: number | null) => (t == null || Number.isNaN(new Date(t).getTime()) ? null : new Date(t).toISOString());

const NODE_FIELDS: Field<NodeAttrs>[] = [
  { name: 'id', type: 'string', read: (_, id) => id },
  { name: 'label', type: 'string', read: (a) => a.label },
  { name: 'type', type: 'string', read: (a) => a.entityType },
  { name: 'description', type: 'string', read: (a) => a.row.description },
  { name: 'country', type: 'string', read: (a) => a.country },
  { name: 'lat', type: 'double', read: (a) => a.lat },
  { name: 'lon', type: 'double', read: (a) => a.lon },
  { name: 'origin', type: 'string', read: (a) => a.origin },
  { name: 'x', type: 'double', read: (a) => a.x },
  { name: 'y', type: 'double', read: (a) => a.y },
  { name: 'fixed', type: 'boolean', read: (a) => a.fixed },
];
const EDGE_FIELDS: Field<EdgeAttrs>[] = [
  { name: 'id', type: 'string', read: (_, id) => id },
  { name: 'label', type: 'string', read: (a) => a.label },
  { name: 'type', type: 'string', read: (a) => a.relType },
  { name: 'status', type: 'string', read: (a) => a.status },
  { name: 'unconfirmed', type: 'boolean', read: (a) => a.proposed },
  { name: 'confidence', type: 'double', read: (a) => a.confidence },
  { name: 'valid_from', type: 'string', read: (a) => iso(a.validFrom) },
  { name: 'valid_to', type: 'string', read: (a) => iso(a.validTo) },
  { name: 'origin', type: 'string', read: (a) => a.origin },
  { name: 'rationale', type: 'string', read: (a) => a.rationale },
];

/** Kennungen müssen in GraphML xs:NMTOKEN sein. Die echte Kennung steht zusätzlich im Feld `id`. */
function tokens(ids: string[]): Map<string, string> {
  const used = new Set<string>();
  return new Map(ids.map((id) => {
    const base = id.replace(/[^A-Za-z0-9._:-]/g, '_') || '_';
    let token = base;
    for (let i = 2; used.has(token); i++) token = `${base}.${i}`;
    used.add(token);
    return [id, token];
  }));
}

export function toGraphML(graph: GothamGraph, opts: ExportOptions = {}): string {
  const { nodes, edges } = select(graph, opts.visible);
  const nodeToken = tokens(nodes);
  const edgeToken = tokens(edges);
  const keys = (prefix: string, target: string, fields: Field<any>[]) =>
    fields.map((f) => `  <key id="${prefix}_${f.name}" for="${target}" attr.name="${f.name}" attr.type="${f.type}"/>`);
  const data = <A>(prefix: string, fields: Field<A>[], a: A, id: string) => fields.flatMap((f) => {
    const v = f.read(a, id);
    return v == null || v === '' ? [] : [`      <data key="${prefix}_${f.name}">${escapeXml(String(v))}</data>`];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'
      + ' xsi:schemaLocation="http://graphml.graphdrawing.org/xmlns http://graphml.graphdrawing.org/xmlns/1.0/graphml.xsd">',
    ...(opts.title ? [`  <desc>${escapeXml(opts.title)}</desc>`] : []),
    ...keys('n', 'node', NODE_FIELDS),
    ...keys('e', 'edge', EDGE_FIELDS),
    '  <graph id="G" edgedefault="directed">',
    ...nodes.flatMap((id) => [
      `    <node id="${escapeXml(nodeToken.get(id)!)}">`, ...data('n', NODE_FIELDS, graph.getNodeAttributes(id), id), '    </node>',
    ]),
    ...edges.flatMap((id) => [
      `    <edge id="${escapeXml(edgeToken.get(id)!)}" source="${escapeXml(nodeToken.get(graph.source(id))!)}" target="${escapeXml(nodeToken.get(graph.target(id))!)}">`,
      ...data('e', EDGE_FIELDS, graph.getEdgeAttributes(id), id), '    </edge>',
    ]),
    '  </graph>', '</graphml>', '',
  ].join('\n');
}

/* ── JSON ─────────────────────────────────────────────────────────────── */
export function toGraphJson(graph: GothamGraph, opts: ExportOptions = {}): string {
  const { nodes, edges } = select(graph, opts.visible);
  return JSON.stringify({
    format: 'gotham-graph', version: 1, title: opts.title ?? null, exportedAt: new Date(opts.at ?? Date.now()).toISOString(),
    truncated: graph.getAttribute('truncated'),
    nodes: nodes.map((id) => {
      const { label, entityType, country, lat, lon, origin, x, y, fixed, row } = graph.getNodeAttributes(id);
      return {
        id, label, type: entityType, description: row.description ?? null, aliases: row.aliases_json ?? [], externalIds: row.external_ids_json ?? {},
        country, lat, lon, origin, x, y, fixed,
      };
    }),
    edges: edges.map((id) => {
      const { label, relType, status, proposed, confidence, validFrom, validTo, origin, rationale } = graph.getEdgeAttributes(id);
      return {
        id, source: graph.source(id), target: graph.target(id), label, type: relType, status, unconfirmed: proposed, confidence,
        validFrom: iso(validFrom), validTo: iso(validTo), origin, rationale,
      };
    }),
  }, null, 2);
}

/* ── SVG ──────────────────────────────────────────────────────────────── */
/** Feste Farben, weil eine eigenständige Datei keine CSS-Variablen der App auflösen kann (Palette aus Abschnitt 04.1). */
export interface SvgTheme {
  background: string; text: string; muted: string; edge: string; proposed: string;
  types: string[];
  /** Farbe je Objekttyp, geht vor `types` */
  typeColors?: Record<string, string>;
}
export const DEFAULT_SVG_THEME: SvgTheme = {
  background: '#090B0D', text: '#E8EDF1', muted: '#929DA7', edge: '#929DA7', proposed: '#A78BFA',
  types: ['#479DFF', '#4DDB98', '#F2A93B', '#EF4444', '#E8EDF1', '#40F58B', '#929DA7'],
};

export function toSvg(graph: GothamGraph, opts: ExportOptions & { theme?: Partial<SvgTheme> } = {}): string {
  const theme = { ...DEFAULT_SVG_THEME, ...opts.theme };
  const { nodes, edges } = select(graph, opts.visible);
  const at = nodes.map((id) => graph.getNodeAttributes(id));
  const types = [...new Set(at.map((a) => a.entityType))].sort();
  const color = new Map(types.map((t, i) => [t, theme.typeColors?.[t] ?? theme.types[i % theme.types.length]]));

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of at) { x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); }
  if (!at.length) x0 = y0 = x1 = y1 = 0;
  const long = Math.min(8000, Math.max(900, Math.sqrt(nodes.length) * 90));
  // Kopf und Legende wachsen mit, sonst sind sie bei großen Graphen unlesbar
  const ui = Math.max(1, long / 1400);
  const margin = 60, header = 56 * ui, legendWidth = 280 * ui;
  const scale = long / Math.max(x1 - x0, y1 - y0, 1);
  const plotWidth = Math.max(400, (x1 - x0) * scale);
  const legendRows = types.length + 2;
  const height = Math.round(header + margin * 2 + Math.max((y1 - y0) * scale, legendRows * 22 * ui));
  const width = Math.round(margin * 2 + plotWidth + legendWidth);
  const n = (v: number) => String(Math.round(v * 10) / 10);
  // Bildschirm-y zeigt nach unten, im Graphen (Sigma) nach oben
  const px = (a: NodeAttrs) => margin + (a.x - x0) * scale;
  const py = (a: NodeAttrs) => header + margin + (y1 - a.y) * scale;

  const parallel = new Map<string, number>();
  const lines = edges.map((id) => {
    const e = graph.getEdgeAttributes(id);
    const [source, target] = graph.extremities(id);
    const s = graph.getNodeAttributes(source);
    const t = graph.getNodeAttributes(target);
    const pair = source < target ? `${source}\n${target}` : `${target}\n${source}`;
    const k = parallel.get(pair) ?? 0;
    parallel.set(pair, k + 1);
    const cls = e.proposed ? 'e p' : 'e';
    const tip = `<title>${escapeXml(`${s.label} – ${e.label || e.relType} – ${t.label}${e.proposed ? ` (${tr('unbestätigt', 'unconfirmed')})` : ''}`)}</title>`;
    const sx = px(s), sy = py(s), tx = px(t), ty = py(t);
    if (source === target) {
      const r = s.size + 8 + k * 5;
      return `<path class="${cls}" d="M${n(sx)} ${n(sy)}c${n(-r * 2)} ${n(-r * 2)} ${n(r * 2)} ${n(-r * 2)} 0 0">${tip}</path>`;
    }
    const len = Math.hypot(tx - sx, ty - sy) || 1;
    const ux = (tx - sx) / len, uy = (ty - sy) / len;
    const ex = tx - ux * (t.size + 2), ey = ty - uy * (t.size + 2);
    // Mehrere Beziehungen desselben Paars fächern auf; die Seite hängt nicht von der Kantenrichtung ab
    const bend = Math.ceil(k / 2) * 14 * (k % 2 ? 1 : -1) * (source < target ? 1 : -1);
    const path = bend ? `Q${n((sx + tx) / 2 - uy * bend * 2)} ${n((sy + ty) / 2 + ux * bend * 2)} ${n(ex)} ${n(ey)}` : `L${n(ex)} ${n(ey)}`;
    return `<path class="${cls}" marker-end="url(#${e.proposed ? 'ap' : 'a'})" d="M${n(sx)} ${n(sy)}${path}">${tip}</path>`;
  });

  // Bei großen Graphen nur die am stärksten vernetzten Knoten beschriften; alle Namen stehen im <title>
  const labelled = new Set([...nodes].sort((a, b) => graph.degree(b) - graph.degree(a) || (a < b ? -1 : 1)).slice(0, 250));
  const circles = nodes.map((id, i) =>
    `<circle cx="${n(px(at[i]))}" cy="${n(py(at[i]))}" r="${n(at[i].size)}" fill="${escapeXml(color.get(at[i].entityType)!)}"><title>${escapeXml(at[i].label)}</title></circle>`);
  const labels = nodes.flatMap((id, i) =>
    (labelled.has(id) ? [`<text class="l" x="${n(px(at[i]))}" y="${n(py(at[i]) + at[i].size + 12)}">${escapeXml(clip(at[i].label))}</text>`] : []));

  const proposed = edges.filter((id) => graph.getEdgeAttribute(id, 'proposed')).length;
  const row = (i: number) => i * 22;
  const entry = (i: number, symbol: string, text: string) => `${symbol}<text x="34" y="${row(i) + 4}">${escapeXml(text)}</text>`;
  const legend = [
    ...types.map((t, i) => entry(i, `<circle cx="12" cy="${row(i)}" r="6" fill="${escapeXml(color.get(t)!)}"/>`, bi(objectTypeLabel(t)))),
    entry(types.length, `<path class="e" d="M0 ${row(types.length)}h26"/>`, `${tr('Bestätigte Beziehung', 'Confirmed relationship')} (${edges.length - proposed})`),
    entry(types.length + 1, `<path class="e p" d="M0 ${row(types.length + 1)}h26"/>`, `${tr('Unbestätigter Vorschlag', 'Unconfirmed proposal')} (${proposed})`),
  ];
  const count = `${nodes.length} ${tr('Objekte', 'objects')}, ${edges.length} ${tr('Beziehungen', 'relationships')}`;
  const cut = graph.getAttribute('truncated') ? ` · ${tr('Ergebnis gekürzt', 'Result truncated')}` : '';
  const title = opts.title || tr('Beziehungsgraph', 'Relationship graph');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, 'Segoe UI', sans-serif" font-size="12">`,
    `<title>${escapeXml(title)}</title>`,
    `<style>.e{fill:none;stroke:${theme.edge};stroke-width:1.2}.p{stroke:${theme.proposed};stroke-dasharray:6 4}text{fill:${theme.text}}.l{font-size:11px;text-anchor:middle;paint-order:stroke;stroke:${theme.background};stroke-width:3px}.m{fill:${theme.muted}}</style>`,
    `<defs>${[['a', theme.edge], ['ap', theme.proposed]].map(([id, fill]) =>
      `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="${fill}"/></marker>`).join('')}</defs>`,
    `<rect width="${width}" height="${height}" fill="${theme.background}"/>`,
    `<g transform="translate(${margin} 0) scale(${n(ui)})"><text y="30" font-size="16" font-weight="600">${escapeXml(title)}</text>`,
    `<text class="m" y="48">${escapeXml(`${count}${cut} · ${fmtDateTime(opts.at ?? Date.now())}`)}</text></g>`,
    `<g id="edges">${lines.join('\n')}</g>`, `<g id="nodes">${circles.join('\n')}</g>`, `<g id="labels">${labels.join('\n')}</g>`,
    `<g id="legend" transform="translate(${Math.round(width - legendWidth + 10)} ${Math.round(header + margin)}) scale(${n(ui)})">${legend.join('\n')}</g>`,
    '</svg>', '',
  ].join('\n');
}

const clip = (s: string) => {
  const chars = [...s];
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : s;
};
