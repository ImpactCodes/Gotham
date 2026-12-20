/** Ladefunktionen und Sperrgründe der Infrastruktur-Ebenen (`src/layers/infrastructure.layers.ts`, Anforderung 07.6). */
import { tr } from '@/core/i18n';
import { countryByIso2 } from '@/core/parse/countries';
import { isAbort, useSources } from '@/core/source';
import type { Bi, GeoItem, LayerContext, RasterSpec } from '@/core/types';
import { portIndex } from '@/modules/maritime/logic/ports';
import { fetchEnergyChartsPower, fetchEnergyChartsSignal, fetchPowerPlants } from '@/sources/energy.source';
import { fetchIodaEvents, fetchRadarOutages } from '@/sources/internet.source';
import { fetchWorldBankAll } from '@/sources/statistics.source';
import { checkRailTiles, fetchChokepoints, fetchRecentChokepointDays, RAIL_TILES } from '@/sources/trade.source';
import {
  cargoCalls, chokepointItem, chokepointStats, gdpItem, outageItems, powerCountryItem, powerItem, radarItems, tradePortItem,
} from './items';
import type { parseEnergyChartsPower, parseEnergyChartsSignal } from './parse';
import { DAY, isoDay } from './period';
import type { OutageEvent, PowerSnapshot } from './types';

type Ctx = Pick<LayerContext, 'signal'> & Partial<Pick<LayerContext, 'from' | 'to'>>;

/* ── Ebenen ohne freie, belegte Datengrundlage ────────────────────────── */
export const NO_DATA: Record<'industrial' | 'routes' | 'energySupply', Bi> = {
  industrial: {
    de: 'Keine geprüfte freie Quelle: Industriegebiete stehen in OpenStreetMap (landuse=industrial), eine Abfrage darüber ist aber nicht geprüft (Bericht D), und Overpass war bei der Prüfung für Deutschland nicht nutzbar. Eine handgepflegte Liste wäre erfunden; die Ebene bleibt deshalb leer.',
    en: 'No verified free source: industrial areas are in OpenStreetMap (landuse=industrial), but a query for them is not verified (report D), and Overpass was not usable for Germany during verification. A hand-made list would be invented; the layer therefore stays empty.',
  },
  routes: {
    de: 'Keine geprüfte freie Quelle für Linien internationaler Handelswege (Bericht D). Verwandte Ebenen: „Öffentliche Schifffahrtsrouten" (Fahrwasser und Verkehrstrennungsgebiete aus OpenSeaMap), „Internationale Handelsengpässe" (Durchfahrten an Kanälen und Meerengen) und „Handelshäfen".',
    en: 'No verified free source for lines of international trade routes (report D). Related layers: "Public shipping routes" (fairways and traffic separation schemes from OpenSeaMap), "International trade chokepoints" (transits at canals and straits) and "Trade ports".',
  },
  energySupply: {
    de: 'Gasspeicherstände (AGSI+, Gas Infrastructure Europe) gibt es nur mit kostenlosem Schlüssel, und im Kern ist dafür kein Schlüsselplatz angelegt. Die Lage der Stromversorgung zeigt die Ebene „Stromversorgungslage".',
    en: 'Gas storage levels (AGSI+, Gas Infrastructure Europe) require a free key, and the core has no key slot for it. The power supply situation is shown by the layer "Power supply situation".',
  },
};

/** Cloudflare Radar: Grund statt Abruf, solange kein Schlüssel hinterlegt oder die Quelle abgeschaltet ist */
export function radarGate(): Bi | null {
  const s = useSources.getState().byId['cloudflare-radar'];
  if (!s) return null;
  if (s.missingSecrets.length) {
    return {
      de: 'Schlüssel fehlt: In Cloudflare ein kostenloses API-Token mit Leserecht für Radar anlegen und in den Einstellungen als Schlüssel „cloudflare" hinterlegen. Ohne Token zeigt die Ebene „Internetstörungen" die Erkennung von IODA.',
      en: 'Key missing: create a free API token with Radar read permission in Cloudflare and store it in the settings as key "cloudflare". Without a token the layer "Internet outages" shows the IODA detection.',
    };
  }
  if (!s.enabled) return { de: 'Cloudflare Radar ist im Quellenmanager abgeschaltet.', en: 'Cloudflare Radar is switched off in the source manager.' };
  return null;
}

/* ── Wirtschaftszentren ───────────────────────────────────────────────── */
/** Länder nach BIP (jüngster Jahreswert der letzten sechs Jahre); Ländergruppen der Weltbank entfallen */
export async function gdpLayer(ctx: Ctx): Promise<GeoItem[]> {
  const year = new Date().getUTCFullYear();
  const r = await fetchWorldBankAll('NY.GDP.MKTP.CD', year - 6, year, { signal: ctx.signal });
  const latest = new Map<string, (typeof r.rows)[number]>();
  for (const row of r.rows) {
    if (row.value == null || !row.iso2 || !countryByIso2(row.iso2)) continue;
    const prev = latest.get(row.iso2);
    if (!prev || row.t > prev.t) latest.set(row.iso2, row);
  }
  return [...latest.values()].sort((a, b) => b.value! - a.value!)
    .map((row, i) => gdpItem({ iso2: row.iso2!, iso3: row.iso3, name: row.country, year: row.year, valueUsd: row.value!, rank: i + 1 }, r.fetchedAt))
    .filter((i): i is GeoItem => !!i);
}

/* ── Handelshäfen ─────────────────────────────────────────────────────── */
/** Häfen der PortWatch-Datenbank mit Frachtanläufen; gemeinsamer Abruf mit der Hafen-Ebene der Schifffahrt */
export async function tradePortsLayer(ctx: Ctx): Promise<GeoItem[]> {
  const index = await portIndex(ctx.signal);
  return index.all.filter((p) => (cargoCalls(p) ?? 0) > 0).map(tradePortItem);
}

/* ── Energieinfrastruktur ─────────────────────────────────────────────── */
export async function powerPlantsLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await fetchPowerPlants({ signal: ctx.signal });
  return r.data.map((c) => powerCountryItem(c, r.fetchedAt)).filter((i): i is GeoItem => !!i);
}

/* ── Stromversorgungslage ─────────────────────────────────────────────── */
const NOT_GENERATION = /^(load|residual load|renewable share|cross border|.*consumption)/i;

/** Letzte Viertelstunde mit Lastwert; Ampel zum selben Zeitpunkt oder davor */
export function powerSnapshot(
  power: ReturnType<typeof parseEnergyChartsPower>, signal: ReturnType<typeof parseEnergyChartsSignal> | null, country: string, now = Date.now(),
): PowerSnapshot | null {
  const load = power.types.Load;
  let i = -1;
  for (let k = power.times.length - 1; k >= 0; k--) {
    if (power.times[k] <= now && (load ? load[k] != null : Object.values(power.types).some((v) => v[k] != null))) { i = k; break; }
  }
  if (i < 0) return null;
  const at = power.times[i];
  const pick = (name: string) => power.types[name]?.[i] ?? null;
  const generationMw: Record<string, number> = {};
  for (const [name, values] of Object.entries(power.types)) {
    const v = values[i];
    if (v != null && !NOT_GENERATION.test(name)) generationMw[name] = v;
  }
  let j = -1;
  if (signal) for (let k = signal.times.length - 1; k >= 0; k--) if (signal.times[k] <= Math.max(at, now) && signal.signal[k] != null) { j = k; break; }
  return {
    country, at, loadMw: pick('Load'), residualLoadMw: pick('Residual load'), renewableSharePct: pick('Renewable share of load'),
    crossBorderMw: pick('Cross border electricity trading'), signal: j >= 0 ? signal!.signal[j] : null, signalSharePct: j >= 0 ? signal!.share[j] : null,
    signalAt: j >= 0 ? signal!.times[j] : null, substitute: !!signal?.substitute, generationMw,
  };
}

export interface PowerSupplyResult {
  /** null: Energy-Charts lieferte für die letzten 24 Stunden keinen Lastwert (keine Treffer, kein Fehler) */
  snapshot: PowerSnapshot | null;
  fetchedAt: number;
  stale: boolean;
  /** Ökostrom-Ampel nicht abrufbar (der Rest gilt trotzdem); null, wenn sie ankam */
  signalError: string | null;
}

/**
 * Stromversorgung jetzt (Deutschland, Energy-Charts): Last, Erzeugung je Träger, Anteil Erneuerbarer, Außenhandel, Ökostrom-Ampel.
 * Ohne Kartenebene (Wunsch U10). Wirft, wenn die Erzeugungsdaten nicht abrufbar sind; ein Ausfall der Ampel steht in `signalError`.
 */
export async function powerSupplySnapshot(opts: { signal?: AbortSignal; now?: number } = {}): Promise<PowerSupplyResult> {
  const now = opts.now ?? Date.now();
  const [power, signal] = await Promise.allSettled([
    fetchEnergyChartsPower('DE', isoDay(now - DAY), isoDay(now), { signal: opts.signal }),
    fetchEnergyChartsSignal('DE', { signal: opts.signal }),
  ]);
  if (power.status === 'rejected') throw power.reason;
  if (signal.status === 'rejected' && isAbort(signal.reason)) throw signal.reason;
  return {
    snapshot: powerSnapshot(power.value.data, signal.status === 'fulfilled' ? signal.value.data : null, 'DE', now),
    fetchedAt: power.value.fetchedAt, stale: power.value.stale || (signal.status === 'fulfilled' && signal.value.stale),
    signalError: signal.status === 'rejected' ? (signal.reason instanceof Error ? signal.reason.message : String(signal.reason)) : null,
  };
}

/** Deutschland, eine Momentaufnahme; die Ampel ist Zusatz, ihr Ausfall wird im Objekt genannt statt die Ebene zu stören */
export async function powerSupplyLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await powerSupplySnapshot({ signal: ctx.signal });
  if (!r.snapshot) return [];
  const item = powerItem(r.snapshot, r.fetchedAt);
  if (!item) return [];
  if (r.signalError) {
    item.props = { ...item.props, signalError: r.signalError };
    item.summary = `${item.summary} · ${tr('Ökostrom-Ampel nicht abrufbar', 'green power signal unavailable')}`;
  }
  return [item];
}

/* ── Internetstörungen ────────────────────────────────────────────────── */
export interface OutagesResult {
  /** IODA-Erkennungen je Land: automatisch erkannt, nicht bestätigt */
  events: OutageEvent[];
  /** tatsächlich abgefragter Zeitraum (mindestens eine Stunde, höchstens sieben Tage, endet spätestens jetzt) */
  from: number; to: number;
  fetchedAt: number;
  stale: boolean;
}

/** Abgefragter Zeitraum: mindestens eine Stunde, höchstens sieben Tage, nicht in der Zukunft */
export function outageWindow(from: number | null | undefined, to: number | null | undefined, now = Date.now()): { from: number; to: number } {
  const end = Math.min(now, to && to > 0 ? to : now);
  const start = from && from > 0 ? Math.min(end - 3_600_000, Math.max(from, end - 7 * DAY)) : end - DAY;
  return { from: start, to: end };
}

/**
 * Internetstörungen im Zeitraum (IODA), ohne Kartenebene (Wunsch U10). Erkennungen sind unbestätigt; bestätigte Meldungen gibt es
 * nur von Cloudflare Radar (Ebene `internet-outages-radar`, mit Schlüssel).
 */
export async function outages(from: number, to: number, opts: { signal?: AbortSignal; now?: number } = {}): Promise<OutagesResult> {
  const w = outageWindow(from, to, opts.now);
  const r = await fetchIodaEvents(w.from, w.to, { signal: opts.signal });
  return { events: r.data, ...w, fetchedAt: r.fetchedAt, stale: r.stale };
}

/** Zeitfenster der Zeitleiste, mindestens eine Stunde, höchstens sieben Tage; ohne Angabe die letzten 24 Stunden */
export async function outagesLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await outages(ctx.from ?? 0, Date.now(), { signal: ctx.signal });
  return outageItems(r.events, r.fetchedAt);
}

export async function radarLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await fetchRadarOutages(100, { signal: ctx.signal });
  return radarItems(r.data, r.fetchedAt);
}

/* ── Handelsengpässe ──────────────────────────────────────────────────── */
export async function chokepointsLayer(ctx: Ctx): Promise<GeoItem[]> {
  const [cps, days] = await Promise.all([fetchChokepoints({ signal: ctx.signal }), fetchRecentChokepointDays(1000, { signal: ctx.signal })]);
  const fetchedAt = Math.min(cps.fetchedAt, days.fetchedAt);
  return cps.data.list.map((cp) => chokepointItem(cp, chokepointStats(days.data.days, cp.portId), fetchedAt));
}

/* ── Öffentliche Verkehrsverbindungen ─────────────────────────────────── */
/** Prüft eine Kachel über den Kern; scheitert sie, steht die Ebene mit Grund auf Fehler statt leere Kacheln zu zeigen */
export async function railRaster(): Promise<RasterSpec> {
  await checkRailTiles();
  return {
    tiles: [RAIL_TILES], tileSize: 256, minzoom: 2, maxzoom: 19, opacity: 0.9,
    attribution: 'Daten © OpenStreetMap contributors, Kacheln: OpenRailwayMap (CC BY-SA 2.0)',
  };
}
