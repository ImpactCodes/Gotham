/**
 * Fasst Meldungen zum selben Ereignis zusammen. Im Zweifel bleiben Meldungen getrennt: Ein gemeinsamer Ort und
 * allgemeine Wörter wie „Unfall" oder „Polizei" reichen nie aus, abweichende Altersangaben oder Straßen verhindern es.
 */
import { foldText } from './normalize';
import { firstSources } from './origin';

export interface ClusterInput {
  id: string; publisher: string; title: string; summary?: string | null; lang?: string | null;
  publishedAt: number | null;
  place?: string | null;
  agency?: string | null;
  /** Senderverbund des Feeds (z. B. „ARD“); Mitglieder tauschen Beiträge aus und zählen als eine Herkunft */
  group?: string | null;
}
export interface Fingerprint extends ClusterInput {
  titleKey: string;
  titleTokens: Set<string>;
  bodyTokens: Set<string>;     // Titel und Anriss
  summaryTokens: Set<string>;
  ages: Set<string>; roads: Set<string>; places: Set<string>;
}

const WINDOW_MS = 36 * 3_600_000;
/** Gleicher Titel desselben Verlags gilt nur innerhalb dieses Abstands als dieselbe Meldung */
const SAME_PUBLISHER_MS = 12 * 3_600_000;

const STOP = new Set(foldText(`
der die das den dem des ein eine einer eines einem einen und oder aber als am an auf aus bei bis durch für gegen im in ins ist sind war waren
wird werden wurde wurden hat haben hatte mit nach nicht noch nur ob ohne sich sie er es wir ihr seine seiner ihre ihrer über um unter vom von vor
wegen wie will wollen zu zum zur zwischen was wer wo warum so auch mehr neue neuer neues dass kann soll sollen muss diese dieser dieses sei nun
the a an and or but as at by for from has have had he her his i in into is it its of on over she that their they this to was were what when where
which who why will with after before about against amid than be been are not new says said say could would may more up out off you your how
le la les un une des du de et ou en dans sur pour par avec au aux est sont a ont que qui ce cette ces son sa ses il elle plus pas ne se
ots dpa afp reuters ap live news ticker video liveblog`).split(' '));

/** Wörter, die in vielen verschiedenen Vorfällen vorkommen und deshalb kaum für dasselbe Ereignis sprechen */
const GENERIC = new Set(foldText(`
unfall verkehrsunfall unfälle auto autofahrer pkw lkw lastwagen fahrer fahrerin verletzt verletzte verletzter verletzten schwer leicht schwerverletzt
leichtverletzt tot tote toter toten tödlich getötet stirbt sterben gestorben opfer mann frau kind kinder junge mädchen jugendliche jähriger jährige
polizei feuerwehr einsatz brand feuer brennt zeugen zeugenaufruf gesucht sucht ermittelt ermittlungen täter tatverdächtiger verdächtiger festnahme
festgenommen einbruch einbrecher diebstahl raub überfall angriff messer messerangriff schüsse zusammenstoß kollision kontrolle fahndung vermisst
straße autobahn gesperrt sperrung stadt kreis landkreis region ort heute gestern montag dienstag mittwoch donnerstag freitag samstag sonntag morgen
abend nacht nachmittag vormittag zwei drei vier fünf mehrere viele erste ersten jahr jahre jahren tag tage stunden uhr
krieg ukraine russland israel gaza usa präsident regierung minister kanzler
accident crash car police fire killed dead dies died injured hurt man woman child children people attack attacks strike strikes war president government
minister state city two three four five several many first year years day days monday tuesday wednesday thursday friday saturday sunday today
arrested suspect court trial world country russia
accident mort morts blessés homme femme guerre président gouvernement`).split(' '));

const tokens = (s: string) => new Set(foldText(s).split(' ').filter((t) => t && !STOP.has(t) && (t.length > 2 || /\d/.test(t))));
const collect = (s: string, re: RegExp) => new Set([...s.matchAll(re)].map((m) => foldText(m[1] ?? m[0]).replace(/ /g, '')));

/** Presseportal-Kopf: „POL-KI: 261217.5 Kiel: …" */
export const stripStationCode = (title: string) => title.replace(/^(?:POL|BPOL|FW|FFW|KFV|LFV|LKA|HZA|ZOLL)\b[^:]{0,40}:\s*(?:\d{6}[-.\d]*\s*)?(?:[-–]\s*)?/u, '');

export function fingerprint(a: ClusterInput): Fingerprint {
  const title = stripStationCode(a.title).replace(/^(?:\+{2,}\s*)?(?:eilmeldung|eil|breaking(?: news)?)\s*(?::|\+{2,}|\||[–—]| - )\s*/iu, '');
  const text = `${title} ${a.summary ?? ''}`.normalize('NFC');
  return {
    ...a,
    titleKey: foldText(title),
    titleTokens: tokens(title), summaryTokens: tokens(a.summary ?? ''), bodyTokens: tokens(text),
    ages: collect(text, /\b(\d{1,3})(?:[-\s]?(?:jährig\p{L}*|Jährig\p{L}*)|-year-old|[-\s]Jahre alt| ans\b)/gu),
    roads: collect(text, /(?<![\p{L}\p{N}])((?:A|B|L|K) ?\d{1,4}|[\p{L}-]{3,}(?:straße|strasse|allee|chaussee|damm|platz|weg)|[\p{Lu}][\p{L}]+(?:er|en) (?:Straße|Allee|Chaussee|Platz|Weg|Ring|Damm))(?![\p{L}\p{N}])/gu),
    places: new Set(a.place ? foldText(a.place).split(' ').filter((t) => t.length > 2) : []),
  };
}

const NO_PLACES: ReadonlySet<string> = new Set();
const weight = (t: string, places: ReadonlySet<string>) => (GENERIC.has(t) ? 0.25 : places.has(t) ? 0.5 : 1);

function compare(a: Set<string>, b: Set<string>, places: ReadonlySet<string>) {
  let shared = 0, union = 0, distinctive = 0;
  for (const t of new Set([...a, ...b])) {
    const w = weight(t, places);
    union += w;
    if (a.has(t) && b.has(t)) { shared += w; if (w === 1) distinctive += 1; }
  }
  return { score: union ? shared / union : 0, distinctive };
}
const disjoint = (a: Set<string>, b: Set<string>) => a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));

/** 0 = verschiedene Ereignisse, sonst Stärke der Übereinstimmung bis 1 */
export function similarity(a: Fingerprint, b: Fingerprint): number {
  if (a.lang && b.lang && a.lang !== b.lang) return 0;
  if (a.publishedAt != null && b.publishedAt != null && Math.abs(a.publishedAt - b.publishedAt) > WINDOW_MS) return 0;
  if (disjoint(a.ages, b.ages) || disjoint(a.roads, b.roads) || disjoint(a.places, b.places)) return 0;

  const places = new Set([...a.places, ...b.places]);
  const title = compare(a.titleTokens, b.titleTokens, places);
  const summary = compare(a.summaryTokens, b.summaryTokens, places);
  const body = compare(a.bodyTokens, b.bodyTokens, places);
  const sameTitle = a.titleKey !== '' && a.titleKey === b.titleKey;
  const sameText = summary.score >= 0.75 && summary.distinctive >= 6;

  // Ohne Datum fehlt die zeitliche Eingrenzung: nur praktisch gleicher Text zählt
  if (a.publishedAt == null || b.publishedAt == null) return sameText || (sameTitle && title.distinctive >= 4) ? 0.9 : 0;
  // Ein Verlag meldet verschiedene Ereignisse unter verschiedenen Adressen. Gleicher Titel heißt nur kurz nacheinander dieselbe
  // Meldung; täglich gleich lautende Titel (Wetter, Lottozahlen) sind verschiedene Vorgänge und dürfen keine Kette bilden.
  if (a.publisher === b.publisher) return sameTitle && title.distinctive >= 3 && Math.abs(a.publishedAt - b.publishedAt) <= SAME_PUBLISHER_MS ? 0.95 : 0;

  if (sameText) return 0.95;
  if (sameTitle && title.distinctive >= 3) return 0.95;
  if (title.score >= 0.6 && title.distinctive >= 3) return title.score;
  if (title.score >= 0.35 && title.distinctive >= 2 && body.score >= 0.4 && body.distinctive >= 5) return body.score;
  if (body.score >= 0.5 && body.distinctive >= 6) return body.score;
  return 0;
}

/**
 * Anteil des kürzeren Textes, der im längeren steht (gewichtet wie `compare`). Erkennt einen gekürzten Agenturtext als Kopie
 * des vollen, den die Jaccard-Ähnlichkeit wegen der ungleichen Länge übersieht.
 */
function containment(a: Set<string>, b: Set<string>) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let total = 0, shared = 0, distinctive = 0;
  for (const t of small) {
    const w = weight(t, NO_PLACES);
    total += w;
    if (large.has(t)) { shared += w; if (w === 1) distinctive += 1; }
  }
  return { score: total ? shared / total : 0, distinctive };
}

/** Praktisch derselbe Text: fast gleich (Jaccard) oder der kürzere steckt fast ganz im längeren. */
export function copiedText(a: Pick<Fingerprint, 'summaryTokens'>, b: Pick<Fingerprint, 'summaryTokens'>): boolean {
  const s = compare(a.summaryTokens, b.summaryTokens, NO_PLACES);
  if (s.score >= 0.75 && s.distinctive >= 6) return true;
  const c = containment(a.summaryTokens, b.summaryTokens);
  return c.score >= 0.8 && c.distinctive >= 6;
}

/**
 * Zählt unabhängige Herkünfte. Als eine Herkunft zählen Meldungen derselben Agentur, desselben Verlags, desselben Senderverbunds
 * (`group`, z. B. ARD), derselben Erstquelle (Polizei, Feuerwehr, siehe origin.ts), mit gleichem Titel (bei verschiedenen Verlagen
 * immer eine Übernahme) oder praktisch gleichem Text, auch wenn einer davon gekürzt ist.
 */
export function countIndependent(articles: ClusterInput[]): number {
  const prints = articles.map(fingerprint);
  const parent = prints.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const shared = (list: string[][], i: number, j: number) => list[i].some((x) => list[j].includes(x));
  const agencies = prints.map((p) => (p.agency ?? '').split(',').filter(Boolean));
  const origins = prints.map((p) => firstSources(p.title, p.summary));
  for (let i = 0; i < prints.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = prints[i], b = prints[j];
      const common = a.publisher === b.publisher || (!!a.group && a.group === b.group) || shared(agencies, i, j) || shared(origins, i, j)
        // Übernahme, z. B. ein Beitrag der Landesrundfunkanstalt bei tagesschau.de oder eine Agenturmeldung ohne Hinweis
        || (a.titleKey !== '' && a.titleKey === b.titleKey)
        || copiedText(a, b);
      if (common) parent[root(i)] = root(j);
    }
  }
  return new Set(parent.map((_, i) => root(i))).size;
}

/** Laufender Bestand der letzten Tage; ordnet neue Meldungen bestehenden Gruppen zu. */
export class ClusterIndex {
  private prints = new Map<string, Fingerprint>();
  private clusterByArticle = new Map<string, string>();
  private members = new Map<string, string[]>();
  private byToken = new Map<string, Set<string>>();
  private seenAt = new Map<string, number>();

  has(id: string) { return this.prints.has(id); }
  membersOf(clusterId: string): string[] { return this.members.get(clusterId) ?? []; }
  inputs(clusterId: string): Fingerprint[] { return this.membersOf(clusterId).map((id) => this.prints.get(id)!); }

  /** Übernimmt eine Meldung mit bekannter Gruppe, z. B. aus der Datenbank. */
  insert(a: ClusterInput, clusterId: string, seenAt = Date.now()) {
    this.remove(a.id);
    const fp = fingerprint(a);
    this.prints.set(a.id, fp);
    this.clusterByArticle.set(a.id, clusterId);
    this.seenAt.set(a.id, a.publishedAt ?? seenAt);
    this.members.set(clusterId, [...this.membersOf(clusterId), a.id]);
    for (const t of fp.bodyTokens) {
      if (GENERIC.has(t)) continue;
      const ids = this.byToken.get(t);
      if (ids) ids.add(a.id); else this.byToken.set(t, new Set([a.id]));
    }
  }

  /** Sucht die passende Gruppe und trägt die Meldung ein. Ohne klare Übereinstimmung entsteht eine eigene Gruppe. */
  assign(a: ClusterInput, seenAt = Date.now()): string {
    const known = this.clusterByArticle.get(a.id);
    if (known) return known;
    const fp = fingerprint(a);
    const hits = new Map<string, number>();
    for (const t of fp.bodyTokens) for (const id of this.byToken.get(t) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
    const candidates = new Set([...hits].filter(([, n]) => n >= 2).sort((x, y) => y[1] - x[1]).slice(0, 60).map(([id]) => this.clusterByArticle.get(id)!));
    let best: { id: string; score: number } | null = null;
    for (const clusterId of candidates) {
      // Mehrheit statt einzelner Treffer, sonst wachsen Gruppen über ähnliche Nachbarn zusammen
      const scores = this.inputs(clusterId).slice(0, 9).map((m) => similarity(fp, m));
      const matching = scores.filter((s) => s > 0);
      if (!matching.length || matching.length * 2 < scores.length) continue;
      const score = Math.max(...matching);
      if (!best || score > best.score) best = { id: clusterId, score };
    }
    const clusterId = best?.id ?? a.id;
    this.insert(a, clusterId, seenAt);
    return clusterId;
  }

  remove(id: string) {
    const fp = this.prints.get(id);
    if (!fp) return;
    const clusterId = this.clusterByArticle.get(id)!;
    const rest = this.membersOf(clusterId).filter((m) => m !== id);
    if (rest.length) this.members.set(clusterId, rest); else this.members.delete(clusterId);
    for (const t of fp.bodyTokens) {
      const ids = this.byToken.get(t);
      ids?.delete(id);
      if (ids && !ids.size) this.byToken.delete(t);
    }
    this.prints.delete(id);
    this.clusterByArticle.delete(id);
    this.seenAt.delete(id);
  }

  prune(before: number) {
    for (const [id, at] of [...this.seenAt]) if (at < before) this.remove(id);
  }
}
