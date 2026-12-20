/**
 * Kartenebenen „Intelligence Hotspots“ (Anforderung 07.1 und 25): auswählbare Regionen und eine transparente Heatmap,
 * berechnet aus lokal gespeicherten Meldungen und amtlichen Warnungen (`computeHotspots`). Keine eigenen Abrufe.
 *
 * - Regionen: Gebiete von 0,5° als Fläche, Länder mit ihrem Umriss (Natural Earth, lokal gebündelt). Länder ohne Umriss werden
 *   nicht gezeichnet (kein Punkt am Landesmittelpunkt); sie bleiben in der Liste der Oberfläche. Die Farbe zeigt die
 *   Medienaufmerksamkeit; die Gefahrenlage steht getrennt in `props.hazard` (Flächen nur wegen einer Warnung: Kategorie
 *   `hazard-only`). Die amtlichen Warnungen selbst zeigen die Ebenen DWD, NINA, GDACS und USGS.
 * - Heatmap: nur Meldungsgruppen mit Ort auf Stadtebene aus hervorgehobenen Gebieten; Länderangaben erscheinen nie als Punkt.
 */
import type { Bi, GeoItem, LayerContext, LayerDef, Severity } from '@/core/types';
import { computeHotspots, type Hotspot, type HotspotResult } from '@/modules/hotspots/logic';
import { ATTENTION_LABEL, HAZARD_LABEL } from '@/modules/hotspots/logic/types';

const SOURCE_ID = 'gotham-hotspots';
const SOURCE_NAME = 'GOTHAM (abgeleitet aus gespeicherten Meldungen)';
const LEVEL_SEVERITY: Record<Hotspot['attention']['level'], Severity> = { low: 1, elevated: 2, high: 3, very_high: 4 };
const LEVEL_COLOR: Record<Hotspot['attention']['level'], string> = { low: 'var(--sev-1)', elevated: 'var(--sev-2)', high: 'var(--sev-3)', very_high: 'var(--sev-4)' };

/* ── eine Berechnung für beide Ebenen ─────────────────────────────────── */
const CACHE_MS = 60_000;
let cached: { key: string; at: number; result: Promise<HotspotResult> } | null = null;
function hotspotsFor(ctx: LayerContext): Promise<HotspotResult> {
  // auf Minuten gerundet, damit Regionen- und Heatmap-Ebene dieselbe Rechnung teilen
  const key = `${Math.floor(ctx.from / 60_000)}:${Math.floor(ctx.to / 60_000)}`;
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.result;
  const result = computeHotspots({ from: ctx.from, to: ctx.to });
  cached = { key, at: Date.now(), result };
  result.catch(() => { if (cached?.result === result) cached = null; });
  return result;
}

/* ── Länderumrisse ────────────────────────────────────────────────────── */
let outlines: Promise<Map<string, GeoJSON.MultiPolygon>> | null = null;
function countryOutlines(): Promise<Map<string, GeoJSON.MultiPolygon>> {
  outlines ??= import('@/modules/map/logic/localdata').then(async ({ loadLand }) => {
    const land = await loadLand('110m');
    const out = new Map<string, GeoJSON.MultiPolygon>();
    for (const f of land.land.features) {
      const iso2 = String(f.properties?.iso2 ?? '');
      if (!iso2 || !f.geometry) continue;
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      const prev = out.get(iso2);
      out.set(iso2, { type: 'MultiPolygon', coordinates: [...(prev?.coordinates ?? []), ...polys] });
    }
    return out;
  }).catch((e: unknown) => {
    outlines = null;
    console.error('Länderumrisse für Hotspots nicht geladen', e);
    return new Map();
  });
  return outlines;
}

const cellPolygon = (h: Hotspot): GeoJSON.Polygon | undefined => {
  if (!h.bbox) return undefined;
  const [w, s, e, n] = h.bbox;
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
};

export function regionItem(h: Hotspot, generatedAt: number, geometry: GeoJSON.Geometry): GeoItem {
  const hazardOnly = h.counts.stories < 2 || h.counts.independentSources < 2;
  const unusual = h.attention.unusual == null ? 'Baseline noch nicht belastbar' : h.attention.unusual ? 'ungewöhnlich hoch' : 'im üblichen Rahmen';
  return {
    id: `hotspot:${h.id}`, layerId: 'intel-hotspots', lat: h.lat, lon: h.lon, geometry, title: h.label,
    summary: `Medienaufmerksamkeit: ${ATTENTION_LABEL[h.attention.level].de} (${Math.round(h.attention.score)}/100, ${unusual}) · Gefahrenlage: ${HAZARD_LABEL[h.hazard.level].de}${h.hazard.items.length ? ` (${h.hazard.items.length})` : ''}`,
    severity: hazardOnly ? 1 : LEVEL_SEVERITY[h.attention.level], color: hazardOnly ? 'var(--info)' : LEVEL_COLOR[h.attention.level],
    category: hazardOnly ? 'hazard-only' : h.kind, country: h.country ?? undefined, value: h.attention.score, unit: '/100',
    fetchedAt: generatedAt, sourceId: SOURCE_ID, sourceName: SOURCE_NAME,
    props: {
      hotspotId: h.id, precision: h.kind === 'country' ? 'country' : 'city',
      attention: { score: h.attention.score, level: h.attention.level, unusual: h.attention.unusual, complete: h.attention.complete },
      hazard: { score: h.hazard.score, level: h.hazard.level, items: h.hazard.items.slice(0, 5) },
      factors: h.attention.factors.map((f) => ({ id: f.id, label: f.label.de, contribution: f.contribution, note: f.note })),
      counts: h.counts, baseline: h.baseline.status,
      stories: h.stories.slice(0, 10).map((s) => ({ title: s.title, publisher: s.publisher, url: s.url, publishedAt: s.publishedAt, independent: s.independent })),
      explanation: h.explanation,
    },
  };
}

export function heatItems(result: HotspotResult): GeoItem[] {
  const out: GeoItem[] = [];
  for (const h of result.hotspots) {
    if (h.kind !== 'area' || h.counts.stories < 2) continue;
    for (const s of h.stories) {
      if (s.precision !== 'city' || s.lat == null || s.lon == null) continue;
      out.push({
        id: `hotspot-heat:${h.id}:${s.clusterId}`, layerId: 'intel-hotspots-heat', lat: s.lat, lon: s.lon, title: s.title,
        // Gewicht nach unabhängigen Quellen, nicht nach Zahl der Übernahmen
        value: 1 + Math.log2(Math.max(1, s.independent)), publishedAt: s.publishedAt ?? undefined, fetchedAt: s.fetchedAt, url: s.url,
        sourceId: SOURCE_ID, sourceName: s.publisher, props: { hotspotId: h.id, independent: s.independent, articles: s.articles },
      });
    }
  }
  return out;
}

const COVERAGE: Bi = {
  de: 'Weltweit, soweit die gespeicherten Feeds berichten; Gebiete nur aus Meldungen mit Ort im Titel, Länder aus Länderangaben. Ab 7 Tagen eigener Historie mit Vergleich zum üblichen Aufkommen.',
  en: 'Worldwide as far as the stored feeds report; areas only from articles with a place in the headline, countries from country mentions. Compared with usual volume once 7 days of own history exist.',
};
const base = {
  // timeFiltered: Wechsel des Zeitraums berechnet neu; Regionen tragen die Berechnungszeit und bleiben damit im Fenster
  category: 'geopolitics', sourceIds: [] as string[], refreshSec: 300, coverage: COVERAGE, quality: 'derived', timeFiltered: true,
  attribution: 'Abgeleitet aus gespeicherten Meldungen und amtlichen Warnungen · Grenzen: Natural Earth',
} as const;

export default [
  {
    ...base, id: 'intel-hotspots', de: 'Intelligence Hotspots', en: 'Intelligence hotspots', order: 2.5, render: 'area', icon: 'ring',
    color: 'var(--sev-3)', label: true, cluster: false, relatedTo: ['intel-hotspots-heat'],
    description: {
      de: 'Regionen mit ungewöhnlich hoher Nachrichtenaktivität im gewählten Zeitraum. Farbe = Medienaufmerksamkeit (unabhängige Quellen, Veränderung zur Baseline, Aktualität, Ortsgenauigkeit, Thema); die Gefahrenlage aus amtlichen Warnungen steht getrennt im Objektfenster. Medienaufmerksamkeit ist keine Gefahrenbewertung.',
      en: 'Regions with unusually high news activity in the selected period. Colour = media attention (independent sources, change vs. baseline, recency, location precision, topic); the hazard level from official warnings is shown separately in the object window. Media attention is not a hazard assessment.',
    },
    load: async (ctx) => {
      const [result, shapes] = await Promise.all([hotspotsFor(ctx), countryOutlines()]);
      return result.hotspots.flatMap((h) => {
        const geometry = h.kind === 'area' ? cellPolygon(h) : h.country ? shapes.get(h.country) : undefined;
        // Länder ohne Umriss nicht als Punkt zeichnen
        return geometry && Number.isFinite(h.lat) && Number.isFinite(h.lon) ? [regionItem(h, result.generatedAt, geometry)] : [];
      });
    },
  },
  {
    ...base, id: 'intel-hotspots-heat', de: 'Intelligence Hotspots (Heatmap)', en: 'Intelligence hotspots (heatmap)', order: 2.6, render: 'heat', icon: 'dot',
    color: 'var(--sev-3)', relatedTo: ['intel-hotspots'],
    description: {
      de: 'Transparente Heatmap der Meldungsgruppen mit Ortsangabe in hervorgehobenen Gebieten, gewichtet nach unabhängigen Quellen. Meldungen, die nur ein Land nennen, sind nicht enthalten.',
      en: 'Transparent heatmap of article groups with a place in highlighted areas, weighted by independent sources. Articles naming only a country are not included.',
    },
    load: async (ctx) => heatItems(await hotspotsFor(ctx)),
  },
] satisfies LayerDef[] as LayerDef[];
