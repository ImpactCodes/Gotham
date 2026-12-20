/**
 * Kartenobjekte der Infrastruktur-Ebenen (07.6). `GeoItem.id` ist `quelle:kennung`. Länderwerte stehen am Landesmittelpunkt
 * (`props.precision: 'country'`) und sind keine Ortsangabe eines Ereignisses. Es gibt keine selbst erdachten Schweregrade:
 * Schwere 2 heißt „laut Quelle andauernd", 1 „laut Quelle beendet", sonst 0.
 */
import { locale, tr } from '@/core/i18n';
import { countryByIso2, iso3ToIso2 } from '@/core/parse/countries';
import type { GeoItem } from '@/core/types';
import type { Port } from '@/modules/maritime/logic/types';
import type { Chokepoint, ChokepointDay, OutageEvent, PowerCountry, PowerSnapshot, RadarOutage } from './types';

const nf = (n: number, digits = 0) => n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Geldbetrag in US-Dollar, gerundet: „5,05 Bio. US-$" / „USD 5.05 tn" */
export function moneyText(v: number): string {
  const steps: [number, string, string][] = [[1e12, 'Bio.', 'tn'], [1e9, 'Mrd.', 'bn'], [1e6, 'Mio.', 'm']];
  const s = steps.find(([f]) => Math.abs(v) >= f);
  if (!s) return tr(`${nf(v)} US-$`, `USD ${nf(v)}`);
  const x = nf(v / s[0], 2);
  return tr(`${x} ${s[1]} US-$`, `USD ${x} ${s[2]}`);
}

const gw = (mw: number) => `${nf(mw / 1000, 1)} GW`;
const dateTime = (t: number) => new Date(t).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });

function centre(iso2: string) {
  const c = countryByIso2(iso2);
  return c && c.lat != null && c.lon != null ? c : null;
}
const countryName = (iso2: string, fallback: string) => {
  const c = countryByIso2(iso2);
  return c ? tr(c.de, c.en) : fallback;
};

/* ── Wirtschaftszentren (BIP je Land) ─────────────────────────────────── */
export interface GdpEntry { iso2: string; iso3: string; name: string; year: string; valueUsd: number; rank: number }

export function gdpItem(e: GdpEntry, fetchedAt: number): GeoItem | null {
  const c = centre(e.iso2);
  if (!c) return null;
  return {
    id: `worldbank:gdp:${e.iso2}`, layerId: 'economic-centers', lat: c.lat!, lon: c.lon!, title: countryName(e.iso2, e.name),
    summary: tr(`BIP ${moneyText(e.valueUsd)} (${e.year}, Rang ${e.rank}) · Länderwert am Landesmittelpunkt`, `GDP ${moneyText(e.valueUsd)} (${e.year}, rank ${e.rank}) · country value at the country centre`),
    category: 'gdp', fetchedAt, country: e.iso2, sourceId: 'worldbank', sourceName: 'Weltbank', value: e.valueUsd, unit: 'USD',
    url: `https://data.worldbank.org/indicator/NY.GDP.MKTP.CD?locations=${e.iso2}`,
    props: { icon: 'diamond', precision: 'country', indicator: 'NY.GDP.MKTP.CD', year: e.year, gdpUsd: e.valueUsd, rank: e.rank, iso3: e.iso3 },
  };
}

/* ── Handelshäfen ─────────────────────────────────────────────────────── */
/** Anläufe von Frachtschiffen laut PortWatch (Container, Massengut, Stückgut, Ro-Ro, Tanker) */
export const cargoCalls = (p: Port): number | null => {
  const c = p.vesselCount;
  const parts = [c.container, c.dryBulk, c.generalCargo, c.roro, c.tanker].filter((x): x is number => x != null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
};

/** Dieselbe Kennung wie in der Hafen-Ebene der Schifffahrt (`maritime-ports`), damit die Laufzeit Dubletten erkennt */
export function tradePortItem(p: Port): GeoItem {
  const calls = cargoCalls(p);
  const share = (v: number | null, de: string, en: string) => (v == null ? null : tr(`${de} ${nf(v, 2)} %`, `${en} ${nf(v, 2)} %`));
  return {
    id: p.id, layerId: 'trade-ports', lat: p.lat, lon: p.lon, title: p.name,
    summary: [p.country, p.locode, calls != null ? tr(`${nf(calls)} Frachtanläufe`, `${nf(calls)} cargo calls`) : null,
      share(p.shareImportPct, 'Anteil am Seeimport des Landes', 'share of national seaborne imports'),
      share(p.shareExportPct, 'am Seeexport', 'of seaborne exports')].filter(Boolean).join(' · '),
    category: 'trade-port', fetchedAt: p.fetchedAt, country: p.iso2 ?? undefined, sourceId: 'imf-portwatch', sourceName: 'IMF PortWatch',
    value: calls ?? undefined, unit: calls != null ? tr('Anläufe', 'calls') : undefined,
    props: {
      icon: 'anchor', portId: p.portId, locode: p.locode, cargoCalls: calls, vesselCount: p.vesselCount, industries: p.industries,
      shareImportPct: p.shareImportPct, shareExportPct: p.shareExportPct, continent: p.continent,
    },
  };
}

/* ── Energieinfrastruktur (aggregiert) ────────────────────────────────── */
export const FUEL_LABEL: Record<string, { de: string; en: string }> = {
  Coal: { de: 'Kohle', en: 'Coal' }, Gas: { de: 'Erdgas', en: 'Gas' }, Oil: { de: 'Öl', en: 'Oil' }, Nuclear: { de: 'Kernenergie', en: 'Nuclear' },
  Hydro: { de: 'Wasserkraft', en: 'Hydro' }, Wind: { de: 'Wind', en: 'Wind' }, Solar: { de: 'Solar', en: 'Solar' }, Biomass: { de: 'Biomasse', en: 'Biomass' },
  Geothermal: { de: 'Geothermie', en: 'Geothermal' }, Waste: { de: 'Abfall', en: 'Waste' }, Storage: { de: 'Speicher', en: 'Storage' },
  Cogeneration: { de: 'Kraft-Wärme-Kopplung', en: 'Cogeneration' }, Petcoke: { de: 'Petrolkoks', en: 'Petcoke' },
  'Wave and Tidal': { de: 'Wellen und Gezeiten', en: 'Wave and tidal' }, Other: { de: 'Sonstige', en: 'Other' },
};

export function powerCountryItem(c: PowerCountry, fetchedAt: number): GeoItem | null {
  const iso2 = iso3ToIso2(c.iso3);
  const at = iso2 ? centre(iso2) : null;
  if (!iso2 || !at || c.capacityMw <= 0) return null;
  const top = Object.entries(c.byFuel).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([f, mw]) => `${FUEL_LABEL[f] ? tr(FUEL_LABEL[f].de, FUEL_LABEL[f].en) : f} ${nf((mw / c.capacityMw) * 100)} %`);
  return {
    id: `wri-gppd:${c.iso3}`, layerId: 'energy-infrastructure', lat: at.lat!, lon: at.lon!, title: tr(`${countryName(iso2, c.name)}: Kraftwerkskapazität`, `${countryName(iso2, c.name)}: power plant capacity`),
    summary: tr(
      `${gw(c.capacityMw)} in ${nf(c.plants)} erfassten Kraftwerken · ${top.join(', ')} · Stand ${c.dataYear ?? 'unbekannt'} (WRI, nicht mehr gepflegt)`,
      `${gw(c.capacityMw)} in ${nf(c.plants)} recorded plants · ${top.join(', ')} · as of ${c.dataYear ?? 'unknown'} (WRI, no longer maintained)`,
    ),
    category: 'power-capacity', fetchedAt, country: iso2, sourceId: 'wri-gppd', sourceName: 'WRI Global Power Plant Database',
    value: c.capacityMw, unit: 'MW',
    props: { icon: 'bolt', precision: 'country', aggregated: true, plants: c.plants, capacityMw: c.capacityMw, byFuelMw: c.byFuel, dataYear: c.dataYear, iso3: c.iso3 },
  };
}

/* ── Stromversorgungslage ─────────────────────────────────────────────── */
const SIGNAL: Record<number, { de: string; en: string }> = { 0: { de: 'rot', en: 'red' }, 1: { de: 'gelb', en: 'yellow' }, 2: { de: 'grün', en: 'green' } };

export function powerItem(s: PowerSnapshot, fetchedAt: number): GeoItem | null {
  const c = centre(s.country);
  if (!c) return null;
  const parts = [
    s.loadMw != null ? tr(`Last ${gw(s.loadMw)}`, `Load ${gw(s.loadMw)}`) : null,
    s.renewableSharePct != null ? tr(`Erneuerbare ${nf(s.renewableSharePct)} % der Last`, `Renewables ${nf(s.renewableSharePct)} % of load`) : null,
    s.crossBorderMw != null ? (s.crossBorderMw < 0 ? tr(`Nettoexport ${gw(-s.crossBorderMw)}`, `Net export ${gw(-s.crossBorderMw)}`) : tr(`Nettoimport ${gw(s.crossBorderMw)}`, `Net import ${gw(s.crossBorderMw)}`)) : null,
    s.signal != null && SIGNAL[s.signal] ? tr(`Ökostrom-Ampel ${SIGNAL[s.signal].de}${s.substitute ? ' (Ersatzwerte)' : ''}`, `Green power signal ${SIGNAL[s.signal].en}${s.substitute ? ' (substitute values)' : ''}`) : null,
    tr(`Stand ${dateTime(s.at)}`, `as of ${dateTime(s.at)}`),
  ].filter(Boolean);
  return {
    id: `energy-charts:power:${s.country}`, layerId: 'power-supply', lat: c.lat!, lon: c.lon!, title: tr(`${countryName(s.country, s.country)}: Stromversorgung`, `${countryName(s.country, s.country)}: power supply`),
    summary: parts.join(' · '), category: 'power', eventTime: s.at, fetchedAt, country: s.country, sourceId: 'energy-charts', sourceName: 'Energy-Charts (Fraunhofer ISE)',
    value: s.loadMw ?? undefined, unit: 'MW', url: 'https://www.energy-charts.info/charts/power/chart.htm?l=de&c=DE',
    props: { icon: 'bolt', precision: 'country', ...s, signalNote: tr('Die Ampel zeigt den Anteil erneuerbarer Energien, nicht die Versorgungssicherheit.', 'The signal shows the renewable share, not supply security.') },
  };
}

/* ── Internetstörungen ────────────────────────────────────────────────── */
const DATASOURCE: Record<string, { de: string; en: string }> = {
  bgp: { de: 'BGP-Routen', en: 'BGP routes' }, 'ping-slash24': { de: 'aktive Messung', en: 'active probing' },
  'merit-nt': { de: 'Darknet-Verkehr', en: 'darknet traffic' }, gtr: { de: 'Google-Verkehr', en: 'Google traffic' },
};
/** Ende innerhalb dieser Frist vor dem Abruf: als andauernd betrachtet (IODA misst in 5- bis 10-Minuten-Schritten) */
export const ONGOING_MS = 30 * 60_000;

/** Ereignisse eines Landes zu einem Objekt zusammengefasst (verschiedene Messverfahren melden dieselbe Störung) */
export function outageItems(events: OutageEvent[], fetchedAt: number): GeoItem[] {
  const by = new Map<string, OutageEvent[]>();
  for (const e of events) by.set(e.country, [...(by.get(e.country) ?? []), e]);
  return [...by].flatMap(([iso2, list]): GeoItem[] => {
    const c = centre(iso2);
    if (!c) return [];
    const start = Math.min(...list.map((e) => e.start));
    const end = Math.max(...list.map((e) => e.end));
    const ongoing = fetchedAt - end <= ONGOING_MS;
    const scores = list.map((e) => e.score).filter((x): x is number => x != null);
    const sources = [...new Set(list.map((e) => e.datasource))];
    const how = sources.map((d) => (DATASOURCE[d] ? tr(DATASOURCE[d].de, DATASOURCE[d].en) : d)).join(', ');
    const hours = Math.max(1, Math.round((end - start) / 3_600_000));
    return [{
      id: `ioda:${iso2}:${Math.round(start / 1000)}`, layerId: 'internet-outages', lat: c.lat!, lon: c.lon!,
      title: tr(`Internetstörung: ${countryName(iso2, list[0].name)}`, `Internet outage: ${countryName(iso2, list[0].name)}`),
      summary: tr(
        `${ongoing ? 'andauernd' : 'beendet'} · seit ${dateTime(start)} (${hours} h) · erkannt über ${how} · statistische Auffälligkeit, keine bestätigte Abschaltung`,
        `${ongoing ? 'ongoing' : 'ended'} · since ${dateTime(start)} (${hours} h) · detected via ${how} · statistical anomaly, not a confirmed shutdown`,
      ),
      severity: ongoing ? 2 : 1, status: ongoing ? 'ongoing' : 'ended', category: 'internet-outage', eventTime: start, fetchedAt, country: iso2,
      sourceId: 'ioda', sourceName: 'IODA (Georgia Tech)', value: scores.length ? Math.max(...scores) : undefined,
      // Ohne Einheit stünde die rohe Kennzahl (live z. B. 71510,67) wie ein Messwert da; es ist IODAs dimensionsloser Auffälligkeitswert
      unit: scores.length ? tr('IODA-Wert', 'IODA score') : undefined,
      url: `https://ioda.inetintel.cc.gatech.edu/country/${iso2}`,
      props: {
        icon: 'warning', precision: 'country', start, end, ongoing, datasources: sources, maxScore: scores.length ? Math.max(...scores) : null,
        events: list.map((e) => ({ datasource: e.datasource, method: e.method, start: e.start, end: e.end, score: e.score })),
      },
    }];
  });
}

export function radarItems(list: RadarOutage[], fetchedAt: number): GeoItem[] {
  return list.flatMap((o) => o.countries.flatMap((iso2): GeoItem[] => {
    const c = centre(iso2);
    if (!c) return [];
    const ongoing = o.end == null;
    return [{
      id: `cloudflare-radar:${o.id}:${iso2}`, layerId: 'internet-outages-radar', lat: c.lat!, lon: c.lon!,
      title: tr(`Internetausfall: ${countryName(iso2, iso2)}`, `Internet outage: ${countryName(iso2, iso2)}`),
      summary: [ongoing ? tr('andauernd', 'ongoing') : tr(`bis ${dateTime(o.end!)}`, `until ${dateTime(o.end!)}`), tr(`seit ${dateTime(o.start)}`, `since ${dateTime(o.start)}`),
        o.cause, o.type, o.description].filter(Boolean).join(' · '),
      severity: ongoing ? 2 : 1, status: ongoing ? 'ongoing' : 'ended', category: 'internet-outage', eventTime: o.start, fetchedAt, country: iso2,
      sourceId: 'cloudflare-radar', sourceName: 'Cloudflare Radar', url: o.url ?? 'https://radar.cloudflare.com/outage-center',
      props: { icon: 'warning', precision: 'country', cause: o.cause, outageType: o.type, asns: o.asns, start: o.start, end: o.end, annotationId: o.id },
    }];
  }));
}

/* ── Handelsengpässe ──────────────────────────────────────────────────── */
export interface ChokepointStats {
  latestDate: string | null;
  /** Mittel der Durchfahrten je Tag über die letzten 7 Tage bis `latestDate` */
  avg7: number | null;
  /** Mittel der 7 Tage davor */
  prev7: number | null;
  changePct: number | null;
  /** Tage mit Wert in beiden Fenstern (höchstens 7) */
  days: [number, number];
  latest: ChokepointDay | null;
}

/** Vergleich der letzten sieben Tage mit den sieben Tagen davor; ohne volle Fenster keine Veränderung */
export function chokepointStats(days: ChokepointDay[], portId: string): ChokepointStats {
  const own = days.filter((d) => d.portId === portId && d.nTotal != null).sort((a, b) => a.date.localeCompare(b.date));
  const latest = own.at(-1) ?? null;
  if (!latest) return { latestDate: null, avg7: null, prev7: null, changePct: null, days: [0, 0], latest: null };
  const end = Date.parse(`${latest.date}T00:00:00Z`);
  const inWindow = (from: number, to: number) => own.filter((d) => { const t = Date.parse(`${d.date}T00:00:00Z`); return t > from && t <= to; });
  const a = inWindow(end - 7 * 86_400_000, end);
  const b = inWindow(end - 14 * 86_400_000, end - 7 * 86_400_000);
  const mean = (l: ChokepointDay[]) => (l.length ? l.reduce((s, d) => s + d.nTotal!, 0) / l.length : null);
  const avg7 = mean(a), prev7 = mean(b);
  const full = a.length === 7 && b.length === 7;
  return {
    latestDate: latest.date, avg7, prev7, changePct: full && prev7 ? ((avg7! - prev7) / prev7) * 100 : null, days: [a.length, b.length], latest,
  };
}

export function chokepointItem(cp: Chokepoint, stats: ChokepointStats, fetchedAt: number): GeoItem {
  const s = stats;
  const parts = s.avg7 != null
    ? [
      tr(`Ø ${nf(s.avg7, 1)} Durchfahrten/Tag in den 7 Tagen bis ${s.latestDate}`, `avg ${nf(s.avg7, 1)} transits/day in the 7 days to ${s.latestDate}`),
      s.changePct != null
        ? tr(`${s.changePct >= 0 ? '+' : '−'}${nf(Math.abs(s.changePct), 1)} % gegenüber den 7 Tagen davor`, `${s.changePct >= 0 ? '+' : '−'}${nf(Math.abs(s.changePct), 1)} % vs. the 7 days before`)
        : tr(`keine Veränderung berechnet (Tage mit Wert: ${s.days[0]} und ${s.days[1]} von 7)`, `no change computed (days with value: ${s.days[0]} and ${s.days[1]} of 7)`),
    ]
    : [tr('keine Tageswerte im Abruf', 'no daily values in the request')];
  return {
    id: `imf-portwatch:${cp.portId}`, layerId: 'trade-chokepoints', lat: cp.lat, lon: cp.lon, title: cp.name, summary: parts.join(' · '),
    category: 'chokepoint', eventTime: s.latestDate ? Date.parse(`${s.latestDate}T00:00:00Z`) : undefined, fetchedAt,
    sourceId: 'imf-portwatch', sourceName: 'IMF PortWatch', value: s.avg7 ?? undefined, unit: tr('Durchfahrten/Tag', 'transits/day'),
    url: 'https://portwatch.imf.org/', props: {
      icon: 'diamond', portId: cp.portId, latestDate: s.latestDate, avg7: s.avg7, prev7: s.prev7, changePct: s.changePct, daysInWindows: s.days,
      latest: s.latest, vesselCountTotal: cp.vesselCountTotal, derived: true,
    },
  };
}
