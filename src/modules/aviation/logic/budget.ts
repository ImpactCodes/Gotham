/**
 * Aktualisierungsmodi und zentrale Kontingentverwaltung des Flugradars.
 *
 * Das Tageskontingent führt `core/quota.ts` je Quelle: Echte `x-ratelimit-*`-Header des Anbieters haben Vorrang vor der
 * eigenen Zählung. Hier wird daraus die Betriebsdauer je Modus: Restabrufe × Intervall (bei OpenSky Restcredits durch
 * Credits je Abruf). Mit 500 Abrufen reicht ECO 12,5 Stunden, BALANCED gut 4 Stunden, LIVE rund 83 Minuten und
 * HIGH FREQUENCY rund 42 Minuten (PLAN Abschnitt 6).
 *
 * Ist die Ebene „Militärluftfahrt" aktiv, kommt ihr weltweiter Abruf (`/v2/mil`) im eigenen Intervall hinzu (Standard
 * alle 5 Minuten, 12 Abrufe je Stunde) und zählt auf dasselbe Kontingent von adsb.lol. Die Betriebsdauer rechnet ihn ein.
 */
import { useMemo } from 'react';
import { getQuota, pausedUntil, useQuota, type Quota } from '@/core/quota';
import { getCustom, getSetting, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { setSourceInterval, sourceInterval, useSources } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox } from '@/core/types';
import { areaFor } from './area';
import type { AviationProvider } from './types';

export type AviationMode = 'eco' | 'balanced' | 'live' | 'high' | 'custom';

export interface ModeDef { id: AviationMode; label: string; de: string; en: string; intervalSec: number | null }
export const MODES: readonly ModeDef[] = [
  { id: 'eco', label: 'ECO', de: 'Sparsam', en: 'Economy', intervalSec: 90 },
  { id: 'balanced', label: 'BALANCED', de: 'Ausgewogen', en: 'Balanced', intervalSec: 30 },
  { id: 'live', label: 'LIVE', de: 'Live', en: 'Live', intervalSec: 10 },
  { id: 'high', label: 'HIGH FREQUENCY', de: 'Hohe Frequenz', en: 'High frequency', intervalSec: 5 },
  { id: 'custom', label: 'CUSTOM', de: 'Benutzerdefiniert', en: 'Custom', intervalSec: null },
];
/** Kürzer fragt keine Ebene ab; entspricht `minIntervalSec` der Quellen */
export const MIN_INTERVAL_SEC = 5;
export const MAX_INTERVAL_SEC = 3600;

const clampSec = (s: number) => Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(Number.isFinite(s) ? s : 60)));
const isMode = (m: unknown): m is AviationMode => MODES.some((d) => d.id === m);

export function modeIntervalSec(mode: AviationMode, customSec: number): number {
  return MODES.find((m) => m.id === mode)?.intervalSec ?? clampSec(customSec);
}

export const currentMode = (): AviationMode => { const m = getSetting('aviation.mode'); return isMode(m) ? m : 'balanced'; };
export const currentProvider = (): AviationProvider => (getSetting('aviation.provider') === 'opensky' ? 'opensky' : 'adsblol');

/**
 * Wirksames Abrufintervall: Modus, darüber eine Vorgabe im Quellenmanager, nie unter dem Mindestabstand.
 * Wird bei jedem Planungsschritt neu gelesen, ein Moduswechsel wirkt also sofort.
 */
export function aviationIntervalSec(): number {
  const wanted = modeIntervalSec(currentMode(), getSetting('aviation.customSec'));
  return Math.max(MIN_INTERVAL_SEC, sourceInterval(currentProvider(), wanted));
}

/**
 * Wechselt den Modus. Bei CUSTOM gilt `customSec` (5 bis 3600 s). Eine abweichende Intervallvorgabe der Quelle im
 * Quellenmanager wird zurückgesetzt, sonst würde sie den gewählten Modus überstimmen.
 */
export function setMode(mode: AviationMode, customSec?: number): void {
  if (!isMode(mode)) throw new RangeError(`Unbekannter Modus: ${String(mode)}`);
  if (mode === 'custom' && customSec != null) setSetting('aviation.customSec', clampSec(customSec));
  setSetting('aviation.mode', mode);
  const id = currentProvider();
  if (useSources.getState().byId[id]?.intervalSec != null) {
    setSourceInterval(id, null).catch((e) => console.error('Intervall der Quelle nicht zurückgesetzt', e));
  }
}

export function setProvider(provider: AviationProvider): void {
  if (provider !== 'adsblol' && provider !== 'opensky') throw new RangeError(`Unbekannter Anbieter: ${String(provider)}`);
  setSetting('aviation.provider', provider);
}

/* ── Militärluftfahrt (AIR2) ──────────────────────────────────────────── */
/** Ebene mit dem weltweiten Militärabruf */
export const MILITARY_LAYER = 'aviation-military';
/** Freier Schlüssel der Einstellungen für das Intervall des Militärabrufs (Sekunden) */
export const MILITARY_INTERVAL_KEY = 'aviation.militaryIntervalSec';
export const MILITARY_INTERVAL_DEFAULT = 300;
export const MILITARY_INTERVAL_MIN = 120;

const clampMilitary = (s: number) => Math.min(MAX_INTERVAL_SEC, Math.max(MILITARY_INTERVAL_MIN, Math.round(Number.isFinite(s) ? s : MILITARY_INTERVAL_DEFAULT)));

/** Intervall des weltweiten Militärabrufs: 120 bis 3600 s, Standard 300 s */
export const militaryIntervalSec = (): number => clampMilitary(Number(getCustom<number>(MILITARY_INTERVAL_KEY, MILITARY_INTERVAL_DEFAULT)));
export function setMilitaryInterval(sec: number): void {
  if (!Number.isFinite(sec)) throw new RangeError(`Ungültiges Intervall: ${String(sec)}`);
  setCustom(MILITARY_INTERVAL_KEY, clampMilitary(sec));
}
export const militaryActive = (active: readonly string[] = getSetting('map.activeLayers')): boolean => active.includes(MILITARY_LAYER);

/* ── Kontingent ───────────────────────────────────────────────────────── */
/**
 * Sekunden, die `remaining` Einheiten bei diesem Intervall reichen; null = kein bekanntes Kontingent.
 * `extraPerSec`: weitere Einheiten je Sekunde aus anderen Abrufen derselben Quelle (Militärabruf).
 */
export function runtimeSec(remaining: number | null, intervalSec: number, costPerRequest = 1, extraPerSec = 0): number | null {
  if (remaining == null) return null;
  if (!(extraPerSec > 0)) return Math.floor(Math.max(0, remaining) / Math.max(1, costPerRequest)) * Math.max(0, intervalSec);
  const perSec = Math.max(1, costPerRequest) / Math.max(1, intervalSec) + extraPerSec;
  return Math.floor(Math.max(0, remaining) / perSec);
}

/** Wann zuletzt eine Antwort Kontingent-Header trug; gesetzt vom Abruf */
const headerSeen = new Map<string, number>();
export function noteQuotaHeaders(sourceId: string, headers: Record<string, string>, at = Date.now()): void {
  const has = Object.keys(headers).some((k) => /^(x-)?rate-?limit-remaining$/i.test(k));
  if (has) headerSeen.set(sourceId, at);
}

export interface ModeBudget {
  mode: AviationMode;
  label: string;
  intervalSec: number;
  /** Betriebsdauer mit dem Restkontingent */
  runtimeLeftSec: number | null;
  /** Betriebsdauer mit dem vollen Tageskontingent */
  fullBudgetSec: number | null;
  /** reicht das Restkontingent bis zum Zurücksetzen? */
  lastsUntilReset: boolean | null;
}

export interface BudgetInfo {
  provider: AviationProvider;
  sourceId: string;
  mode: AviationMode;
  intervalSec: number;
  limit: number | null;
  used: number;
  remaining: number | null;
  resetsAt: number | null;
  /** Zahlen stammen aus den Antwort-Headern des Anbieters (sonst eigene Zählung) */
  fromHeader: boolean;
  /** Einheiten je Abruf: adsb.lol 1, OpenSky Credits nach Fläche des Ausschnitts */
  costPerRequest: number;
  runtimeLeftSec: number | null;
  /** Zeitpunkt, an dem das Restkontingent im aktuellen Modus verbraucht ist */
  exhaustsAt: number | null;
  exhausted: boolean;
  /** Pause, die der Anbieter verlangt hat (HTTP 429, Retry-After) */
  pausedUntil: number | null;
  modes: ModeBudget[];
  /** schnellster fester Modus, dessen Restkontingent bis zum Zurücksetzen reicht; ECO, wenn keiner reicht; null ohne Kontingent */
  recommended: AviationMode | null;
  /**
   * Weltweiter Militärabruf (Ebene „Militärluftfahrt"). Er läuft immer über adsb.lol; `shared`: zählt auf das hier gezeigte
   * Kontingent und ist in den Betriebsdauern eingerechnet (bei OpenSky als Anbieter zählt er auf adsb.lol).
   */
  military: { active: boolean; intervalSec: number; requestsPerHour: number; shared: boolean };
}

export function buildBudget(p: {
  provider: AviationProvider; mode: AviationMode; customSec: number; intervalSec: number; quota: Quota; costPerRequest: number;
  fromHeader: boolean; pausedUntil: number | null; now: number;
  /** aktiver Militärabruf mit seinem Intervall; zählt nur bei adsb.lol auf dieses Kontingent */
  military?: { active: boolean; intervalSec: number } | null;
}): BudgetInfo {
  const { quota, costPerRequest, now } = p;
  const mil = p.military ?? { active: false, intervalSec: MILITARY_INTERVAL_DEFAULT };
  const shared = p.provider === 'adsblol';
  const extra = mil.active && shared ? 1 / Math.max(1, mil.intervalSec) : 0;
  const untilReset = quota.resetsAt == null ? null : Math.max(0, quota.resetsAt - now) / 1000;
  const left = runtimeSec(quota.remaining, p.intervalSec, costPerRequest, extra);
  const modes: ModeBudget[] = MODES.map((m) => {
    const sec = m.id === p.mode ? p.intervalSec : modeIntervalSec(m.id, p.customSec);
    const rt = runtimeSec(quota.remaining, sec, costPerRequest, extra);
    return {
      mode: m.id, label: m.label, intervalSec: sec, runtimeLeftSec: rt,
      fullBudgetSec: runtimeSec(quota.limit, sec, costPerRequest, extra),
      lastsUntilReset: rt == null || untilReset == null ? null : rt >= untilReset,
    };
  });
  const fixed = modes.filter((m) => m.mode !== 'custom').sort((a, b) => a.intervalSec - b.intervalSec);
  return {
    provider: p.provider, sourceId: p.provider, mode: p.mode, intervalSec: p.intervalSec,
    limit: quota.limit, used: quota.used, remaining: quota.remaining, resetsAt: quota.resetsAt, fromHeader: p.fromHeader, costPerRequest,
    runtimeLeftSec: left, exhaustsAt: left == null ? null : now + left * 1000, exhausted: quota.remaining === 0, pausedUntil: p.pausedUntil,
    modes,
    recommended: quota.remaining == null || untilReset == null ? null : fixed.find((m) => m.lastsUntilReset)?.mode ?? 'eco',
    military: { active: mil.active, intervalSec: mil.intervalSec, requestsPerHour: mil.active ? 3600 / Math.max(1, mil.intervalSec) : 0, shared },
  };
}

const dayOf = (t: number) => Math.floor(t / 86_400_000);

/** Einheiten je Abruf für den aktuellen Kartenausschnitt (OpenSky: Credits nach Fläche, adsb.lol: 1) */
const costOf = (provider: AviationProvider, bbox: BBox) => (provider === 'opensky' ? areaFor(provider, bbox).cost : 1);

/** Stand des Kontingents; ohne `costPerRequest` gelten die Kosten des aktuellen Kartenausschnitts */
export function budget(costPerRequest?: number, now = Date.now()): BudgetInfo {
  const provider = currentProvider();
  costPerRequest ??= costOf(provider, useMap.getState().bbox);
  const seen = headerSeen.get(provider);
  return buildBudget({
    provider, mode: currentMode(), customSec: getSetting('aviation.customSec'), intervalSec: aviationIntervalSec(), quota: getQuota(provider, now),
    costPerRequest, fromHeader: seen != null && dayOf(seen) === dayOf(now), pausedUntil: pausedUntil(provider, now), now,
    military: { active: militaryActive(), intervalSec: militaryIntervalSec() },
  });
}

/** Wie `budget`, als Hook: folgt Kontingent, Modus, Anbieter, Militärabruf und (bei OpenSky) dem Ausschnitt */
export function useBudget(costPerRequest?: number): BudgetInfo {
  const provider = useSetting('aviation.provider') === 'opensky' ? 'opensky' : 'adsblol';
  const quota = useQuota(provider);
  const areaCost = useMap((s) => costOf(provider, s.bbox));
  const mode = useSetting('aviation.mode');
  const customSec = useSetting('aviation.customSec');
  const override = useSources((s) => s.byId[provider]?.intervalSec ?? null);
  const milOn = useSetting('map.activeLayers').includes(MILITARY_LAYER);
  const milSec = useCustom<number>(MILITARY_INTERVAL_KEY, MILITARY_INTERVAL_DEFAULT);
  // `budget` liest dieselben Werte aus den Stores; die Abhängigkeiten lösen nur die Neuberechnung aus
  const cost = costPerRequest ?? areaCost;
  return useMemo(
    () => budget(cost),
    [provider, quota.remaining, quota.limit, quota.used, quota.resetsAt, mode, customSec, override, cost, milOn, milSec],
  );
}
