import NAMESAKES from '../data/namesakes.json';
import { COUNTRIES, countryByIso2 } from './countries';
import {
  CITY_ADJECTIVES, COUNTRY_ADJECTIVES, DOUBTFUL_COUNTRIES, FIRST_NAMES, HARD_WORDS, ISLANDS, NAME_LIKE, NOT_ADJECTIVE, NOT_A_SCENE, PERSON_OR_CLUB, PREFERRED,
  STATE_ADJECTIVES, TERRITORY, WORDS,
} from './words';

export interface Located {
  lat: number;
  lon: number;
  name: string;
  /** 'region' und 'country' sind Mittelpunkte, kein Ereignisort */
  precision: 'city' | 'region' | 'country';
  /** ISO 3166-1 alpha-2 */
  country: string;
}

export interface LocateOptions {
  /** Bekanntes Land des Ereignisses (ISO alpha-2). Treffer in anderen Ländern werden dann verworfen. */
  country?: string | null;
  /**
   * Bekannte Großregion(en) als GeoNames-admin1 wie in `gazetteer.txt`, z. B. 'DE.10' (Schleswig-Holstein) oder
   * ['DE.13', 'DE.14', 'DE.15']. Harte Grenze: Unter gleichnamigen Orten wird nur innerhalb gewählt, ein Ort außerhalb ist nie
   * das Ergebnis. Gibt es einen Namen nur außerhalb, zählt er trotzdem als Nennung; ist sie so gewichtig wie die beste innerhalb
   * („Kiel/Hamburg“), kommt `null`. Ohne `country` gilt das Land der Codes, wenn sie alle in einem liegen.
   */
  admin1?: string | readonly string[] | null;
}

interface Place {
  type: 'city' | 'region';
  name: string;
  country: string;
  /** z. B. 'DE.10' */
  region: string;
  /** Amtlicher Gemeindeschlüssel des Kreises, nur Deutschland */
  district: string;
  lat: number;
  lon: number;
  /** Einwohner in Hundert */
  pop: number;
  /** siehe Kopf von build-gazetteer.mjs */
  kind: string;
  hidden: number;
  /** Namenszusatz: „main“ bei Frankfurt am Main */
  extra: string[];
  /** nur zur Unterscheidung gleichnamiger Orte, selbst kein Treffer */
  hintOnly?: boolean;
  /** Ort aus namesakes.json: Es gibt ihn, aber ohne Koordinaten und Einwohnerzahl. Höchstens sein Kreis ist ein Ergebnis. */
  unplaced?: boolean;
}

interface Index {
  exact: Map<string, Place[]>;
  folded: Map<string, Place[]>;
  adjectives: Map<string, Place[]>;
  regions: Map<string, Place>;
  /** deutsche Kreise nach Gemeindeschlüssel */
  districts: Map<string, Place>;
  countries: Map<string, string>;
}

// Erste zwei Stellen des Gemeindeschlüssels → GeoNames-Kürzel des Landes
const LAND = ['', '10', '04', '06', '03', '07', '05', '08', '01', '02', '09', '16', '11', '12', '13', '14', '15'];
const CITY_STATES = new Set(['DE.03', 'DE.04', 'DE.16']);
const REGION_COUNTRIES = new Set(['DE', 'US', 'CA', 'AU', 'GB', 'PS']);
const REGION_CODES = new Set(['AT.08', 'AT.01', 'RU.17', 'CN.13', 'CN.14', 'IT.05']);
const FILLER = new Set('am an der a d in im ob bei auf vor den dem unter v'.split(' '));

const TOKEN = /[\p{L}\p{M}\p{N}]+(?:['’ʼ`\-‐‑][\p{L}\p{M}\p{N}]+)*/gu;
const lower = (s: string) => s.toLowerCase().replace(/[’ʼ`]/g, "'").replace(/[‐‑]/g, '-');
const keyOf = (s: string) => (s.match(TOKEN) ?? []).map(lower).join(' ');
const fold = (s: string) => s.replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/ø/g, 'o');

const push = (map: Map<string, Place[]>, key: string, p: Place) => {
  const list = map.get(key);
  if (!list) map.set(key, [p]);
  else if (!list.includes(p)) list.push(p);
};

const adjectivesOf = (key: string): string[] => {
  const out = [key.endsWith('e') ? `${key}r` : `${key}er`];
  if (/(?:ing|ang|brück)en$/.test(key)) out.push(key.replace(/en$/, 'er'));
  return out;
};

const build = (source: string): Index => {
  const ix: Index = { exact: new Map(), folded: new Map(), adjectives: new Map(), regions: new Map(), districts: new Map(), countries: new Map() };
  const irregular = new Map<string, string[]>();
  for (const [form, city] of Object.entries(CITY_ADJECTIVES)) irregular.set(city, [...(irregular.get(city) ?? []), form]);
  let country = '';
  for (const line of source.split('\n')) {
    if (!line || line[0] === '#') continue;
    const f = line.split('\t');
    if (f[0] === 'C' && f.length === 2) {
      country = f[1];
      continue;
    }
    if (!country) {
      const district = f[0] === 'K';
      const code = f[1];
      const names = district ? [f[2]] : f[4].split('|');
      const iso2 = district ? 'DE' : code.split('.')[0];
      const p: Place = {
        type: 'region', name: names[0], country: iso2, region: district ? `DE.${LAND[Number(code.slice(0, 2))]}` : code, district: district ? code : '',
        lat: Number(f[district ? 3 : 2]) / 1000, lon: Number(f[district ? 4 : 3]) / 1000, pop: 0, kind: '', hidden: 0, extra: [],
        hintOnly: !district && !REGION_COUNTRIES.has(iso2) && names.length < 2 && !REGION_CODES.has(code),
      };
      if (!district) ix.regions.set(code, p);
      else ix.districts.set(code, p);
      for (const n of names) if (!CITY_STATES.has(code) || n.startsWith('Land ')) push(ix.exact, keyOf(n), p);
      continue;
    }
    const [name, admin, lat, lon, pop, kind = '', hidden = '', aliases = ''] = f;
    const key = keyOf(name);
    const words = key.split(' ');
    const cut = words.findIndex((w, i) => i > 0 && (FILLER.has(w) || name.includes('(') || name.includes('/')));
    const p: Place = {
      type: 'city', name, country, region: country === 'DE' ? (admin[0] === '.' ? `DE${admin}` : `DE.${LAND[Number(admin.slice(0, 2))]}`) : `${country}.${admin}`,
      district: country === 'DE' && admin[0] !== '.' ? admin : '', lat: Number(lat) / 1000, lon: Number(lon) / 1000, pop: Number(pop), kind,
      hidden: Number(hidden), extra: cut > 0 ? words.slice(cut).filter((w) => !FILLER.has(w)) : [],
    };
    const keys = [key, ...aliases.split('|').filter(Boolean).map(keyOf)];
    if (cut > 0 && country === 'DE') {
      const short = words.slice(0, cut).join(' ');
      if (short !== 'bad') keys.push(short);
    }
    for (const k of new Set(keys)) {
      if (k === 'gaza') continue; // ohne „-Stadt“ ist der Küstenstreifen gemeint
      push(ix.exact, k, p);
      const plain = fold(k);
      if (plain !== k && (country !== 'DE' || p.pop >= 1000)) push(ix.folded, plain, p);
      if (country === 'DE') {
        const umlaut = k.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
        if (umlaut !== k) push(ix.folded, umlaut, p);
      }
      if ((country === 'DE' ? p.pop >= 200 && kind !== 'x' : kind) && !k.includes(' ')) {
        for (const a of [...adjectivesOf(k), ...(irregular.get(k) ?? [])]) if (!NOT_ADJECTIVE.has(a)) push(ix.adjectives, a, p);
      }
    }
  }
  // Gleichnamige Orte ohne Eintrag: Sie verhindern, dass ein Text ohne Hinweis den falschen Namensvetter bekommt.
  // Steht der Ort nach dem Neuerzeugen selbst im Verzeichnis, zählt der Eintrag dort.
  for (const n of NAMESAKES) {
    const area = ix.districts.get(n.district);
    const key = keyOf(n.name);
    if (!area || ix.exact.get(key)?.some((p) => p.type === 'city' && p.district === n.district)) continue;
    const p: Place = {
      type: 'city', name: n.name, country: 'DE', region: area.region, district: n.district, lat: area.lat, lon: area.lon,
      pop: 0, kind: '', hidden: 0, extra: [], unplaced: true,
    };
    push(ix.exact, key, p);
    const umlaut = key.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
    if (umlaut !== key) push(ix.folded, umlaut, p);
  }
  for (const c of COUNTRIES) for (const n of [c.de, c.en, ...c.alt]) if (!ix.countries.has(keyOf(n))) ix.countries.set(keyOf(n), c.iso2);
  for (const [name, iso2] of [
    ['Vereinigten Staaten', 'US'], ['Vereinigten Königreich', 'GB'], ['Vereinigten Arabischen Emiraten', 'AE'], ['Niederlanden', 'NL'],
    ['Demokratischen Republik Kongo', 'CD'], ['Zentralafrikanischen Republik', 'CF'], ['Dominikanischen Republik', 'DO'],
    ['Palästinensischen Gebieten', 'PS'], ['Palästinensischen Autonomiegebieten', 'PS'],
  ] as const) ix.countries.set(keyOf(name), iso2);
  return ix;
};

let index: Index | null = null;
let loading: Promise<void> | null = null;

/** Lädt das Ortsverzeichnis (rund 1,5 MB, einmalig). Muss vor dem ersten `locate` abgeschlossen sein. */
export const loadGazetteer = (): Promise<void> =>
  (loading ??= import('../data/gazetteer.txt?raw').then(
    (m) => {
      index = build(m.default);
    },
    (e: unknown) => {
      loading = null; // nächster Aufruf darf es erneut versuchen
      throw e;
    },
  ));

interface Token { text: string; key: string; start: number; end: number }
/** Beleg: 4 „in X“, 3 „ukrainische Stadt“, 2 „aus/nach X“, 1 bloße Nennung. `outside`: außerhalb von `admin1`, nie Ergebnis */
interface Mention { rank: number; country: string; place: Place | null; outside?: boolean }

const CITY_BEFORE =
  /(?:^|[^\p{L}])(?:in|nahe|unweit|near|outside|inside|around|bei|raum|großraum|stadt|hansestadt|landeshauptstadt|hauptstadt|kreisstadt|hafenstadt|großstadt|gemeinde|polizei|polizeidirektion|feuerwehr|flughafen|hafen|hauptbahnhof|landgericht|amtsgericht|(?:city|town|port|village|capital) of|(?:nörd|süd|öst|west)\p{L}*lich von|(?:north|south|east|west)\p{L}* of|(?:luft|raketen|drohnen|terror)?(?:angriffe?n?|anschlag|attacke|attacks?|strikes?)(?:\s+[^\s:;.!?]+){0,4}\s+(?:auf|on))\s+$/iu;
const ADJECTIVE_BEFORE = /(?:^|\s)(?:in|im)\s+(?:der\s+)?[\p{Ll}-]+ischen\s+$/u;
const AREA_BEFORE =
  /(?:^|[^\p{L}])(?:in|im|near|across|inside|throughout|kreis|landkreis|(?:nord|süd|ost|west|north|south|east|west)\p{L}*)\s+(?:(?:der|den|dem|the|ganz|eastern|western|northern|southern|central)\s+){0,2}$/iu;
const FROM_BEFORE = /(?:^|[^\p{L}])(?:aus|nach|von|vor|zwischen|from|to|at|between|over|über)\s+(?:(?:der|den|dem|the)\s+)?$/iu;
const DISTRICT_BEFORE = /(?:^|[^\p{L}])(?:kreis|landkreis|lk)\s+$/iu;
const HEAD = /^\s*(?:(?:POL|FW|BPOL|BPOLI|HZA|LKA)-[\p{Lu}-]+:\s*)?[\d.\-/ ]*$/u;
const AGENCY = /\((?:dpa|afp|ap|reuters|epd|kna|dts|apa|sid)[^)]*\)/i;
const QUALIFIER =
  /^(?:\s*[,(/]\s*|\s+(?:in|im)\s+(?:(?:der|den|dem|the)\s+)?)(?:(?:kreis|landkreis|kr\.|lk|us-bundesstaat|us-staat|bundesstaat)\s+)?$/i;
const EXTRA = /^[\s(/]*(?:(?:am|an|der|a|d|in|im|ob|bei|auf|vor|den|dem)(?:\.|\s)\s*)*$/i;
const GERMAN = /^(?:POL|FW|BPOL)-|(?:^|\s)(?:unfall|brand|feuer|einbruch|überfall|polizei|streik|mann|frau)\s|(?:^|\s)(?:der|die|das|den|dem|und|ist|im|am|auf|für|mit|nach|ein|eine|einer|einem|wird|von|zu|nicht|bei|kreis|polizei)(?=\s)|[äöüß]/i;

/** Hinter dem Ortsnamen einer Dienststellen- oder Agenturzeile: „Burg (Dithmarschen):“, „Burg / Dithmarschen:“, „Kiel -“ */
const DATELINE_AFTER = /^\)?(?:\s*[(/][^)]{1,40}\)|\s*\/\s*\p{Lu}[\p{L}.-]*(?:\s\p{Lu}[\p{L}.-]*)?){0,2}\s*(?::|[-–—]\s)/u;

const admin1Set = (v: LocateOptions['admin1']): ReadonlySet<string> | null => {
  const list = (typeof v === 'string' ? [v] : v ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean);
  return list.length ? new Set(list) : null;
};
/** Gemeinsames Land der admin1-Codes ('DE.10' → 'DE'), sonst null */
const countryOf = (codes: ReadonlySet<string>): string | null => {
  const countries = new Set([...codes].map((c) => c.split('.')[0]));
  return countries.size === 1 ? [...countries][0] : null;
};

const far = (a: Place, b: Place) => Math.abs(a.lat - b.lat) > 0.25 || Math.abs(a.lon - b.lon) > 0.4;
const weight = (p: Place) => (p.kind === 'c' ? p.pop * 5 : p.pop);

/** Größter Ort, wenn die gleichnamigen daneben nicht ins Gewicht fallen; sonst null. */
const dominant = (list: Place[], key: string): Place | null => {
  // Die Größe eines Namensvetters ohne Eintrag ist unbekannt: Dann entscheidet nur ein Hinweis im Text
  if (list.length > 1 && list.some((p) => p.unplaced)) return null;
  const sorted = [...list].sort((a, b) => weight(b) - weight(a));
  const top = sorted.find((p) => p.country === PREFERRED[key]) ?? sorted[0];
  if (PREFERRED[key] === top.country) return top;
  const second = sorted.find((p) => far(p, top));
  if (!second) return top;
  const ratio = weight(top) / Math.max(1, second.pop);
  return ratio >= 20 || (ratio >= 8 && second.pop < 500) ? top : null;
};

/**
 * Sucht den Ort, um den es in einem kurzen Text geht. Vorsichtig ausgelegt: Bei Zweifel kommt eine gröbere `precision`
 * (Land oder Region) oder `null`. Nennt ein Text mehrere Orte, gewinnt der mit Ortsangabe („in Kiel“) vor bloßer Nennung.
 */
export const locate = (text: string, opts: LocateOptions = {}): Located | null => {
  if (!index) throw new Error('Ortsverzeichnis nicht geladen: zuerst `await loadGazetteer()` aufrufen');
  const ix = index;
  const within = admin1Set(opts.admin1);
  const only = opts.country?.trim().toUpperCase() || (within ? countryOf(within) : null);
  /** Liegt der Ort in der vorgegebenen Region? Länder ohne Ort (`null`) prüft `only`. */
  const inside = (p: Place | null) => !within || !p || within.has(p.region);
  // Mit `admin1` wird unter gleichnamigen Orten nur innerhalb gewählt. Gibt es den Namen nur außerhalb, zählt der Ort dort weiter
  // als Nennung (`outside`): Er kann nie Ergebnis sein, macht es aber gröber („Kiel/Hamburg“ ist kein Ereignis in Kiel).
  const tokens: Token[] = [...text.matchAll(TOKEN)].map((m) => ({ text: m[0], key: lower(m[0]), start: m.index, end: m.index + m[0].length }));
  const upper = (t: Token | undefined) => !!t && /^\p{Lu}/u.test(t.text);

  /** Längster Eintrag ab Token i */
  const match = <T>(i: number, find: (key: string) => T | undefined): { value: T; key: string; next: number } | null => {
    for (let n = Math.min(6, tokens.length - i); n > 0; n--) {
      let joined = true;
      for (let j = i + 1; j < i + n && joined; j++) {
        const gap = text.slice(tokens[j - 1].end, tokens[j].start);
        joined = /^(?:\s|\s?[(/]|\.\s?)$/.test(gap) && (gap[0] !== '.' || tokens[j - 1].text.length <= 3);
      }
      if (!joined) continue;
      const key = tokens.slice(i, i + n).map((t) => t.key).join(' ');
      for (const k of [key, key.replace(/(?:'s|s'|'|s)$/, '')]) {
        const value = k ? find(k) : undefined;
        if (value !== undefined) return { value, key: k, next: i + n };
      }
    }
    return null;
  };
  const placesFor = (key: string) => ix.exact.get(key) ?? (/[äöü]/.test(key) ? undefined : ix.folded.get(key));

  // ---------- Hinweise aus dem ganzen Text ----------
  const hintCountries = new Set<string>();
  const hintRegions = new Set<string>();
  const hintDistricts = new Set<string>();
  if (only) hintCountries.add(only);
  for (let i = 0; i < tokens.length; i++) {
    const stem = tokens[i].key.replace(/(?<=isch)(?:e[nrsm]?)$|(?<=deutsch)(?:e[nrsm]?)$/, '');
    if (COUNTRY_ADJECTIVES[stem]) hintCountries.add(COUNTRY_ADJECTIVES[stem]);
    if (STATE_ADJECTIVES[stem]) hintRegions.add(STATE_ADJECTIVES[stem]);
    if (!upper(tokens[i])) continue;
    const c = match(i, (k) => ix.countries.get(k));
    if (c) hintCountries.add(c.value);
    const named = match(i, (k) => ix.exact.get(k))?.value ?? [];
    const ownKreis = DISTRICT_BEFORE.test(text.slice(Math.max(0, tokens[i].start - 20), tokens[i].start));
    for (const p of named) {
      if (p.type !== 'region' || p.hintOnly) continue;
      if (p.district && !ownKreis && named.some((o) => o.type === 'city')) continue; // „Essen“ ist kein Hinweis auf sich selbst
      if (p.district) hintDistricts.add(p.district);
      else hintRegions.add(p.region);
    }
  }
  const german = only === 'DE' || GERMAN.test(text);

  const mentions: Mention[] = [];
  const add = (rank: number, place: Place | null, country: string) => {
    if (!only || only === country) mentions.push({ rank, place, country, ...(inside(place) ? {} : { outside: true }) });
  };

  /**
   * Wählt unter gleichnamigen Orten; 'unclear' heißt: es gibt welche, aber keiner ist eindeutig. Mit `admin1` zuerst nur innerhalb;
   * `pick` greift erst dann auf Orte außerhalb zurück, wenn es innerhalb keinen gibt.
   */
  const choose = (found: Place[], key: string, next: number, restrict = true): { place: Place; sure: boolean } | { unclear: Place[] } | null => {
    let list = found.filter((p) => (!only || p.country === only) && (!restrict || inside(p)));
    if (!list.length) return null;
    const end = tokens[next - 1].end;

    // Namenszusatz direkt dahinter: „Frankfurt (Oder)“, „Frankfurt a. M.“
    for (let j = next; j < Math.min(next + 5, tokens.length); j++) {
      if (!EXTRA.test(text.slice(end, tokens[j].start))) break;
      const word = tokens[j].key;
      const hit = list.filter((p) => p.extra.includes(word) || (word === 'm' && p.extra[0] === 'main'));
      if (hit.length) return { place: hit.sort((a, b) => b.pop - a.pop)[0], sure: true };
    }
    // Land, Region oder Kreis direkt dahinter: „Paris, Texas“, „Burg (Dithmarschen)“
    for (let j = next; j < Math.min(next + 4, tokens.length); j++) {
      const link = text.slice(end, tokens[j].start);
      if (!QUALIFIER.test(link)) continue;
      const areas = (match(j, (k) => ix.exact.get(k))?.value ?? []).filter((p) => p.type === 'region');
      const state = match(j, (k) => ix.countries.get(k))?.value;
      if (!areas.length && !state) continue;
      const hit = list.filter((p) => p.country === state || areas.some((a) => (a.district ? a.district === p.district : a.region === p.region)));
      if (hit.length) {
        const place = dominant(hit, '');
        return place ? { place, sure: true } : { unclear: hit };
      }
      // „Springfield, Ohio“ ohne Eintrag dort: nicht auf einen anderen Ort ausweichen
      if (link.trim() && !areas.some((a) => list.some((p) => p.country === a.country))) return null;
    }
    const byDistrict = list.filter((p) => p.district && hintDistricts.has(p.district));
    if (byDistrict.length === 1) return { place: byDistrict[0], sure: true };
    const top = dominant(list, key);
    for (const narrowed of [list.filter((p) => hintRegions.has(p.region)), list.filter((p) => hintCountries.has(p.country))]) {
      if (!narrowed.length || narrowed.length === found.length) continue;
      if (top && !narrowed.includes(top)) continue; // klar bekannter Ort schlägt losen Hinweis
      list = narrowed;
      const place = dominant(list, key);
      if (place) return { place, sure: hintRegions.has(place.region) };
    }
    if (top) return { place: top, sure: false };
    // Deutscher Text: unbekannte Namensvettern im Ausland verdecken Leer (Ostfriesland) nicht
    const familiar = german ? list.filter((p) => p.country === 'DE' || p.kind) : list;
    const place = familiar.length && familiar.length < list.length ? dominant(familiar, key) : null;
    return place ? { place, sure: false } : { unclear: list };
  };

  const pick = (found: Place[], key: string, next: number) => choose(found, key, next) ?? (within ? choose(found, key, next, false) : null);

  const addUnclear = (rank: number, list: Place[]) => {
    if (rank < 4) return;
    const regions = new Set(list.map((p) => p.region));
    const countries = new Set(list.map((p) => p.country));
    const region = regions.size === 1 ? ix.regions.get([...regions][0]) : undefined;
    if (region) add(rank, region, region.country);
    else if (countries.size === 1) add(rank, null, [...countries][0]);
  };

  const cityMention = (found: Place[], key: string, i: number, next: number, listed: number) => {
    const before = text.slice(Math.max(0, tokens[i].start - 60), tokens[i].start);
    const after = text.slice(tokens[next - 1].end);
    const follower = /^\s/.test(after) ? tokens[next] : undefined;
    if (follower && NOT_A_SCENE.test(follower.text)) return;
    const dateline = HEAD.test(text.slice(0, tokens[i].start)) && DATELINE_AFTER.test(after);
    const agency = dateline && AGENCY.test(after.slice(0, 60));
    const strong = CITY_BEFORE.test(before) || ADJECTIVE_BEFORE.test(before) || (ISLANDS.has(key) && /(?:^|\s)auf\s+$/i.test(before));
    let rank = Math.max(listed, (dateline && !agency) || strong ? 4 : agency || FROM_BEFORE.test(before) ? 2 : 1);
    const prev = i > 0 && /^[\s.]+$/.test(text.slice(tokens[i - 1].end, tokens[i].start)) ? tokens[i - 1].key : '';
    if (!strong && (FIRST_NAMES.has(prev) || PERSON_OR_CLUB.has(prev))) return;

    const picked = pick(found, key, next);
    if (!picked) return;
    const sure = 'place' in picked && picked.sure;
    const word = WORDS.has(key) || HARD_WORDS.has(key);
    if (word && !sure) {
      if (HARD_WORDS.has(key) || rank < 4) return;
      // „in Halle 3“, „in Essen und Trinken“
      if (follower && (/^(?:\d+|\p{Lu})$/u.test(follower.text) || /^(?:und|oder|and|or)$/.test(follower.key))) return;
    }
    if (word && rank < 4 && sure) rank = 2;
    if (NAME_LIKE.has(key) && rank < 2) return;
    if (NAME_LIKE.has(key) && rank < 4 && upper(follower)) return;
    if ('unclear' in picked) return addUnclear(rank, picked.unclear);

    const p = picked.place;
    if (p.unplaced) {
      // Ort ohne Koordinaten: sicher ist nur sein Kreis
      const area = ix.districts.get(p.district);
      if (area && (sure || rank >= 4)) add(rank, area, 'DE');
      return;
    }
    const known = p.kind === 'c' || p.kind === 'p';
    if (p.country === 'DE') {
      if (!known && p.pop < 100 && !(sure && rank >= 2)) {
        // Kleine Orte: nur mit Ortsangabe in deutschem Text und nur, wenn es nicht viele gleichnamige Weiler gibt
        if (rank < 4 || !german) return;
        if (p.pop < 10 * p.hidden) return addUnclear(rank, [p, { ...p, region: '' }]);
      }
      if (rank < 4 && (p.kind === 'x' || p.kind === 'm') && p.pop < 1000) return;
    } else if (!known) {
      if (rank === 1 && !sure) return;
      if (rank === 2 && p.pop < 5000 && !sure) return;
      if (p.pop < 500 && !sure && !hintCountries.has(p.country)) return;
    }
    // „Berlin will …“, „Moskau: …“ meint meist die Regierung. Ein bloßer Ortsname ohne weiteren Text ist dagegen eine Ortssuche
    // (Stadtdialog, Suchfeld): Dort ist die Stadt gemeint, auch bei Hauptstädten.
    const alone = i === 0 && next === tokens.length;
    if (p.kind === 'c' && !sure && !strong && !alone && (rank === 1 || (dateline && p.country !== 'DE'))) return add(1, null, p.country);
    add(rank, p, p.country);
  };

  let seen = 0;
  let last: { end: number; rank: number } | null = null;
  for (let i = 0; i < tokens.length; i++) {
    if (mentions.length > seen) {
      last = { end: tokens[i - 1].end, rank: mentions[mentions.length - 1].rank };
      seen = mentions.length;
    }
    const t = tokens[i];
    const start = i;
    const next = tokens[i + 1];
    const adjacent = next && text.slice(t.end, next.start) === ' ';
    const stem = t.key.replace(/(?<=isch|deutsch)(?:e[nrsm]?)$/, '');
    if (COUNTRY_ADJECTIVES[stem]) {
      if (adjacent && TERRITORY.test(next.text)) add(3, null, COUNTRY_ADJECTIVES[stem]);
      continue;
    }
    if (!upper(t)) continue;
    const before = text.slice(Math.max(0, t.start - 60), t.start);
    // Aufzählung: „zwischen Hamburg und Kiel“ gilt für beide Orte
    const listed = last && /^\s*(?:,|und|and|&|\/)\s*$/.test(text.slice(last.end, t.start)) ? last.rank : 0;
    const rankArea = Math.max(listed, AREA_BEFORE.test(before) ? 4 : FROM_BEFORE.test(before) ? 2 : 1);

    const state = match(i, (k) => ix.countries.get(k));
    const places = match(i, placesFor);
    if (state && (!places || state.next >= places.next)) {
      i = state.next - 1;
      const rivals = (places?.value ?? []).filter((p) => p.type === 'region' && !p.hintOnly && p.country !== state.value);
      const rank = /(?:^|[^\p{L}])auf\s+$/iu.test(before) && state.key === 'island' ? 4 : rankArea;
      if (rivals.length && only !== state.value) {
        // „Georgia“: US-Staat oder Land im Kaukasus
        const rival = rivals.find((p) => hintCountries.has(p.country) && p.country !== state.value);
        if (rival) add(rank, rival, rival.country);
        continue;
      }
      if (rank === 1 && (DOUBTFUL_COUNTRIES.has(state.key) || NAME_LIKE.has(state.key) || /^u s|^u k$/.test(state.key))) continue;
      if (state.key === 'island' && !german) continue;
      if (rank === 1 && FIRST_NAMES.has(tokens[start - 1]?.key) && NAME_LIKE.has(state.key)) continue;
      add(rank, null, state.value);
      continue;
    }
    if (places) {
      i = places.next - 1;
      const cities = places.value.filter((p) => p.type === 'city');
      const areas = places.value.filter((p) => p.type === 'region' && !p.hintOnly);
      const district = areas.find((p) => p.district);
      if (district && (DISTRICT_BEFORE.test(before) || !cities.length)) {
        add(rankArea, district, 'DE');
        continue;
      }
      const area = areas.find((p) => !p.district);
      const named = cities.some((p) => p.kind === 'c' || p.kind === 'p' || (p.pop >= 500 && !p.extra.length));
      if (area && !named) {
        if (!NAME_LIKE.has(places.key) || rankArea === 4) add(rankArea, area, area.country);
      } else if (cities.length) cityMention(cities, places.key, start, places.next, listed);
      continue;
    }
    // „in Berlin-Mitte“: Stadtteil unbekannt, Stadt sicher
    const big = t.key.includes('-') && CITY_BEFORE.test(before) ? ix.exact.get(t.key.split('-')[0])?.filter((p) => p.type === 'city' && p.country === 'DE' && p.pop >= 500) : [];
    if (big?.length) {
      const found = pick(big, '', i + 1);
      if (found && 'place' in found) add(4, found.place, 'DE');
      continue;
    }
    // „Hamburger Hafen“
    const adjective = ix.adjectives.get(t.key);
    if (adjective && adjacent && upper(next) && !NOT_A_SCENE.test(next.text)) {
      const prev = tokens[i - 1]?.key ?? '';
      if (FIRST_NAMES.has(prev) || PERSON_OR_CLUB.has(prev)) continue;
      const found = pick(adjective, '', i + 1);
      if (!found) continue;
      if ('unclear' in found) addUnclear(4, found.unclear);
      else add(4, found.place, found.place.country);
    }
  }

  // ---------- Zusammenführen ----------
  if (!mentions.length) return null;
  const best = Math.max(...mentions.map((m) => m.rank));
  const top = mentions.filter((m) => m.rank === best);
  // Ein gleich gewichteter Ort außerhalb der vorgegebenen Region: Das Ereignis liegt nicht sicher darin
  if (top.some((m) => m.outside)) return null;
  const country = top[0].country;
  if (top.some((m) => m.country !== country)) return null;
  const at = (p: Place): Located => ({ lat: p.lat, lon: p.lon, name: p.name, precision: p.type, country: p.country });
  const cities = top.flatMap((m) => (m.place?.type === 'city' ? [m.place] : []));
  const areas = top.flatMap((m) => (m.place?.type === 'region' ? [m.place] : []));
  if (cities.length && cities.every((c) => !far(c, cities[0])) && areas.every((a) => a.region === cities[0].region)) return at(cities[0]);
  const regions = new Set([...cities, ...areas].map((p) => p.region));
  if (regions.size === 1) {
    const districts = new Set([...cities, ...areas].map((p) => p.district));
    const area = !cities.length && districts.size === 1 ? areas[0] : ix.regions.get([...regions][0]);
    if (area) return at(area);
  }
  const c = countryByIso2(country);
  return c?.lat != null && c.lon != null ? { lat: c.lat, lon: c.lon, name: c.de, precision: 'country', country } : null;
};
