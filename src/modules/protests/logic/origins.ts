/**
 * Unabhängige Herkünfte (Anforderung 22, Befunde N1 und N11). Als **eine** Herkunft zählen:
 * gleiche Adresse · gleicher Verlag oder Verbund (ARD-Anstalten) · gleiche Agentur · wortgleiche Schlagzeile bei
 * verschiedenen Verlagen, unabhängig von der Wortzahl (N1) · Anriss, dessen Wörter zum größten Teil im anderen enthalten
 * sind (gekürzter Agenturtext, N1) · mehrere Meldungen, die sich auf Angaben der Polizei stützen (N11) ·
 * alle Einträge derselben Behörde.
 * GDELT-Zeilen haben keinen Titel: Ob zwei Adressen dieselbe Agenturmeldung übernehmen, ist nicht prüfbar. Sie zählen
 * deshalb zu den Herkünften, aber nie als prüfbare Bestätigung.
 */
import { domainOf, fold } from '@/modules/conflict/logic/shared';
import type { ProtestRecord } from './types';

/** Anstalten der ARD und ihre Adressen: ein Verbund, eine Herkunft (N11) */
const ARD_NAMES = /\b(?:ard|tagesschau|ndr|mdr|rbb|rbb24|wdr|swr|hr|hessenschau|br|br24|bayerischer rundfunk|sr|saarlandischer rundfunk|radio bremen|buten un binnen)\b/;
const ARD_DOMAINS = /(?:^|\.)(?:tagesschau\.de|ard\.de|ardmediathek\.de|ndr\.de|mdr\.de|rbb24\.de|rbb-online\.de|wdr\.de|swr\.de|swr3\.de|hessenschau\.de|hr\.de|br\.de|sr\.de|butenunbinnen\.de|radiobremen\.de)$/;

/** Stützt sich auf Angaben der Polizei */
const POLICE_SOURCE = /teilte die polizei mit|laut polizei|nach angaben der polizei|polizei(?:sprecher\p{L}*)? (?:sagte|teilte|berichtete)|wie die polizei mitteilte|police said|according to (?:the )?police|police spokes\p{L}*/iu;

const STOP = new Set(fold(`der die das den dem des ein eine einer eines einem einen und oder aber als am an auf aus bei bis durch für gegen im in ins ist sind war waren
wird werden wurde wurden hat haben mit nach nicht noch nur sich sie er es wir ihr über um unter vom von vor wegen wie zu zum zur was wer wo
the a an and or but as at by for from has have had of on in into is it its to was were with after before about against amid be been are not says said`).split(' '));

const tokens = (s: string | null) => new Set(fold(s ?? '').split(' ').filter((t) => t.length > 2 && !STOP.has(t)));

/** Verlag bzw. Verbund einer Meldung */
export function publisherKey(r: Pick<ProtestRecord, 'publisher' | 'url'>): string | null {
  const domain = domainOf(r.url);
  const name = r.publisher ? fold(r.publisher) : '';
  if ((domain && ARD_DOMAINS.test(domain)) || ARD_NAMES.test(name)) return 'verbund:ard';
  return name ? `verlag:${name}` : domain ? `domain:${domain}` : null;
}

const titleKey = (title: string | null) => {
  const key = fold((title ?? '').replace(/^(?:\+{2,}\s*)?(?:eilmeldung|eil|breaking(?: news)?|liveblog|live)\s*(?::|\+{2,}|\||[–—]| - )\s*/iu, ''));
  return key.length >= 8 ? key : null;
};

/** Anteil der Wörter des kürzeren Anrisses, die auch im längeren stehen (Enthaltensein, N1) */
export function containment(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (!small.size) return 0;
  let shared = 0;
  for (const t of small) if (large.has(t)) shared++;
  return shared / small.size;
}

export interface OriginCount {
  /** Herkünfte insgesamt */
  origins: number;
  /** Herkünfte mit mindestens einem prüfbaren Eintrag (Titel vorhanden, amtlich, Behörde oder kuratiert) */
  checkable: number;
  /** je Eintrag die Kennung seiner Herkunft */
  rootOf: Map<string, string>;
}

const checkableRecord = (r: ProtestRecord) => r.origin !== 'media' || !!r.title;

export function countOrigins(records: ProtestRecord[]): OriginCount {
  const n = records.length;
  const parent = records.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const join = (i: number, j: number) => { parent[root(i)] = root(j); };

  const byKey = new Map<string, number>();
  const link = (key: string | null, i: number) => {
    if (!key) return;
    const j = byKey.get(key);
    if (j == null) byKey.set(key, i);
    else join(i, j);
  };
  const summaries = records.map((r) => tokens(r.summary));
  for (let i = 0; i < n; i++) {
    const r = records[i];
    link(r.url ? `url:${r.url.replace(/[?#].*$/, '').replace(/\/$/, '')}` : null, i);
    if (r.origin === 'official') link(`amt:${r.sourceId}`, i);
    if (r.origin === 'authority') link('behoerde:polizei', i);
    if (r.origin === 'research') link(`forschung:${r.sourceId}`, i);
    link(r.origin === 'official' ? null : publisherKey(r), i);
    for (const a of (r.agency ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) link(`agentur:${a}`, i);
    link(r.title ? (titleKey(r.title) ? `titel:${titleKey(r.title)}` : null) : null, i);
    // Meldungen, die sich auf die Polizei stützen, und Pressemitteilungen der Polizei haben dieselbe Erstquelle
    if (r.origin === 'media' && POLICE_SOURCE.test(`${r.title ?? ''} ${r.summary ?? ''}`)) link('behoerde:polizei', i);
    for (let j = 0; j < i; j++) {
      if (summaries[i].size >= 6 && summaries[j].size >= 6 && containment(summaries[i], summaries[j]) >= 0.8) join(i, j);
    }
  }
  const rootOf = new Map<string, string>();
  const roots = new Map<number, boolean>();
  records.forEach((r, i) => {
    const k = root(i);
    rootOf.set(r.id, records[k].id);
    roots.set(k, (roots.get(k) ?? false) || checkableRecord(r));
  });
  return { origins: roots.size, checkable: [...roots.values()].filter(Boolean).length, rootOf };
}
