/**
 * Abbildungen des Berichts als eigenständiges SVG ohne externe Bezüge (druckbar über `print_pdf`, das ohne Netz und Skripte
 * druckt). Beziehungsgraph über `toSvg` der Graph-Logik mit heller Druckfarbe, Vorschläge gestrichelt; Karte als schematische
 * Übersicht mit Ländergrenzen aus Natural Earth (lokal gebündelt, gemeinfrei). Alle Texte sind escaped.
 */
import { buildGraph, toSvg, type SvgTheme } from '@/modules/graph/logic';
import { escapeXml } from '@/modules/graph/logic/export';
import type { PlaceRow, ReportGraph } from './types';

/** Druckfarben aus der Palette von Abschnitt 04.1, auf hellem Grund lesbar */
export const PRINT_THEME: SvgTheme = {
  background: '#ffffff', text: '#14181c', muted: '#59636c', edge: '#6b757e', proposed: '#7c3aed',
  types: ['#1f6fd1', '#1d9a5f', '#c77d10', '#c0392b', '#3d4852', '#0f8f86', '#8a6d3b'],
};

/** Feste Anordnung im Kreis (bei vielen Objekten in Ringen), nach Typ und Name sortiert: gleicher Fall ergibt dieselbe Abbildung. */
function circleLayout(ids: { id: string; key: string }[]): Map<string, { x: number; y: number }> {
  const sorted = [...ids].sort((a, b) => a.key.localeCompare(b.key, 'de') || a.id.localeCompare(b.id));
  const out = new Map<string, { x: number; y: number }>();
  if (sorted.length === 1) { out.set(sorted[0].id, { x: 0, y: 0 }); return out; }
  const SPACING = 70;
  let ring = 0, i = 0;
  while (i < sorted.length) {
    const capacity = Math.max(8, 16 * (ring + 1));
    const count = Math.min(capacity, sorted.length - i);
    const radius = Math.max(SPACING * 1.5, (SPACING * Math.max(count, 6)) / (2 * Math.PI)) + ring * SPACING * 1.6;
    for (let k = 0; k < count; k++, i++) {
      const angle = (2 * Math.PI * k) / count - Math.PI / 2 + ring * 0.3;
      out.set(sorted[i].id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    }
    ring++;
  }
  return out;
}

/** SVG des Beziehungsgraphen ohne XML-Kopf (zum Einbetten in HTML); leer ohne Objekte */
export function graphSvg(g: ReportGraph, title: string, at: number): string {
  if (!g.nodes.length) return '';
  const graph = buildGraph({ nodes: g.nodes, edges: g.edges, truncated: g.truncated });
  const pos = circleLayout(g.nodes.map((n) => ({ id: n.id, key: `${n.type}\n${n.name}` })));
  graph.updateEachNodeAttributes((id, a) => ({ ...a, ...(pos.get(id) ?? { x: 0, y: 0 }) }));
  return stripProlog(toSvg(graph, { title, at, theme: PRINT_THEME }));
}

export const stripProlog = (svg: string) => svg.replace(/^<\?xml[^>]*\?>\s*/, '');

/* ── Karte ────────────────────────────────────────────────────────────── */
type Ring = [number, number][];
interface Land { name: string; rings: Ring[] }
let landCache: Promise<Land[] | null> | null = null;

/** Ländergrenzen (Natural Earth 110m) aus der Karten-Logik; null, wenn sie nicht ladbar sind (dann nur Punkte) */
async function land(): Promise<Land[] | null> {
  landCache ??= import('@/modules/map/logic/localdata').then(async ({ loadLand }) => {
    const data = await loadLand('110m');
    return data.land.features.flatMap((f): Land[] => {
      const geom = f.geometry;
      if (!geom) return [];
      const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
      return [{ name: String(f.properties?.name ?? ''), rings: polys.flatMap((p) => p as Ring[]) }];
    });
  }).catch((e: unknown) => {
    console.error('Ländergrenzen für die Berichtskarte nicht geladen', e);
    landCache = null;
    return null;
  });
  return landCache;
}

const KIND_COLOR: Record<PlaceRow['kind'], string> = { location: '#1f6fd1', entity: '#1d9a5f', event: '#c0392b', article: '#c77d10' };
export const KIND_NAME: Record<PlaceRow['kind'], string> = { location: 'Ort der Akte', entity: 'Objekt', event: 'Ereignis', article: 'Meldung' };

/**
 * Schematische Übersichtskarte der Orte (Nummern wie in der Ortstabelle). Mittabstandstreue Plattkarte mit Breitenkorrektur;
 * gedacht als Orientierung, nicht als Kartenausschnitt der App.
 */
export async function mapSvg(places: PlaceRow[], opts: { width?: number } = {}): Promise<string> {
  if (!places.length) return '';
  const width = opts.width ?? 680;
  let w = Math.min(...places.map((p) => p.lon)), e = Math.max(...places.map((p) => p.lon));
  let s = Math.min(...places.map((p) => p.lat)), n = Math.max(...places.map((p) => p.lat));
  // Mindestausschnitt 2° und 20 % Rand, damit Einzelorte Umgebung zeigen
  const padLon = Math.max(1, (e - w) * 0.2), padLat = Math.max(1, (n - s) * 0.2);
  w = Math.max(-180, w - padLon); e = Math.min(180, e + padLon); s = Math.max(-85, s - padLat); n = Math.min(85, n + padLat);
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const spanX = (e - w) * k, spanY = n - s;
  const height = Math.round(Math.min(460, Math.max(220, (width * spanY) / spanX)));
  const scale = Math.min(width / spanX, height / spanY);
  const ox = (width - spanX * scale) / 2, oy = (height - spanY * scale) / 2;
  const px = (lon: number) => ox + (lon - w) * k * scale;
  const py = (lat: number) => oy + (n - lat) * scale;
  const f = (v: number) => String(Math.round(v * 10) / 10);

  const countries = await land();
  const shapes: string[] = [];
  for (const c of countries ?? []) {
    for (const ring of c.rings) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [lon, lat] of ring) { x0 = Math.min(x0, lon); x1 = Math.max(x1, lon); y0 = Math.min(y0, lat); y1 = Math.max(y1, lat); }
      if (x1 < w || x0 > e || y1 < s || y0 > n) continue;
      shapes.push(`<path d="M${ring.map(([lon, lat]) => `${f(px(lon))} ${f(py(lat))}`).join('L')}Z"><title>${escapeXml(c.name)}</title></path>`);
    }
  }
  // Gradnetz in runden Schritten
  const step = [0.25, 0.5, 1, 2, 5, 10, 20, 30].find((v) => (e - w) / v <= 8) ?? 30;
  const grid: string[] = [];
  for (let lon = Math.ceil(w / step) * step; lon <= e; lon += step) grid.push(`<path d="M${f(px(lon))} 0V${height}"/><text x="${f(px(lon) + 2)}" y="${height - 3}">${fmtDeg(lon, 'E', 'W')}</text>`);
  for (let lat = Math.ceil(s / step) * step; lat <= n; lat += step) grid.push(`<path d="M0 ${f(py(lat))}H${width}"/><text x="2" y="${f(py(lat) - 2)}">${fmtDeg(lat, 'N', 'S')}</text>`);

  const marks = places.map((p, i) => `<g class="pt"><circle cx="${f(px(p.lon))}" cy="${f(py(p.lat))}" r="4.5" fill="${KIND_COLOR[p.kind]}"/>`
    + `<text x="${f(px(p.lon) + 6)}" y="${f(py(p.lat) - 5)}">${i + 1}</text><title>${escapeXml(`${i + 1}: ${p.name} (${KIND_NAME[p.kind]})`)}</title></g>`);
  const legend = (Object.keys(KIND_COLOR) as PlaceRow['kind'][]).filter((kind) => places.some((p) => p.kind === kind))
    .map((kind, i) => `<g transform="translate(${8 + i * 120} 12)"><circle r="4.5" cx="5" cy="0" fill="${KIND_COLOR[kind]}"/><text x="14" y="4">${KIND_NAME[kind]}</text></g>`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Segoe UI', Arial, sans-serif" font-size="10" role="img">`,
    `<title>Schematische Karte der Orte</title>`,
    `<style>.land path{fill:#eef1f3;stroke:#a9b3bc;stroke-width:0.6}.grid path{stroke:#d5dbe0;stroke-width:0.5;fill:none}.grid text{fill:#8a949c;font-size:8px}.pt text{fill:#14181c;font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:2.5px}.lg text{fill:#3d4852}</style>`,
    `<rect width="${width}" height="${height}" fill="#f8fafb"/>`,
    `<g class="land">${shapes.join('')}</g>`,
    `<g class="grid">${grid.join('')}</g>`,
    `<g class="pts">${marks.join('')}</g>`,
    `<g class="lg">${legend.join('')}</g>`,
    `<text x="${width - 4}" y="${height - 4}" text-anchor="end" fill="#8a949c" font-size="8">${countries ? 'Grenzen: Natural Earth' : 'Ländergrenzen nicht verfügbar'}</text>`,
    '</svg>',
  ].join('');
}

const fmtDeg = (v: number, pos: string, neg: string) => `${Math.abs(Math.round(v * 100) / 100)}°${v >= 0 ? pos : neg}`;
