/**
 * Erzeugt gazetteer.txt und countries.json aus GeoNames (CC BY 4.0).
 *
 *   node src/core/data/build-gazetteer.mjs <Ordner mit Rohdaten> [Ausgabeordner, Standard: dieser Ordner]
 *
 * Der Ordner enthält die entpackten Dateien cities15000.txt und DE.txt sowie admin1CodesASCII.txt und countryInfo.txt
 * von https://download.geonames.org/export/dump/. Ländermittelpunkte stammen aus Natural Earth (npm-Paket world-atlas, gemeinfrei).
 * namesakes.json nennt Orte, die im erzeugten Verzeichnis fehlen; steht einer davon nach dem Lauf darin, bricht das Skript ab.
 *
 * Aufbau von gazetteer.txt (Tab-getrennt; Koordinaten in Tausendstelgrad, Einwohner in Hundert):
 *   K code name lat lon                         deutscher Kreis (Amtlicher Gemeindeschlüssel, 5 Stellen)
 *   R land.admin1 lat lon name[|Alias…]         Großregion, Position = Mittel der enthaltenen Städte (DE: amtlicher Punkt)
 *   C land                                      Land für alle folgenden Orte
 *   name admin lat lon einwohner art homonyme aliase
 *       admin: Kreis (DE) bzw. admin1 · art: ''=Ort, c=Hauptstadt, p=bekannte Stadt aus exonyms.mjs, x=Ortsteil, m=Gemeinde/Insel ohne gleichnamige Siedlung
 *       homonyme: Zahl gleichnamiger, hier nicht enthaltener Kleinstorte in Deutschland (höchstens 99)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { feature } from 'topojson-client';
import { CITY_EXONYMS, REGION_EXONYMS, DE_ISLANDS, COUNTRY_ALIASES } from './exonyms.mjs';

const raw = process.argv[2];
if (!raw) {
  console.error('Aufruf: node src/core/data/build-gazetteer.mjs <Ordner mit GeoNames-Rohdaten>');
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(process.argv[3] ?? here);
const lines = (name) => fs.readFileSync(path.join(raw, name), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.replace(/\r$/, '').split('\t'));
const entries = (block) => block.trim().split(/[|\n]/).map((e) => {
  const at = e.indexOf(' ');
  return { key: e.slice(0, at), names: e.slice(at + 1).split(',') };
});
const milli = (v) => Math.round(Number(v) * 1000);
const problems = [];

const toPlace = (f) => ({
  name: f[1], ascii: f[2], alts: f[3] ? f[3].split(',') : [], lat: +f[4], lon: +f[5], cls: f[6], code: f[7], country: f[8],
  admin1: f[10], admin3: f[12], pop: +f[14] || 0, kind: '', hidden: 0, aliases: [],
});

// ---------- Orte ----------
const SKIP = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH', 'PPLX']);
const world = lines('cities15000.txt').map(toPlace).filter((p) => p.country !== 'DE' && !SKIP.has(p.code));

const de = lines('DE.txt').map(toPlace);
const dePopulated = de.filter((p) => p.cls === 'P' && !['PPLH', 'PPLQ', 'PPLW', 'PPLCH'].includes(p.code));
const keep = (p) => p.pop > 0 || p.code.startsWith('PPLA');
const dePlaces = dePopulated.filter(keep);
const settlementNames = new Set(dePlaces.map((p) => p.name));
for (const p of dePlaces) if (p.code === 'PPLX') p.kind = 'x';
const near = (a, b) => Math.abs(a.lat - b.lat) < 0.12 && Math.abs(a.lon - b.lon) < 0.2;
/** Gleiche Gegend wie `far` in locate.ts: Gemeindepunkt und Siedlung liegen bei großen Gemeinden weiter auseinander */
const sameArea = (a, b) => Math.abs(a.lat - b.lat) < 0.25 && Math.abs(a.lon - b.lon) < 0.4;
const byName = Map.groupBy(dePlaces, (p) => p.name);
for (const p of de) {
  const municipality = p.cls === 'A' && p.code === 'ADM4' && p.pop > 0;
  const island = p.cls === 'T' && p.code === 'ISL' && DE_ISLANDS.includes(p.name);
  if (!municipality && !island) continue;
  if (island && settlementNames.has(p.name)) continue;
  if (municipality) {
    // Nur eine gleichnamige Siedlung in der Nähe ist der Sitz der Gemeinde. Eine anderswo verdeckt sie nicht mehr:
    // „Schenefeld“ (Kreis Pinneberg) fehlte, weil es ein Schenefeld im Kreis Steinburg gibt.
    // „Burg (Dithmarschen)“: die Siedlung heißt bei GeoNames nur „Burg“, der Zusatz der Gemeinde macht sie unterscheidbar
    const base = p.name.replace(/\s*[(,/].*$/, '');
    const seat = byName.get(base)?.find((s) => sameArea(s, p));
    if (seat) {
      if (/[(/]/.test(p.name)) { seat.name = p.name; seat.base = base; } // „Kiel, Landeshauptstadt“ bleibt dagegen Kiel
      continue;
    }
  }
  if (island) { p.admin3 ||= ''; p.island = true; }
  p.kind = 'm';
  dePlaces.push(p);
}
// Insel und gleichnamige Gemeinde nicht doppelt führen
for (const isl of dePlaces.filter((p) => p.island)) {
  const twin = dePlaces.find((p) => p !== isl && p.kind === 'm' && p.name === isl.name);
  if (twin) { twin.lat = isl.lat; twin.lon = isl.lon; isl.drop = true; }
}
const hidden = new Map();
for (const p of dePopulated) if (!keep(p)) hidden.set(p.name, (hidden.get(p.name) ?? 0) + 1);
for (const p of dePlaces) p.hidden = Math.min(99, hidden.get(p.base ?? p.name) ?? 0);

// Gleicher Name, gleiche Gegend: nur den größten Eintrag behalten
const dedupe = (list) => {
  const groups = new Map();
  for (const p of list) if (!p.drop) groups.set(`${p.country}:${p.name}`, [...(groups.get(`${p.country}:${p.name}`) ?? []), p]);
  return [...groups.values()].flatMap((g) => {
    const out = [];
    for (const p of g.sort((a, b) => b.pop - a.pop)) if (!out.some((q) => near(p, q))) out.push(p);
    return out;
  });
};
const places = dedupe([...dePlaces, ...world]);
for (const p of places) if (p.code === 'PPLC') p.kind = 'c';

const byCountry = Map.groupBy(places, (p) => p.country);
for (const { key, names } of entries(CITY_EXONYMS)) {
  const pool = (byCountry.get(key) ?? []).sort((a, b) => b.pop - a.pop);
  const hit = pool.find((p) => names.includes(p.name)) ?? pool.find((p) => names.some((n) => p.alts.includes(n) || p.ascii === n));
  if (!hit) { problems.push(`kein Ort für ${key} ${names.join(',')}`); continue; }
  if (hit.alias) { problems.push(`${key} ${names[0]} trifft ${hit.name} doppelt`); continue; }
  hit.alias = true;
  hit.aliases = [...new Set([...names.slice(1), hit.name])].filter((n) => n !== names[0]);
  hit.name = names[0];
  hit.kind ||= 'p';
}

// ---------- Regionen ----------
const mean = (list) => {
  // Mittel auf der Kugel, damit Regionen am 180. Längengrad stimmen
  const r = Math.PI / 180;
  let x = 0, y = 0, z = 0;
  for (const p of list) { x += Math.cos(p.lat * r) * Math.cos(p.lon * r); y += Math.cos(p.lat * r) * Math.sin(p.lon * r); z += Math.sin(p.lat * r); }
  return { lat: Math.atan2(z, Math.hypot(x, y)) / r, lon: Math.atan2(y, x) / r };
};
const regionNames = new Map(entries(REGION_EXONYMS).map((e) => [e.key, e.names]));
const byRegion = Map.groupBy(places, (p) => `${p.country}.${p.admin1}`);
const states = new Map(de.filter((p) => p.code === 'ADM1').map((p) => [`DE.${p.admin1}`, p]));
const regions = [];
for (const [code, name] of lines('admin1CodesASCII.txt')) {
  const extra = regionNames.get(code);
  regionNames.delete(code);
  const state = states.get(code);
  const members = byRegion.get(code);
  if (!state && !members) continue;
  const { lat, lon } = state ?? mean(members);
  regions.push({ code, names: extra ? [...new Set([...extra, name])] : [name], lat, lon });
}
for (const [code, names] of regionNames) problems.push(`unbekannte Region ${code} ${names[0]}`);

const districts = de.filter((p) => p.code === 'ADM3').map((p) => ({
  code: p.admin3, lat: p.lat, lon: p.lon,
  name: p.name.replace(/^(Landkreis|Kreisfreie Stadt|Stadtkreis|Kreis|Regionalverband|Städteregion|Region)\s+/, ''),
}));

// Von Hand gemeldete fehlende Orte: Kreis muss es geben, und der Ort darf nicht inzwischen selbst im Verzeichnis stehen
const districtCodes = new Set(districts.map((k) => k.code));
for (const n of JSON.parse(fs.readFileSync(path.join(here, 'namesakes.json'), 'utf8'))) {
  if (!districtCodes.has(n.district)) problems.push(`namesakes.json: unbekannter Kreis ${n.district} (${n.name})`);
  else if (places.some((p) => p.country === 'DE' && p.admin3 === n.district && (p.base ?? p.name) === n.name)) {
    problems.push(`namesakes.json: ${n.name} (Kreis ${n.district}) steht jetzt im Verzeichnis, Eintrag entfernen`);
  }
}

// ---------- Länder ----------
const atlas = JSON.parse(fs.readFileSync(path.join(here, '../../../node_modules/world-atlas/countries-50m.json'), 'utf8'));
const centers = new Map();
/** Flächenschwerpunkt des größten Teilstücks, damit Überseegebiete den Punkt nicht ins Meer ziehen. */
const centroid = (geometry) => {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let best = null;
  for (const [ring] of polys) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
      const k = x1 * y2 - x2 * y1;
      a += k; cx += (x1 + x2) * k; cy += (y1 + y2) * k;
    }
    const size = Math.abs(a) * Math.cos((cy / (3 * a)) * Math.PI / 180);
    if (a && (!best || size > best.size)) best = { size, lat: cy / (3 * a), lon: cx / (3 * a) };
  }
  return best;
};
for (const f of feature(atlas, atlas.objects.countries).features) {
  const c = centroid(f.geometry);
  if (!c) continue;
  if (f.id && !centers.has(Number(f.id))) centers.set(Number(f.id), c);
  if (f.properties.name === 'Kosovo') centers.set('XK', c);
}
const deNames = new Intl.DisplayNames('de', { type: 'region' });
const enNames = new Intl.DisplayNames('en', { type: 'region' });
const aliases = Map.groupBy(entries(COUNTRY_ALIASES), (e) => e.key);
const countries = [];
for (const f of lines('countryInfo.txt')) {
  const [iso2, iso3, numeric, fips, name] = f;
  if (iso2 === 'CS' || iso2 === 'AN') continue; // aufgelöste Staaten
  const c = centers.get(iso2 === 'XK' ? 'XK' : Number(numeric)) ?? (byCountry.has(iso2) ? mean(byCountry.get(iso2)) : null);
  const extra = (aliases.get(iso2) ?? []).flatMap((e) => e.names);
  const all = new Set([extra[0] ?? deNames.of(iso2), deNames.of(iso2), enNames.of(iso2), name, ...extra]);
  const [deName, ...rest] = all;
  // Länder über der Datumsgrenze: Der Flächenschwerpunkt der größten Fläche liegt dort falsch (RU bei 193° O, FJ im Atlantik).
  const fixed = { RU: { lat: 61.524, lon: 105.319 }, FJ: { lat: -17.713, lon: 178.065 } }[iso2];
  const at = fixed ?? c;
  countries.push({ iso2, iso3, fips: fips || null, de: deName, en: enNames.of(iso2), alt: rest.filter((n) => n !== enNames.of(iso2)), lat: at ? +at.lat.toFixed(3) : null, lon: at ? +at.lon.toFixed(3) : null });
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// ---------- Ausgabe ----------
const out = [
  '# Ortsverzeichnis, aufbereitet aus GeoNames (https://www.geonames.org/), Lizenz CC BY 4.0. Erzeugt mit build-gazetteer.mjs, nicht von Hand ändern.',
  ...districts.map((k) => ['K', k.code, k.name, milli(k.lat), milli(k.lon)].join('\t')),
  ...regions.map((r) => ['R', r.code, milli(r.lat), milli(r.lon), r.names.join('|')].join('\t')),
];
for (const [country, list] of [...Map.groupBy(places, (p) => p.country)].sort(([a], [b]) => (a < b ? -1 : 1))) {
  out.push(`C\t${country}`);
  for (const p of list.sort((a, b) => b.pop - a.pop)) {
    const pop = p.pop ? Math.max(1, Math.round(p.pop / 100)) : 0;
    const admin = country === 'DE' ? p.admin3 || `.${p.admin1}` : p.admin1;
    out.push([p.name, admin, milli(p.lat), milli(p.lon), pop, p.kind, p.hidden || '', p.aliases.join('|')].join('\t').replace(/\t+$/, ''));
  }
}
fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(path.join(target, 'gazetteer.txt'), out.join('\n') + '\n');
fs.writeFileSync(path.join(target, 'countries.json'), `[\n${countries.map((c) => JSON.stringify(c)).join(',\n')}\n]\n`);
console.log(`${places.length} Orte (${byCountry.get('DE').length} in DE), ${regions.length} Regionen, ${districts.length} Kreise, ${countries.length} Länder`);
console.log(`gazetteer.txt ${(fs.statSync(path.join(target, 'gazetteer.txt')).size / 1e6).toFixed(2)} MB`);
console.log('ohne Mittelpunkt:', countries.filter((c) => c.lat == null).map((c) => c.iso2).join(' ') || 'keine');
