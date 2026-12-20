import data from '../data/countries.json';

export interface Country {
  iso2: string;
  iso3: string;
  /** FIPS 10-4, wie GDELT es verwendet; null, wenn es keinen Code gibt */
  fips: string | null;
  de: string;
  en: string;
  /** weitere geläufige Namen */
  alt: string[];
  /** Mittelpunkt der größten Landfläche */
  lat: number | null;
  lon: number | null;
}

export const COUNTRIES: readonly Country[] = data;

const byIso2 = new Map(COUNTRIES.map((c) => [c.iso2, c]));
const byIso3 = new Map(COUNTRIES.map((c) => [c.iso3, c.iso2]));
const byFips = new Map(COUNTRIES.flatMap((c) => (c.fips ? [[c.fips, c.iso2] as const] : [])));
// Codes, die in Datensätzen vorkommen, aber nicht in der GeoNames-Ländertabelle stehen
for (const [fips, iso2] of [['GZ', 'PS'], ['RB', 'RS'], ['KV', 'XK']] as const) byFips.set(fips, iso2);
for (const [iso3, iso2] of [['ROM', 'RO'], ['ZAR', 'CD'], ['TMP', 'TL'], ['KSV', 'XK'], ['XKX', 'XK'], ['PSX', 'PS']] as const) byIso3.set(iso3, iso2);

const norm = (s: string): string =>
  s.toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^a-z]+/g, ' ').trim().replace(/^(the|der|die|das) /, '');
const byName = new Map<string, string>();
for (const c of COUNTRIES) for (const n of [c.de, c.en, ...c.alt]) if (!byName.has(norm(n))) byName.set(norm(n), c.iso2);

const code = (map: ReadonlyMap<string, string>, value: string | null | undefined): string | null => map.get(value?.trim().toUpperCase() ?? '') ?? null;

/** FIPS 10-4 → ISO 3166-1 alpha-2. Achtung: gleiche Buchstaben meinen oft andere Länder (FIPS GM = Deutschland, ISO GM = Gambia). */
export const fipsToIso2 = (fips: string | null | undefined): string | null => code(byFips, fips);
/** ISO 3166-1 alpha-3 → alpha-2, einschließlich veralteter Codes aus CAMEO/GDELT */
export const iso3ToIso2 = (iso3: string | null | undefined): string | null => code(byIso3, iso3);
/** Deutscher oder englischer Ländername → alpha-2; exakter Name, keine unscharfe Suche */
export const countryToIso2 = (name: string | null | undefined): string | null => (name ? (byName.get(norm(name)) ?? null) : null);
export const countryByIso2 = (iso2: string | null | undefined): Country | null => byIso2.get(iso2?.trim().toUpperCase() ?? '') ?? null;
