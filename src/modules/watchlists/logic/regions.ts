/**
 * Regionen einer Watchlist: Länder (ISO 3166-1), Bundesländer (ISO 3166-2) und Rechtecke. Jede Zuordnung nennt ihre
 * Grundlage, weil sie verschieden belastbar ist:
 * - `place`: Kartenort aus dem Titel, über das Ortsverzeichnis einem Bundesland zugeordnet,
 * - `scene`: Land des Geschehens laut Titel,
 * - `feed`: Berichtsgebiet der Redaktion (Regionalfeed); gilt nicht, wenn der Titel ein anderes Land nennt (Befund N13),
 * - `text`: Name des Bundeslands in Titel oder Anriss,
 * - `event`: Land/Bundesland aus den Daten der Quelle (DWD-Warnzelle, NINA), `coords`: Koordinate liegt im Rechteck bzw.
 *   beim nächsten Ort des Ortsverzeichnisses (GeoNames) im Bundesland.
 */
import { countryByIso2, locate } from '@/core/parse';
import { foldText } from '@/modules/news/logic/normalize';
import type { RegionHit } from './types';

export interface StateDef { code: string; name: string; ags: string; admin1: string; adjectives: string[] }

/** Bundesländer: ISO 3166-2, Länderschlüssel des Gemeindeschlüssels, GeoNames-admin1 und Adjektivformen für die Textsuche */
export const STATES: StateDef[] = [
  { code: 'DE-SH', name: 'Schleswig-Holstein', ags: '01', admin1: 'DE.10', adjectives: ['schleswig holsteinisch'] },
  { code: 'DE-HH', name: 'Hamburg', ags: '02', admin1: 'DE.04', adjectives: ['hamburgisch'] },
  { code: 'DE-NI', name: 'Niedersachsen', ags: '03', admin1: 'DE.06', adjectives: ['niedersaechsisch'] },
  { code: 'DE-HB', name: 'Bremen', ags: '04', admin1: 'DE.03', adjectives: ['bremisch'] },
  { code: 'DE-NW', name: 'Nordrhein-Westfalen', ags: '05', admin1: 'DE.07', adjectives: ['nordrhein westfaelisch', 'nrw'] },
  { code: 'DE-HE', name: 'Hessen', ags: '06', admin1: 'DE.05', adjectives: ['hessisch'] },
  { code: 'DE-RP', name: 'Rheinland-Pfalz', ags: '07', admin1: 'DE.08', adjectives: ['rheinland pfaelzisch'] },
  { code: 'DE-BW', name: 'Baden-Württemberg', ags: '08', admin1: 'DE.01', adjectives: ['baden wuerttembergisch'] },
  { code: 'DE-BY', name: 'Bayern', ags: '09', admin1: 'DE.02', adjectives: ['bayerisch'] },
  { code: 'DE-SL', name: 'Saarland', ags: '10', admin1: 'DE.09', adjectives: ['saarlaendisch'] },
  { code: 'DE-BE', name: 'Berlin', ags: '11', admin1: 'DE.16', adjectives: [] },
  { code: 'DE-BB', name: 'Brandenburg', ags: '12', admin1: 'DE.11', adjectives: ['brandenburgisch'] },
  { code: 'DE-MV', name: 'Mecklenburg-Vorpommern', ags: '13', admin1: 'DE.12', adjectives: ['mecklenburg vorpommersch'] },
  { code: 'DE-SN', name: 'Sachsen', ags: '14', admin1: 'DE.13', adjectives: ['saechsisch'] },
  { code: 'DE-ST', name: 'Sachsen-Anhalt', ags: '15', admin1: 'DE.14', adjectives: [] },
  { code: 'DE-TH', name: 'Thüringen', ags: '16', admin1: 'DE.15', adjectives: ['thueringisch'] },
];
const byCode = new Map(STATES.map((s) => [s.code, s]));
const byName = new Map(STATES.map((s) => [s.name, s]));
const byAgs = new Map(STATES.map((s) => [s.ags, s]));

/** Vorauswahl für die Oberfläche; gespeichert wird immer die aufgelöste Liste */
export const REGION_PRESETS: { id: string; de: string; en: string; regions: string[] }[] = [
  { id: 'norddeutschland', de: 'Norddeutschland', en: 'Northern Germany', regions: ['DE-SH', 'DE-HH', 'DE-HB', 'DE-NI', 'DE-MV'] },
  { id: 'ostdeutschland', de: 'Ostdeutschland', en: 'Eastern Germany', regions: ['DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'] },
  { id: 'sueddeutschland', de: 'Süddeutschland', en: 'Southern Germany', regions: ['DE-BW', 'DE-BY'] },
];

export type RegionSpec =
  | { kind: 'country'; code: string; label: string }
  | { kind: 'state'; code: string; label: string; state: StateDef }
  | { kind: 'bbox'; code: string; label: string; bbox: [number, number, number, number] };

/** Liest einen Regionseintrag; unbekannte Einträge → null (die Oberfläche zeigt sie als Fehler) */
export function parseRegion(raw: string): RegionSpec | null {
  const code = raw.trim();
  const state = byCode.get(code.toUpperCase());
  if (state) return { kind: 'state', code: state.code, label: state.name, state };
  const box = /^bbox:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/i.exec(code);
  if (box) {
    const [w, s, e, n] = box.slice(1).map(Number);
    if (Math.abs(w) <= 180 && Math.abs(e) <= 180 && Math.abs(s) <= 90 && Math.abs(n) <= 90 && s < n) return { kind: 'bbox', code, label: `Gebiet ${w},${s} – ${e},${n}`, bbox: [w, s, e, n] };
    return null;
  }
  const country = countryByIso2(code);
  if (country && /^[A-Za-z]{2}$/.test(code)) return { kind: 'country', code: country.iso2, label: country.de };
  return null;
}

/* ── Bundesland an einer Koordinate ───────────────────────────────────── */
interface Spot { lat: number; lon: number; ags: string; name: string }
let spots: Promise<Spot[]> | null = null;

/** Orte in Deutschland aus dem Ortsverzeichnis (dieselbe Datei wie `locate`, einmal geladen) */
function germanSpots(): Promise<Spot[]> {
  spots ??= import('@/core/data/gazetteer.txt?raw').then(({ default: text }) => {
    const out: Spot[] = [];
    let inDe = false;
    for (const line of text.split('\n')) {
      if (line.startsWith('C\t')) { inDe = line === 'C\tDE' || line === 'C\tDE\r'; continue; }
      if (!inDe) {
        // Kreise stehen vor den Ländern: „K code name lat lon“
        if (line.startsWith('K\t')) {
          const [, code, name, lat, lon] = line.split('\t');
          out.push({ ags: code.slice(0, 2), name, lat: Number(lat) / 1000, lon: Number(lon) / 1000 });
        }
        continue;
      }
      const f = line.split('\t');
      const admin = f[1] ?? '';
      if (!/^\d{5}$/.test(admin)) continue;
      out.push({ ags: admin.slice(0, 2), name: f[0], lat: Number(f[2]) / 1000, lon: Number(f[3]) / 1000 });
    }
    return out;
  }, (e: unknown) => { spots = null; throw e; });
  return spots;
}
export const loadRegionData = async () => { await germanSpots(); };

/** Bundesland zum nächsten Ort im Ortsverzeichnis, höchstens `maxKm` entfernt; null außerhalb Deutschlands oder ohne Daten */
export async function stateAt(lat: number, lon: number, maxKm = 15): Promise<{ state: StateDef; place: string; km: number } | null> {
  if (!(lat > 47 && lat < 55.2 && lon > 5.5 && lon < 15.2)) return null;
  const list = await germanSpots();
  const k = Math.cos((lat * Math.PI) / 180);
  let best: Spot | null = null, bestD = Infinity;
  for (const s of list) {
    const dx = (s.lon - lon) * k, dy = s.lat - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = s; }
  }
  const km = Math.sqrt(bestD) * 111.2;
  const state = best ? byAgs.get(best.ags) : undefined;
  return best && state && km <= maxKm ? { state, place: best.name, km: Math.round(km * 10) / 10 } : null;
}

/* ── Zuordnung ────────────────────────────────────────────────────────── */
export interface RegionFacts {
  /** Land des Geschehens laut Titel (ISO); bei Regionalfeeds ohne Kartenort null */
  sceneCountry: string | null;
  /** Berichtsgebiet des Feeds */
  feedCountry: string | null;
  feedRegion: string | null;
  lat: number | null;
  lon: number | null;
  place: string | null;
  /** Land/Bundesland aus Ereignisdaten (DWD `props.state`, NINA) */
  eventCountry: string | null;
  eventState: string | null;
  text: string;
}

/** Name (auch im Genitiv) als ganze Wörter, Adjektive als Wortanfang („schleswig-holsteinische“) */
const STATE_IN_TEXT = new Map(STATES.map((s) => [s.code, {
  exact: [foldText(s.name), `${foldText(s.name)}s`].map((f) => ` ${f} `),
  prefix: s.adjectives.map((f) => ` ${f}`),
}]));
function namedInText(st: StateDef, text: string): boolean {
  // „Sachsen-Anhalt“ ist nicht Sachsen
  const t = st.code === 'DE-SN' ? text.replaceAll(' sachsen anhalt', ' ') : text;
  const forms = STATE_IN_TEXT.get(st.code)!;
  return forms.exact.some((f) => t.includes(f)) || forms.prefix.some((f) => t.includes(f));
}

/** Trifft die Region? Liefert die Begründung oder null. */
export async function regionHit(spec: RegionSpec, f: RegionFacts): Promise<RegionHit | null> {
  const hit = (basis: RegionHit['basis'], detail: string): RegionHit => ({ region: spec.code, label: spec.label, basis, detail });
  if (spec.kind === 'bbox') {
    const [w, s, e, n] = spec.bbox;
    if (f.lat != null && f.lon != null && f.lat >= s && f.lat <= n && (w <= e ? f.lon >= w && f.lon <= e : f.lon >= w || f.lon <= e)) {
      return hit('coords', `Koordinate ${f.lat.toFixed(3)}, ${f.lon.toFixed(3)}${f.place ? ` (${f.place})` : ''} liegt im Gebiet`);
    }
    return null;
  }
  if (spec.kind === 'country') {
    if (f.eventCountry === spec.code) return hit('event', `Land laut Datenquelle: ${spec.label}`);
    if (f.sceneCountry === spec.code) return hit(f.lat != null ? 'place' : 'scene', f.place ? `Ort im Titel: ${f.place} (${spec.label})` : `Land laut Titel: ${spec.label}`);
    // Berichtsgebiet nur, wenn der Titel kein anderes Land nennt
    if (f.feedCountry === spec.code && (f.sceneCountry == null || f.sceneCountry === spec.code)) return hit('feed', `Berichtsgebiet der Redaktion: ${spec.label}`);
    return null;
  }
  const st = spec.state;
  if (f.eventState && (f.eventState.toUpperCase() === st.code.slice(3) || f.eventState === st.name)) return hit('event', `Bundesland laut Datenquelle: ${st.name}`);
  if (f.lat != null && f.lon != null && (f.sceneCountry ?? f.eventCountry ?? 'DE') === 'DE') {
    const at = await stateAt(f.lat, f.lon);
    if (at?.state.code === st.code) {
      return hit(f.place ? 'place' : 'coords', f.place
        ? `Ort im Titel: ${f.place}, liegt in ${st.name} (Ortsverzeichnis)`
        : `Koordinate ${f.lat.toFixed(3)}, ${f.lon.toFixed(3)} beim Ort ${at.place} in ${st.name} (${at.km} km)`);
    }
    if (at) return null; // Ort bekannt und in einem anderen Land: Feed oder Text ändern daran nichts
  }
  const foreign = f.sceneCountry != null && f.sceneCountry !== 'DE';
  const feedStates = (f.feedRegion ?? '').split('/').map((r) => r.trim()).filter(Boolean);
  if (!foreign && feedStates.length === 1 && byName.get(feedStates[0])?.code === st.code) return hit('feed', `Berichtsgebiet der Redaktion: ${st.name}`);
  if (!foreign && namedInText(st, ` ${foldText(f.text)} `)) return hit('text', `${st.name} wird im Text genannt`);
  return null;
}

/**
 * Land des Geschehens aus dem Titel, wenn die gespeicherte Zeile es nicht trägt (Regionalfeeds speichern das Feedland, N13).
 * Braucht das geladene Ortsverzeichnis (`loadGazetteer`).
 */
export function sceneCountryOf(title: string): string | null {
  try { return locate(title)?.country ?? null; } catch { return null; }
}
