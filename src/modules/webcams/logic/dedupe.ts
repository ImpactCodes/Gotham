/**
 * Dieselbe Kamera aus mehreren Quellen wird nur einmal gezeigt, und zwar die bessere Variante. Die übrigen bleiben als
 * `alternatives` am Gewinner erreichbar („weitere Quelle“) und über ihre Kennung abrufbar (`cameraById`).
 *
 * Erkennung (in dieser Reihenfolge, unsichere Fälle bleiben getrennt):
 *  1. Gleicher Schlüssel: gleiche YouTube-Kennung, gleiche Bild- oder Stream-Adresse, gleiche foto-webcam-Kennung, gleiche
 *     Originaladresse beim Betreiber (Windy nennt sie in `urls.provider`).
 *  2. Ort, Name und Betreiber: höchstens 1.000 m auseinander, mindestens zwei gemeinsame kennzeichnende Wörter im Namen
 *     (ohne Stadtname, „Webcam“, „Live“ usw.), Überdeckung ≥ 0,6, bei bekannter Blickrichtung höchstens 60° Unterschied, und
 *     ein Beleg für denselben Betreiber: Der Betreibername der einen Kamera steht im Titel, Betreiber oder in der
 *     Originaladresse der anderen (z. B. „livespotting“ im Windy-Titel). Ohne diesen Beleg bleiben beide: Am selben
 *     Wahrzeichen hängen oft mehrere Kameras (am 19.12.2026 geprüft: WDR-Domcam und DOMRADIO am Kölner Dom, Rostock Port und
 *     Ostseebowling am Kreuzfahrtterminal Warnemünde, taunus.info und foto-webcam.eu auf dem Großen Feldberg).
 *     Zwei Kameras derselben Quelle werden nie zusammengelegt, auch nicht über eine dritte (ein Betreiber listet jede Kamera
 *     nur einmal; gleiche Orte sind dort verschiedene Blickrichtungen oder verschiedene Kameras, z. B. zwei Sender an derselben
 *     Kreuzung). Ein Betreibername, der nur der Ortsname ist, gilt nicht als Beleg (Kühlungsborn: YouTube-Kanal „Kühlungsborn“
 *     und zwei livespotting-Kameras im Ort, CAM4).
 * Eigene Kameras des Nutzers sind nie Dubletten.
 *
 * Rangfolge der Varianten: erreichbar vor offline · Livevideo vor Zeitraffer vor Standbild vor nur extern · bevorzugte Quelle
 * des Nutzers, aber nur als Livevideo (SkylineWebcams vor YouTube, Entscheidung 19.12.2026; seit CAM4 nur, wenn SkylineWebcams
 * in GOTHAM live laufen kann, also mit Live-Einbett-Code – ein SkylineWebcams-Standbild hat keinen Vorrang) · Betreiber vor
 * Verzeichnis (Windy) · offene Lizenz (Objekterkennung möglich) · höhere Auflösung · frischeres Bild · Kennung (stabil).
 * Bringt die ausgeblendete Variante eine eigene Begründung mit (`alternativeNote`), steht sie im Grund.
 */
import type { Bi } from '@/core/types';
import type { Camera, CameraAlternative, CameraCheck, CameraKind } from './types';
import { imageTime, statusOf } from './status';

export const NEAR_M = 1000;
const MIN_SHARED = 2;
const MIN_OVERLAP = 0.6;
const MAX_TURN = 60;

const KIND_RANK: Record<CameraKind, number> = { live: 4, timelapse: 3, still: 2, external: 1 };
/** Verzeichnisse sammeln Kameras anderer Betreiber; eigene Kameras zählen nie als Dublette */
const AGGREGATORS = new Set(['windy']);
/** Vom Nutzer bevorzugte Quellen, wenn sie live laufen (19.12.2026: SkylineWebcams vor YouTube; CAM4: nur als Livevideo) */
export const PREFERRED_SOURCES = new Set(['skylinewebcams']);
const preferred = (c: Camera) => PREFERRED_SOURCES.has(c.sourceId) && c.kind === 'live';
export const OWN = 'webcams-own';

const STOP = new Set([
  'webcam', 'webcams', 'cam', 'cams', 'camera', 'kamera', 'livecam', 'live', 'livestream', 'stream', 'hd', '4k', 'uhd', 'tv', 'view', 'blick', 'mit', 'auf', 'am', 'an',
  'im', 'in', 'der', 'die', 'das', 'den', 'dem', 'des', 'und', 'and', 'the', 'of', 'von', 'vom', 'zum', 'zur', 'bei', 'nach', 'over', 'ueber', 'uber', 'aus', 'from',
  'at', 'on', 'to', 'webcamera', 'panorama', 'aktuell', 'aktuelles', 'now', 'today', 'heute', 'richtung', 'deutschland', 'germany', 'nord', 'sued', 'ost', 'west',
  'norden', 'sueden', 'osten', 'westen', 'north', 'south', 'east', 'livespotting',
]);
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

/** Kennzeichnende Wörter eines Kameranamens, ohne Stadt- und Allerweltswörter */
export function nameTokens(c: Pick<Camera, 'name' | 'city'>): Set<string> {
  const city = new Set(c.city ? fold(c.city).split(/[^a-z0-9]+/).filter(Boolean) : []);
  const out = new Set<string>();
  for (const w of fold(c.name).split(/[^a-z0-9]+/)) {
    if (!w || STOP.has(w) || city.has(w)) continue;
    if (w.length >= 3 || /\d/.test(w)) out.add(w);
  }
  return out;
}

export function nameMatch(a: Set<string>, b: Set<string>): { shared: number; overlap: number } {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const small = Math.min(a.size, b.size);
  return { shared, overlap: small ? shared / small : 0 };
}

/** Großkreisentfernung in Metern */
export function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const turn = (a?: number, b?: number) => (a == null || b == null ? 0 : Math.abs(((a - b + 540) % 360) - 180));

const compact = (s: string) => fold(s).replace(/[^a-z0-9]/g, '');
const GENERIC_OPERATORS = new Set(['webcam', 'webcams', 'livecam', 'youtube', 'kamera', 'camera', 'stadt', 'gemeinde']);
/** Betreibername als Suchwort; Verzeichnisse (Windy) und zu kurze oder allgemeine Namen belegen nichts */
function operatorKey(c: Camera): string | null {
  if (AGGREGATORS.has(c.sourceId)) return null;
  const k = compact(c.operator);
  // Ein Betreibername, der nur der Ortsname ist (YouTube-Kanal „Kühlungsborn“), steht in jedem Kameranamen des Ortes und belegt nichts
  if (c.city && compact(c.city) === k) return null;
  return k.length >= 5 && !GENERIC_OPERATORS.has(k) ? k : null;
}
const haystack = (c: Camera) => compact(`${c.name} ${c.operator} ${c.providerUrl ?? ''}`);
/** Steht der Betreiber der einen Kamera im Titel, Betreiber oder in der Originaladresse der anderen? */
export function sameOperator(a: Camera, b: Camera): boolean {
  const ka = operatorKey(a);
  const kb = operatorKey(b);
  return (!!ka && haystack(b).includes(ka)) || (!!kb && haystack(a).includes(kb));
}

/**
 * Adresse ohne Abfrageteil und Endschrägstrich, Host klein: gleiche Kamera trotz Zeitstempel oder Token. Bei Player-iframes
 * (`withQuery`) bleibt der Abfrageteil, sortiert: Dort wählt er oft die Kamera (BlickFix `index.php?c=7`), ohne ihn hätten
 * alle Kameras eines Anbieters denselben Schlüssel.
 */
function normUrl(v?: string, withQuery = false): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    u.searchParams.sort();
    const query = withQuery && u.search ? u.search : '';
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${query}`;
  } catch {
    return null;
  }
}
const YT = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|live\/)|youtu\.be\/)([\w-]{11})/;
const FW = /foto-webcam\.eu\/webcam\/([a-z0-9-]+)/;

/** Schlüssel, die dieselbe Kamera eindeutig kennzeichnen */
export function cameraKeys(c: Camera): string[] {
  const keys = new Set<string>();
  if (c.youtubeId) keys.add(`yt:${c.youtubeId}`);
  for (const v of [c.url, c.pageUrl, c.providerUrl]) {
    if (!v) continue;
    const yt = YT.exec(v)?.[1];
    if (yt) keys.add(`yt:${yt}`);
    const fw = FW.exec(v)?.[1];
    if (fw) keys.add(`fw:${fw}`);
  }
  // Bild- und Stream-Adressen sind je Kamera eindeutig; Seitenadressen nicht (oft die Startseite des Betreibers). YouTube-Adressen
  // zählen nur über die Kennung: ohne Abfrageteil wäre jede Watch-Adresse „youtube.com/watch“.
  const embedded = c.embed === 'youtube' || c.embed === 'none' ? undefined : c.url;
  for (const v of [embedded, c.providerUrl]) {
    if (v && YT.test(v)) continue;
    const n = normUrl(v, v === embedded && c.embed === 'iframe');
    if (n && !/^(?:[^/]+)$/.test(n)) keys.add(`url:${n}`);
  }
  return [...keys];
}

interface Scored { c: Camera; rank: number[] }
function rankOf(c: Camera, check: CameraCheck | undefined, now: number): number[] {
  const status = statusOf(c, check, now);
  return [
    status === 'offline' ? 0 : 1,
    // Verweigert der Anbieter das Einbetten (Prüfung „nur extern“), zählt die Variante wie ein Verweis: Ein Bild, das in
    // GOTHAM erscheint, ist dann besser als ein Player, der nur auf die Seite des Betreibers verweisen kann.
    KIND_RANK[status === 'external' ? 'external' : c.kind] ?? 0,
    preferred(c) ? 1 : 0,
    AGGREGATORS.has(c.sourceId) ? 0 : 1,
    c.analysisAllowed ? 1 : 0,
    c.width ?? 0,
    imageTime(c, check) ?? 0,
  ];
}
const better = (a: Scored, b: Scored): boolean => {
  for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] > b.rank[i];
  return a.c.id < b.c.id;
};

const withNote = (reason: Bi, note?: Bi): Bi => (note ? { de: `${reason.de}; ${note.de}`, en: `${reason.en}; ${note.en}` } : reason);

export interface DedupeResult {
  /** ausgeblendete Kennung → Kennung der gezeigten Variante */
  hidden: Map<string, string>;
  /** gezeigte Kennung → weitere Quellen derselben Kamera */
  alternatives: Map<string, CameraAlternative[]>;
}

const CELL = 0.01; // rund 1,1 km Breite; Nachbarzellen decken NEAR_M ab
const cellOf = (lat: number, lon: number) => `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`;

/** Sucht Dubletten über alle Gruppen. Laufzeit etwa linear (Schlüsseltabelle und Raster von rund 1 km). */
export function findDuplicates(cameras: Camera[], checks: Record<string, CameraCheck> = {}, now = Date.now()): DedupeResult {
  const list = cameras.filter((c) => c.sourceId !== OWN && Number.isFinite(c.lat) && Number.isFinite(c.lon));
  // Union-Find über Paare, die sicher dieselbe Kamera zeigen
  const parent = new Map<string, string>();
  const why = new Map<string, Bi>();
  const root = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let x = id;
    while (parent.get(x) !== r) { const next = parent.get(x)!; parent.set(x, r); x = next; }
    return r;
  };
  // Quellen je Gruppe: Ein unsicherer Treffer (Ort, Name, Betreiber) bringt nie zwei Kameras derselben Quelle in eine Gruppe,
  // auch nicht über eine dritte. Ein gleicher Schlüssel (gleiches Video, gleiche Bildadresse) ist dagegen sicher dieselbe Kamera.
  const sources = new Map<string, Set<string>>();
  const join = (a: Camera, b: Camera, reason: Bi, uncertain = false) => {
    const ra = root(a.id);
    const rb = root(b.id);
    if (ra === rb) return;
    const sa = sources.get(ra)!;
    const sb = sources.get(rb)!;
    if (uncertain) for (const s of sb) if (sa.has(s)) return;
    for (const s of sb) sa.add(s);
    sources.delete(rb);
    parent.set(rb, ra);
    if (!why.has(a.id)) why.set(a.id, reason);
    if (!why.has(b.id)) why.set(b.id, reason);
  };
  const seen = new Set<string>();
  const unique: Camera[] = [];
  for (const c of list) {
    if (seen.has(c.id)) continue; // gleiche Kennung in zwei Gruppen (Grundauswahl und Liste): eine reicht
    seen.add(c.id);
    parent.set(c.id, c.id);
    sources.set(c.id, new Set([c.sourceId]));
    unique.push(c);
  }

  // je Schlüssel die erste Kamera jeder Quelle: innerhalb einer Quelle teilen sich verschiedene Kameras oft eine Seite
  const byKey = new Map<string, Camera[]>();
  for (const c of unique) {
    for (const k of cameraKeys(c)) {
      const others = byKey.get(k) ?? [];
      if (!others.some((o) => o.sourceId === c.sourceId)) byKey.set(k, [...others, c]);
      const other = others.find((o) => o.sourceId !== c.sourceId);
      if (!other) continue;
      const what = k.startsWith('yt:') ? { de: 'gleiches YouTube-Video', en: 'same YouTube video' }
        : k.startsWith('fw:') ? { de: 'gleiche foto-webcam-Kamera', en: 'same foto-webcam camera' }
        : { de: 'gleiche Bild- oder Originaladresse', en: 'same image or original address' };
      join(other, c, what);
    }
  }

  // Je Kamera einmal: Namenswörter, Betreiberschlüssel und Suchtext; im Raster nur Kameras mit mindestens zwei Wörtern
  interface Prep { c: Camera; tokens: Set<string>; op: string | null; hay: string }
  const grid = new Map<string, Prep[]>();
  for (const c of unique) {
    const tokens = nameTokens(c);
    if (tokens.size < MIN_SHARED) continue;
    const key = cellOf(c.lat, c.lon);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key)!.push({ c, tokens, op: operatorKey(c), hay: haystack(c) });
  }
  for (const cell of grid.values()) {
    for (const p of cell) {
      const { c } = p;
      const y = Math.floor(c.lat / CELL);
      const x = Math.floor(c.lon / CELL);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const q of grid.get(`${y + dy}:${x + dx}`) ?? []) {
            const o = q.c;
            if (o.id <= c.id || o.sourceId === c.sourceId) continue;
            // billig zuerst: Betreiber, dann Namen, zuletzt Entfernung
            if (!((p.op && q.hay.includes(p.op)) || (q.op && p.hay.includes(q.op)))) continue;
            const m = nameMatch(p.tokens, q.tokens);
            if (m.shared < MIN_SHARED || m.overlap < MIN_OVERLAP || turn(c.direction, o.direction) > MAX_TURN) continue;
            const d = metres(c, o);
            if (d > NEAR_M) continue;
            join(c, o, { de: `${Math.round(d)} m entfernt, gleicher Name und Betreiber`, en: `${Math.round(d)} m apart, same name and operator` }, true);
          }
        }
      }
    }
  }

  const groups = new Map<string, Scored[]>();
  for (const c of unique) {
    const r = root(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push({ c, rank: rankOf(c, checks[c.id], now) });
  }
  const hidden = new Map<string, string>();
  const alternatives = new Map<string, CameraAlternative[]>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const best = members.reduce((a, b) => (better(b, a) ? b : a));
    const rest = members.filter((m) => m !== best);
    for (const m of rest) hidden.set(m.c.id, best.c.id);
    alternatives.set(best.c.id, rest.map(({ c }) => ({
      id: c.id, name: c.name, sourceId: c.sourceId, operator: c.operator, kind: c.kind, pageUrl: c.pageUrl,
      reason: withNote(why.get(c.id) ?? { de: 'dieselbe Kamera', en: 'same camera' }, c.alternativeNote),
    })));
  }
  return { hidden, alternatives };
}
