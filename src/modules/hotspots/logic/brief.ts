/**
 * Faktenblatt eines Hotspots für GOTHAM AI („welche Meldungen und Faktoren zu einer Hervorhebung geführt haben“): nur
 * berechnete Werte und Quellen, kein Fließtext. Medienaufmerksamkeit und Gefahrenlage stehen getrennt.
 */
import type { Hotspot, HotspotResult } from './types';
import { ATTENTION_LABEL, HAZARD_LABEL } from './types';

export interface HotspotBrief {
  region: { id: string; label: string; kind: 'country' | 'area'; country: string | null; bbox: Hotspot['bbox'] };
  mediaAttention: { score: number; level: string; unusual: boolean | null; factors: { factor: string; raw: number | null; contribution: number; weight: number; note: string }[] };
  hazard: { score: number; level: string; warnings: { title: string; source: string; severity: number; basis: string; at: string | null }[] };
  baseline: Hotspot['baseline'];
  stories: { title: string; publisher: string; url: string; publishedAt: string | null; articles: number; independent: number; precision: string }[];
  caveats: string[];
}

const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());

export function hotspotBrief(h: Hotspot, result?: Pick<HotspotResult, 'baseline' | 'totals' | 'range'>): HotspotBrief {
  const caveats = [
    'Medienaufmerksamkeit misst Berichterstattung in den gespeicherten Feeds, nicht die tatsächliche Lage.',
    'Gefahrenlage stammt nur aus amtlichen Warnungen (und gegebenenfalls UCDP-Forschungsdaten, zeitversetzt).',
  ];
  if (!h.attention.complete) caveats.push('Baseline noch nicht belastbar: Die Veränderung gegenüber dem üblichen Aufkommen ist nicht bewertet.');
  if (h.baseline.sparse) caveats.push('Wenige Vergleichsmeldungen in der Baseline: Verhältnis unsicher.');
  if (result && result.totals.unlocated) caveats.push(`${result.totals.unlocated} Meldungen im Zeitraum ohne erkennbaren Ort sind keiner Region zugeordnet.`);
  return {
    region: { id: h.id, label: h.label, kind: h.kind, country: h.country, bbox: h.bbox },
    mediaAttention: {
      score: h.attention.score, level: ATTENTION_LABEL[h.attention.level].de, unusual: h.attention.unusual,
      factors: h.attention.factors.map((f) => ({ factor: f.label.de, raw: f.raw, contribution: f.contribution, weight: f.weight, note: f.note })),
    },
    hazard: {
      score: h.hazard.score, level: HAZARD_LABEL[h.hazard.level].de,
      warnings: h.hazard.items.map((w) => ({ title: w.title, source: w.source, severity: w.severity, basis: w.basis === 'official' ? 'amtlich' : 'Forschungsdaten', at: iso(w.at) })),
    },
    baseline: h.baseline,
    stories: h.stories.map((s) => ({ title: s.title, publisher: s.publisher, url: s.url, publishedAt: iso(s.publishedAt), articles: s.articles, independent: s.independent, precision: s.precision === 'city' ? 'Stadt' : 'nur Land' })),
    caveats,
  };
}

/** Begründung in Sätzen, wie sie die Oberfläche zeigt */
export const explainHotspot = (h: Hotspot): string[] => h.explanation;
