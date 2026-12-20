/**
 * Unabhängige Nachrichtenquellen einer Region nach den Herkunftsregeln des Nachrichtenmoduls (`countIndependent`, Befunde N1
 * und N11), angewandt je Meldung statt über die ganze Region:
 *
 * 1. Meldungsgruppen mit wortgleichem Titel werden zu einer Meldung zusammengefasst (die Gruppierung trennt im Zweifel).
 * 2. Innerhalb einer Meldung gelten gleicher Verlag, gleicher Senderverbund, gleiche Agentur, gleiche Erstquelle (Polizei,
 *    Feuerwehr, Zoll), gleicher Titel und kopierter Text als eine Herkunft (wie `countIndependent`).
 * 3. Jede Herkunft bekommt eine Kennung: die Agentur, sonst die Erstquelle, sonst die Redaktion (Verbund) der ersten Meldung.
 *    Gezählt werden verschiedene Kennungen der Region.
 *
 * Warum nicht einfach `countIndependent` über alle Meldungen der Region: Dort verbindet sich alles transitiv. Übernimmt der
 * Verlag A einmal eine dpa-Meldung, die auch B, C und D bringen, wären die eigenen Berichte von A, B, C und D zusammen nur
 * „eine Quelle“. Für eine einzelne Meldung ergeben beide Wege dieselbe Zahl (Test in hotspots.test.ts).
 */
import { copiedText, fingerprint, type Fingerprint } from '@/modules/news/logic/cluster';
import { feedById } from '@/modules/news/logic/feeds';
import { toClusterInput } from '@/modules/news/logic/ingest';
import { firstSources } from '@/modules/news/logic/origin';
import type { ArticleRow } from '@/modules/news/logic/types';

/** Meldungen bis zu dieser Größe werden paarweise auf kopierten Text geprüft (darüber reichen die Schlüssel) */
const PAIRWISE_MAX = 60;

/** Fingerabdrücke je Zeile: Eine Meldung mit Ort zählt im Gebiet und im Land, gerechnet wird sie einmal */
const cache = new WeakMap<ArticleRow, Fingerprint>();
const printOf = (r: ArticleRow) => cache.get(r) ?? (cache.set(r, fingerprint(toClusterInput(r))), cache.get(r)!);

/** Herkunftskennungen der Meldungen (z. B. `agency:dpa`, `first:Polizei`, `pub:ARD`) */
export function originIdentities(rows: readonly ArticleRow[]): Set<string> {
  const ids = new Set<string>();
  if (!rows.length) return ids;
  const prints = rows.map(printOf);
  // 1. Meldungen: Gruppe des Nachrichtenmoduls, Gruppen mit gleichem Titel zusammen
  const storyOf = new Map<string, string>();
  const titleOwner = new Map<string, string>();
  const stories = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const cluster = r.cluster_id ?? r.id;
    const key = prints[i].titleKey ? titleOwner.get(prints[i].titleKey) ?? storyOf.get(cluster) ?? cluster : storyOf.get(cluster) ?? cluster;
    storyOf.set(cluster, key);
    if (prints[i].titleKey && !titleOwner.has(prints[i].titleKey)) titleOwner.set(prints[i].titleKey, key);
    (stories.get(key) ?? stories.set(key, []).get(key)!).push(i);
  });
  // 2. und 3. Herkünfte je Meldung
  for (const list of stories.values()) for (const comp of components(list, prints)) ids.add(identity(comp, rows, prints));
  return ids;
}

export const independentSources = (rows: readonly ArticleRow[]): number => originIdentities(rows).size;

function components(list: number[], prints: Fingerprint[]): number[][] {
  const parent = new Map(list.map((i) => [i, i]));
  const root = (i: number): number => { let r = i; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(i, r); return r; };
  const join = (a: number, b: number) => { const x = root(a), y = root(b); if (x !== y) parent.set(x, y); };
  const owner = new Map<string, number>();
  const link = (key: string, i: number) => { const j = owner.get(key); if (j == null) owner.set(key, i); else join(i, j); };
  for (const i of list) {
    const p = prints[i];
    link(`p:${p.publisher}`, i);
    if (p.group) link(`g:${p.group}`, i);
    for (const a of (p.agency ?? '').split(',').filter(Boolean)) link(`a:${a}`, i);
    for (const f of firstSources(p.title, p.summary)) link(`f:${f}`, i);
    if (p.titleKey) link(`t:${p.titleKey}`, i);
  }
  if (list.length <= PAIRWISE_MAX) {
    for (let x = 0; x < list.length; x++) for (let y = 0; y < x; y++) if (copiedText(prints[list[x]], prints[list[y]])) join(list[x], list[y]);
  }
  const out = new Map<number, number[]>();
  for (const i of list) { const r = root(i); (out.get(r) ?? out.set(r, []).get(r)!).push(i); }
  return [...out.values()];
}

function identity(comp: number[], rows: readonly ArticleRow[], prints: Fingerprint[]): string {
  const agencies = comp.flatMap((i) => (prints[i].agency ?? '').split(',').filter(Boolean)).sort();
  if (agencies.length) return `agency:${agencies[0]}`;
  const first = comp.flatMap((i) => firstSources(prints[i].title, prints[i].summary)).sort();
  if (first.length) return `first:${first[0]}`;
  const earliest = [...comp].sort((a, b) => rows[a].published_at - rows[b].published_at || rows[a].id.localeCompare(rows[b].id))[0];
  return `pub:${feedById(rows[earliest].feed_id)?.group ?? rows[earliest].publisher}`;
}
