/**
 * Quellenfilter einer Watchlist (`sources`). Einträge derselben Art sind Alternativen, verschiedene Arten gelten zusammen.
 * Nennt der Filter nur Merkmale einer Art von Daten (etwa nur `layer:`), gilt er nur für diese Art: `layer:dwd-warnings`
 * heißt „nur DWD-Warnungen“, nicht „DWD-Warnungen und alle Meldungen“.
 */
import type { Row } from '@/core/contracts';
import { foldText } from '@/modules/news/logic/normalize';
import type { ArticleRow, NewsFeed } from '@/modules/news/logic/types';

export interface SourceFilter {
  raw: string[];
  kinds: Set<'news' | 'events'>;
  feeds: Set<string>;
  sources: Set<string>;
  publishers: Set<string>;
  layers: Set<string>;
  categories: Set<string>;
  minSeverity: number | null;
  /** nicht lesbare Einträge */
  invalid: string[];
}

export function parseSources(list: readonly string[]): SourceFilter {
  const f: SourceFilter = { raw: [...list], kinds: new Set(), feeds: new Set(), sources: new Set(), publishers: new Set(), layers: new Set(), categories: new Set(), minSeverity: null, invalid: [] };
  let newsOnly = false, eventsOnly = false;
  for (const entry of list) {
    const m = /^\s*([a-z]+)\s*:\s*(.+?)\s*$/i.exec(entry);
    if (!m) { if (entry.trim()) f.invalid.push(entry); continue; }
    const [, type, value] = m;
    switch (type.toLowerCase()) {
      case 'kind': if (value === 'news' || value === 'events') f.kinds.add(value); else f.invalid.push(entry); break;
      case 'feed': f.feeds.add(value); newsOnly = true; break;
      case 'publisher': f.publishers.add(foldText(value)); newsOnly = true; break;
      case 'source': f.sources.add(value); break;
      case 'category': f.categories.add(value); break;
      case 'layer': f.layers.add(value); eventsOnly = true; break;
      case 'severity': {
        const n = Number(value);
        if (Number.isInteger(n) && n >= 0 && n <= 4) { f.minSeverity = n; eventsOnly = true; } else f.invalid.push(entry);
        break;
      }
      default: f.invalid.push(entry);
    }
  }
  // Ohne `kind:` gilt der Filter für die Arten, deren Merkmale er nennt; nennt er keine oder beide, für alle
  if (!f.kinds.size) {
    if (!eventsOnly || newsOnly) f.kinds.add('news');
    if (!newsOnly || eventsOnly) f.kinds.add('events');
  }
  return f;
}

export interface Allowed { ok: boolean; rule: string | null }
const all: Allowed = { ok: true, rule: null };

export function allowArticle(f: SourceFilter, a: ArticleRow, feed: NewsFeed | undefined): Allowed {
  if (!f.kinds.has('news')) return { ok: false, rule: null };
  const rules: string[] = [];
  const check = (set: Set<string>, value: string | null | undefined, label: string) => {
    if (!set.size) return true;
    if (value != null && set.has(value)) { rules.push(`${label}:${value}`); return true; }
    return false;
  };
  if (!check(f.feeds, a.feed_id, 'feed')) return { ok: false, rule: null };
  if (!check(f.sources, feed?.source ?? null, 'source')) return { ok: false, rule: null };
  if (f.publishers.size) {
    if (!f.publishers.has(foldText(a.publisher))) return { ok: false, rule: null };
    rules.push(`publisher:${a.publisher}`);
  }
  if (!check(f.categories, a.category, 'category')) return { ok: false, rule: null };
  return rules.length ? { ok: true, rule: rules.join(', ') } : f.raw.length ? { ok: true, rule: 'kind:news' } : all;
}

export function allowEvent(f: SourceFilter, e: Row): Allowed {
  if (!f.kinds.has('events')) return { ok: false, rule: null };
  const rules: string[] = [];
  if (f.sources.size) { if (!f.sources.has(e.source_id)) return { ok: false, rule: null }; rules.push(`source:${e.source_id}`); }
  if (f.layers.size) { if (!f.layers.has(e.layer_id)) return { ok: false, rule: null }; rules.push(`layer:${e.layer_id}`); }
  if (f.categories.size) { if (!f.categories.has(e.type)) return { ok: false, rule: null }; rules.push(`category:${e.type}`); }
  if (f.minSeverity != null) { if ((e.severity ?? 0) < f.minSeverity) return { ok: false, rule: null }; rules.push(`severity:${f.minSeverity}`); }
  return rules.length ? { ok: true, rule: rules.join(', ') } : f.raw.length ? { ok: true, rule: 'kind:events' } : all;
}
