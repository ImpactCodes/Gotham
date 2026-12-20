/**
 * Datenquellenmanager (Anforderung 29): alle registrierten Quellen mit Zustand, Zugang, Lizenz, Intervall, Zeitlimit,
 * Kontingent, Cache und Zählern. Schlüssel werden nur als „hinterlegt ja/nein“ gezeigt, nie ihr Wert und kein Teil davon.
 */
import { useEffect, useMemo, useState } from 'react';
import { bus } from '@/core/bus';
import type { Row, RpcResult } from '@/core/contracts';
import { db } from '@/core/db';
import { getQuota, pausedUntil } from '@/core/quota';
import { registry } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import {
  deleteSecret, failLabel, loadSources, setSecret, setSourceEnabled, setSourceInterval, setSourceTimeout, sourceInterval, useSources, type FailKind, type SourceChoice, type SourceState,
} from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';

export type SourceAccess = SourceDef['access'];
export type SourceCategory = SourceDef['category'];

export const ACCESS_LABEL: Record<SourceAccess, Bi> = {
  free: { de: 'Frei nutzbar', en: 'Free' },
  key: { de: 'Mit kostenlosem Schlüssel', en: 'With free key' },
  paid: { de: 'Kostenpflichtig', en: 'Paid' },
  unavailable: { de: 'Nicht nutzbar', en: 'Not usable' },
};
/** Reihenfolge der Filter „frei / Schlüssel / kostenpflichtig / nicht nutzbar“; freie Quellen zuerst */
export const ACCESS_ORDER: SourceAccess[] = ['free', 'key', 'paid', 'unavailable'];

export const CATEGORY_LABEL: Record<SourceCategory, Bi> = {
  news: { de: 'Nachrichten', en: 'News' }, events: { de: 'Ereignisse und Warnungen', en: 'Events and alerts' }, conflict: { de: 'Konflikte und humanitäre Lage', en: 'Conflict and humanitarian' },
  nature: { de: 'Natur und Umwelt', en: 'Nature and environment' }, weather: { de: 'Wetter', en: 'Weather' }, aviation: { de: 'Luftfahrt', en: 'Aviation' },
  maritime: { de: 'Schifffahrt', en: 'Maritime' }, webcam: { de: 'Webcams', en: 'Webcams' }, tv: { de: 'Live-TV', en: 'Live TV' },
  economy: { de: 'Wirtschaft und Statistik', en: 'Economy and statistics' }, infrastructure: { de: 'Infrastruktur', en: 'Infrastructure' },
  registry: { de: 'Register und Kataloge', en: 'Registers and catalogues' }, geo: { de: 'Karten und Geodaten', en: 'Maps and geodata' }, ai: { de: 'KI', en: 'AI' },
};
export const CATEGORY_ORDER = Object.keys(CATEGORY_LABEL) as SourceCategory[];

/**
 * unavailable: nicht nutzbar (Grund in `accessNote`) · disabled: ausgeschaltet · needs_key: Schlüssel fehlt ·
 * quota: Tageskontingent verbraucht · paused: Anbieter verlangt eine Pause · error: letzter Abruf schlug fehl ·
 * stale: letzter Abruf schlug fehl, gezeigt werden ältere Daten · ok: letzter Abruf gelang · idle: noch nie abgerufen
 */
export type SourceHealth = 'unavailable' | 'disabled' | 'needs_key' | 'quota' | 'paused' | 'error' | 'stale' | 'ok' | 'idle';
export const HEALTH_LABEL: Record<SourceHealth, Bi> = {
  unavailable: { de: 'Nicht nutzbar', en: 'Not usable' }, disabled: { de: 'Deaktiviert', en: 'Disabled' }, needs_key: { de: 'Schlüssel fehlt', en: 'Key missing' },
  quota: { de: 'Tageskontingent verbraucht', en: 'Daily quota used up' }, paused: { de: 'Pause wegen Abruflimit', en: 'Paused by rate limit' },
  error: { de: 'Letzter Abruf fehlgeschlagen', en: 'Last request failed' }, stale: { de: 'Abruf fehlgeschlagen, ältere Daten', en: 'Request failed, older data' },
  ok: { de: 'In Ordnung', en: 'OK' }, idle: { de: 'Noch nicht abgerufen', en: 'Not fetched yet' },
};

/** Standard des Kerns für `net.fetch`, wenn ein Adapter nichts anderes angibt */
export const CORE_DEFAULTS = { timeoutMs: 20_000, retries: 1 } as const;
export const INTERVAL_MAX_SEC = 7 * 86_400;
export const TIMEOUT_MIN_MS = 1_000;
export const TIMEOUT_MAX_MS = 120_000;

export interface SecretView {
  name: string;
  /** false: Die Quelle läuft auch ohne diesen Schlüssel, mit ihm aber besser (höheres Kontingent). */
  required: boolean;
  /** Ein Wert ist im Schlüsselspeicher des Systems hinterlegt. Der Wert selbst verlässt den Kern nie. */
  present: boolean;
  /** Hosts, an die der Kern diesen Schlüssel ausschließlich sendet */
  hosts: string[];
}

export interface SourceView {
  id: string; name: string; publisher: string;
  purpose: Bi;
  homepage: string; docsUrl: string | null; termsUrl: string | null;
  license: string; attribution: string;
  category: SourceCategory; categoryLabel: Bi;
  access: SourceAccess; accessLabel: Bi;
  /** Einrichtungsschritte oder Grund, warum die Quelle nicht nutzbar ist */
  accessNote: Bi | null;
  enabled: boolean;
  /** Zustand nach dem ersten Start: nur freie Quellen sind von sich aus aktiv */
  defaultEnabled: boolean;
  /**
   * Wer den Schalter gesetzt hat: `user` = Wahl des Nutzers, sie bleibt auch gegen einen geänderten Standard (aufheben mit
   * `resetSourceChoice`); `system`/`ai`/null = die Quelle folgt ihrem Standard; `legacy` = unbekannt (älterer Kern)
   */
  enabledBy: SourceChoice;
  health: SourceHealth; healthLabel: Bi;
  secrets: SecretView[];
  /** Sekunden; 0 = nur auf Anforderung. `userSec` null = Standard der Quelle */
  interval: { defaultSec: number; minSec: number; userSec: number | null; effectiveSec: number };
  timeout: { defaultMs: number; userMs: number | null; effectiveMs: number };
  /** Wiederholungen bei Fehlern (mit wachsendem Abstand, `Retry-After` wird beachtet); vom Kern fest vorgegeben */
  retries: { count: number; configurable: false };
  /** Antworten bleiben mindestens so lange im Zwischenspeicher; einzelne Abrufe der Quelle können länger speichern */
  cache: { defaultTtlSec: number };
  rateLimit: {
    /** Abrufe je Tag; null = kein bekanntes Kontingent */
    dailyQuota: number | null;
    usedToday: number; remaining: number | null; resetsAt: number | null;
    /** vom Anbieter verlangte Pause bis zu diesem Zeitpunkt */
    pausedUntil: number | null;
  };
  lastOkAt: number | null; lastErrAt: number | null;
  lastError: string | null; lastKind: FailKind | null; lastKindLabel: string | null;
  /** zuletzt nur ältere Daten aus dem Zwischenspeicher */
  lastStale: boolean;
  lastDurationMs: number | null;
  /** Zahl der aus dieser Quelle gespeicherten Datensätze */
  importedCount: number;
  /** Kartenebenen, die diese Quelle nutzen */
  layers: { id: string; name: Bi }[];
}

const defaultEnabled = (def: SourceDef) => def.access !== 'unavailable' && (def.defaultEnabled ?? def.access === 'free');

export function healthOf(def: SourceDef, state: SourceState | undefined, now = Date.now()): SourceHealth {
  if (def.access === 'unavailable') return 'unavailable';
  if (!state?.enabled) return 'disabled';
  if (state.missingSecrets.length) return 'needs_key';
  if (getQuota(def.id, now).remaining === 0) return 'quota';
  if (pausedUntil(def.id, now)) return 'paused';
  if (state.lastErrAt != null && state.lastErrAt > (state.lastOkAt ?? 0)) return state.lastStale ? 'stale' : 'error';
  if (state.lastKind) return state.lastStale ? 'stale' : 'error';
  return state.lastOkAt != null ? 'ok' : 'idle';
}

interface Extras { secrets: Map<string, { present: boolean; hosts: string[] }>; rows: Map<string, Row> }

function viewOf(def: SourceDef, state: SourceState | undefined, extras: Extras, now: number): SourceView {
  const quota = getQuota(def.id, now);
  const health = healthOf(def, state, now);
  const secret = (name: string, required: boolean): SecretView => ({ name, required, present: extras.secrets.get(name)?.present ?? false, hosts: extras.secrets.get(name)?.hosts ?? [] });
  const defaultTimeout = def.timeoutMs ?? CORE_DEFAULTS.timeoutMs;
  const row = extras.rows.get(def.id);
  return {
    id: def.id, name: def.name, publisher: def.publisher, purpose: def.purpose,
    homepage: def.homepage, docsUrl: def.docsUrl ?? null, termsUrl: def.termsUrl ?? null, license: def.license, attribution: def.attribution,
    category: def.category, categoryLabel: CATEGORY_LABEL[def.category] ?? { de: def.category, en: def.category },
    access: def.access, accessLabel: ACCESS_LABEL[def.access], accessNote: def.accessNote ?? null,
    enabled: def.access !== 'unavailable' && !!state?.enabled, defaultEnabled: defaultEnabled(def), enabledBy: state?.enabledBy ?? null,
    health, healthLabel: HEALTH_LABEL[health],
    secrets: [...(def.secrets ?? []).map((n) => secret(n, true)), ...(def.optionalSecrets ?? []).map((n) => secret(n, false))],
    interval: { defaultSec: def.intervalSec, minSec: def.minIntervalSec ?? 0, userSec: state?.intervalSec ?? null, effectiveSec: sourceInterval(def.id, def.intervalSec) },
    timeout: { defaultMs: defaultTimeout, userMs: state?.timeoutMs ?? null, effectiveMs: state?.timeoutMs ?? defaultTimeout },
    retries: { count: CORE_DEFAULTS.retries, configurable: false },
    cache: { defaultTtlSec: Math.max(1, def.minIntervalSec ?? Math.min(30, def.intervalSec / 2)) },
    rateLimit: { dailyQuota: quota.limit, usedToday: Math.max(quota.used, row?.requests_today ?? 0), remaining: quota.remaining, resetsAt: quota.resetsAt, pausedUntil: pausedUntil(def.id, now) },
    lastOkAt: state?.lastOkAt ?? null, lastErrAt: state?.lastErrAt ?? null, lastError: state?.lastError ?? null,
    lastKind: state?.lastKind ?? null, lastKindLabel: state?.lastKind ? failLabel(state.lastKind) : null,
    lastStale: state?.lastStale ?? false, lastDurationMs: row?.last_duration_ms ?? null,
    importedCount: state?.importedCount ?? row?.imported_count ?? 0,
    layers: [...registry.layers.values()].filter((l) => l.sourceIds.includes(def.id)).map((l) => ({ id: l.id, name: { de: l.de, en: l.en } })),
  };
}

async function loadExtras(): Promise<Extras> {
  const [secrets, rows] = await Promise.all([rpc('secrets.status', {}), db.list('sources', { limit: 5000 })]);
  return {
    // `hint` (letzte Zeichen des Schlüssels) wird bewusst nicht übernommen
    secrets: new Map(secrets.map((s) => [s.name, { present: s.present, hosts: s.hosts }])),
    rows: new Map(rows.map((r) => [r.id as string, r])),
  };
}

/** Alle registrierten Quellen mit aktuellem Zustand, in der Reihenfolge der Kategorien und darin nach Namen. */
export async function listSources(now = Date.now()): Promise<SourceView[]> {
  await loadSources();
  const extras = await loadExtras();
  const states = useSources.getState().byId;
  return sortSources([...registry.sources.values()].map((def) => viewOf(def, states[def.id], extras, now)));
}

export const sortSources = (views: SourceView[]) =>
  [...views].sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)
    || ACCESS_ORDER.indexOf(a.access) - ACCESS_ORDER.indexOf(b.access) || a.name.localeCompare(b.name));

/**
 * Quellenliste als Hook. Zustände der Quellen (letzter Abruf, Fehler, Kontingent) wirken sofort; Schlüsselstatus und
 * Zähler des Kerns werden beim Einbinden und nach Änderungen an Quellen oder Schlüsseln neu gelesen.
 */
export function useSourceList(): { status: 'loading' | 'ok' | 'error'; sources: SourceView[]; error: Error | null; reload(): void } {
  const [loaded, setLoaded] = useState<{ extras: Extras | null; error: Error | null }>({ extras: null, error: null });
  const [tick, setTick] = useState(0);
  const byId = useSources((s) => s.byId);
  useEffect(() => {
    let alive = true;
    // Der Quellenstatus selbst lädt sich nach Änderungen neu (`@/core/source`); hier fehlt er nur beim ersten Mal
    const ready = Object.keys(useSources.getState().byId).length ? Promise.resolve() : loadSources();
    ready.then(loadExtras).then(
      (extras) => { if (alive) setLoaded({ extras, error: null }); },
      (e) => { if (alive) setLoaded((s) => ({ extras: s.extras, error: e instanceof Error ? e : new Error(String(e)) })); },
    );
    return () => { alive = false; };
  }, [tick]);
  useEffect(() => bus.on('data:changed', (p) => { if (p.table === 'secrets' || p.table === 'sources' || p.table === '*') setTick((t) => t + 1); }), []);
  const sources = useMemo(() => {
    if (!loaded.extras) return [];
    const now = Date.now();
    return sortSources([...registry.sources.values()].map((def) => viewOf(def, byId[def.id], loaded.extras!, now)));
  }, [byId, loaded.extras]);
  return { status: loaded.error ? 'error' : loaded.extras ? 'ok' : 'loading', sources, error: loaded.error, reload: () => setTick((t) => t + 1) };
}

/* ── Filtern, Gruppieren, Zählen ──────────────────────────────────────── */
export interface SourceFilter {
  access?: SourceAccess[];
  categories?: SourceCategory[];
  health?: SourceHealth[];
  /** nur aktive oder nur ausgeschaltete Quellen */
  enabled?: boolean;
  /** Teil von Name, Herausgeber, Zweck, Kennung oder Lizenz */
  text?: string;
}

export function filterSources(views: SourceView[], f: SourceFilter = {}): SourceView[] {
  const needle = f.text?.trim().toLowerCase();
  return views.filter((v) => {
    if (f.access?.length && !f.access.includes(v.access)) return false;
    if (f.categories?.length && !f.categories.includes(v.category)) return false;
    if (f.health?.length && !f.health.includes(v.health)) return false;
    if (f.enabled != null && v.enabled !== f.enabled) return false;
    if (needle && ![v.id, v.name, v.publisher, v.purpose.de, v.purpose.en, v.license].some((t) => t.toLowerCase().includes(needle))) return false;
    return true;
  });
}

export interface SourceGroup { category: SourceCategory; label: Bi; sources: SourceView[]; enabled: number; problems: number }
/** Gruppen in fester Reihenfolge der Kategorien; leere Kategorien entfallen. */
export function groupByCategory(views: SourceView[]): SourceGroup[] {
  return CATEGORY_ORDER.flatMap((category) => {
    const sources = views.filter((v) => v.category === category);
    return sources.length ? [{
      category, label: CATEGORY_LABEL[category], sources, enabled: sources.filter((s) => s.enabled).length,
      problems: sources.filter((s) => ['error', 'stale', 'quota', 'paused', 'needs_key'].includes(s.health)).length,
    }] : [];
  });
}

export interface SourceStats {
  total: number;
  byAccess: Record<SourceAccess, number>;
  byHealth: Record<SourceHealth, number>;
  enabled: number;
  /** Summe der gespeicherten Datensätze aller Quellen */
  imported: number;
}
export function sourceStats(views: SourceView[]): SourceStats {
  const byAccess: Record<SourceAccess, number> = { free: 0, key: 0, paid: 0, unavailable: 0 };
  const byHealth = Object.fromEntries(Object.keys(HEALTH_LABEL).map((h) => [h, 0])) as Record<SourceHealth, number>;
  for (const v of views) { byAccess[v.access]++; byHealth[v.health]++; }
  return { total: views.length, byAccess, byHealth, enabled: views.filter((v) => v.enabled).length, imported: views.reduce((n, v) => n + v.importedCount, 0) };
}

/* ── Einstellungen je Quelle ──────────────────────────────────────────── */
export type ChangeResult = { ok: true } | { ok: false; reason: Bi };
const refuse = (de: string, en: string): ChangeResult => ({ ok: false, reason: { de, en } });
const defOf = (id: string) => registry.sources.get(id);

/**
 * Schaltet eine Quelle ein oder aus. Nicht nutzbare Quellen lassen sich nicht einschalten. Quellen mit Schlüssel oder
 * Kosten sind nie von sich aus aktiv: Erst dieser ausdrückliche Aufruf und ein hinterlegter Schlüssel lassen Abrufe zu.
 */
export async function setEnabled(id: string, on: boolean): Promise<ChangeResult> {
  const def = defOf(id);
  if (!def) return refuse('Die Quelle ist nicht registriert.', 'The source is not registered.');
  if (on && def.access === 'unavailable') {
    return { ok: false, reason: def.accessNote ?? { de: 'Diese Quelle ist nicht nutzbar.', en: 'This source is not usable.' } };
  }
  await setSourceEnabled(id, on);
  return { ok: true };
}

/** Eigenes Abrufintervall in Sekunden; null setzt auf den Standard zurück. Nie unter dem Mindestabstand der Quelle. */
export async function setIntervalSec(id: string, sec: number | null): Promise<ChangeResult> {
  const def = defOf(id);
  if (!def) return refuse('Die Quelle ist nicht registriert.', 'The source is not registered.');
  if (sec != null) {
    const min = Math.max(1, def.minIntervalSec ?? 1);
    if (!Number.isInteger(sec) || sec < min) return refuse(`Das Intervall muss mindestens ${min} Sekunden betragen (Vorgabe des Anbieters oder der Quelle).`, `The interval must be at least ${min} seconds (provider or source limit).`);
    if (sec > INTERVAL_MAX_SEC) return refuse('Das Intervall darf höchstens sieben Tage betragen.', 'The interval must not exceed seven days.');
    if (def.intervalSec === 0) return refuse('Diese Quelle wird nur auf Anforderung abgerufen und hat kein Intervall.', 'This source is fetched on demand only and has no interval.');
  }
  await setSourceInterval(id, sec);
  return { ok: true };
}

/** Eigenes Zeitlimit je Abruf in Millisekunden; null setzt auf den Standard zurück. */
export async function setTimeoutMs(id: string, ms: number | null): Promise<ChangeResult> {
  if (!defOf(id)) return refuse('Die Quelle ist nicht registriert.', 'The source is not registered.');
  if (ms != null && (!Number.isInteger(ms) || ms < TIMEOUT_MIN_MS || ms > TIMEOUT_MAX_MS)) {
    return refuse(`Das Zeitlimit liegt zwischen ${TIMEOUT_MIN_MS / 1000} und ${TIMEOUT_MAX_MS / 1000} Sekunden.`, `The timeout ranges from ${TIMEOUT_MIN_MS / 1000} to ${TIMEOUT_MAX_MS / 1000} seconds.`);
  }
  await setSourceTimeout(id, ms);
  return { ok: true };
}

/** Intervall und Zeitlimit auf den Standard der Quelle zurücksetzen */
export async function resetSource(id: string): Promise<ChangeResult> {
  if (!defOf(id)) return refuse('Die Quelle ist nicht registriert.', 'The source is not registered.');
  await setSourceInterval(id, null);
  await setSourceTimeout(id, null);
  return { ok: true };
}

/* ── Schlüssel ────────────────────────────────────────────────────────── */
export interface SecretOverview extends SecretView {
  /** Quellen, die diesen Schlüssel brauchen oder nutzen können */
  sources: { id: string; name: string; required: boolean }[];
  /** frei belegbarer Platz für eigene Quellen (custom1 …) */
  custom: boolean;
}

/** Alle Schlüssel, die der Kern kennt, mit Status und den Quellen, die sie verwenden. Nie der Wert. */
export async function secretOverview(): Promise<SecretOverview[]> {
  const status = await rpc('secrets.status', {});
  const users = new Map<string, SecretOverview['sources']>();
  for (const def of registry.sources.values()) {
    for (const [names, required] of [[def.secrets ?? [], true], [def.optionalSecrets ?? [], false]] as const) {
      for (const name of names) users.set(name, [...(users.get(name) ?? []), { id: def.id, name: def.name, required }]);
    }
  }
  const known = new Set(status.map((s) => s.name));
  return [
    ...status.map((s): SecretOverview => ({ name: s.name, required: (users.get(s.name) ?? []).some((u) => u.required), present: s.present, hosts: s.hosts, sources: users.get(s.name) ?? [], custom: /^custom\d+$/.test(s.name) })),
    // von einer Quelle verlangt, dem Kern aber unbekannt: Der Schlüssel ließe sich hinterlegen, würde aber an keinen Host gesendet
    ...[...users.entries()].filter(([name]) => !known.has(name)).map(([name, sources]): SecretOverview => ({ name, required: sources.some((u) => u.required), present: false, hosts: [], sources, custom: false })),
  ].sort((a, b) => Number(a.custom) - Number(b.custom) || a.name.localeCompare(b.name));
}

/** Hinterlegt einen Schlüssel im Schlüsselspeicher des Systems. Der Wert wird weder gespeichert noch protokolliert noch zurückgegeben. */
export async function saveSecret(name: string, value: string): Promise<ChangeResult> {
  const clean = value.trim();
  if (!/^[a-z0-9_]{2,40}$/.test(name)) return refuse('Ungültiger Schlüsselname.', 'Invalid key name.');
  if (!clean) return refuse('Der Schlüssel ist leer.', 'The key is empty.');
  if (/[\r\n\u0000]/.test(clean) || clean.length > 4096) return refuse('Der Schlüssel enthält Zeilenumbrüche oder ist zu lang.', 'The key contains line breaks or is too long.');
  await setSecret(name, clean);
  return { ok: true };
}
export async function removeSecret(name: string): Promise<ChangeResult> {
  await deleteSecret(name);
  return { ok: true };
}

/** Leert den Zwischenspeicher aller Abrufe. Die nächsten Abrufe gehen wieder an die Anbieter. */
export const clearCache = () => rpc('net.clear_cache', {});

/* ── Freigegebene Hosts und Host-Bindung eigener Schlüssel (Wunsch 1 aus U9) ── */
export type HostRule = RpcResult<'net.allowed_hosts'>[number];

/** Eingebaute (`builtin`) und vom Nutzer freigegebene Hosts mit Grund und Pfadgrenzen */
export const allowedHosts = (): Promise<HostRule[]> => rpc('net.allowed_hosts', {});

/**
 * Gibt einen Host für Abrufe frei, optional nur unterhalb von `pathPrefix`. Nur nach Rückfrage beim Nutzer aufrufen. Der Kern
 * lehnt Platzhalter sowie private und lokale Adressen ab (`invalid`). Meldet `data:changed` für `net-hosts`.
 */
export async function allowHost(host: string, reason: string, pathPrefix?: string | string[]): Promise<void> {
  const prefixes = pathPrefix == null ? [] : Array.isArray(pathPrefix) ? pathPrefix : [pathPrefix];
  await rpc('net.allow_host', { host, reason, ...(prefixes.length ? { pathPrefix: prefixes } : {}) });
  bus.emit('data:changed', { table: 'net-hosts' });
}

/** Nimmt die Freigabe eines vom Nutzer freigegebenen Hosts zurück. Meldet `data:changed` für `net-hosts`. */
export async function removeHost(host: string): Promise<void> {
  await rpc('net.remove_host', { host });
  bus.emit('data:changed', { table: 'net-hosts' });
}

/**
 * Bindet einen eigenen Schlüssel (custom1 bis custom3) an höchstens 10 genaue, öffentliche Hosts; eine leere Liste löst die
 * Bindung. Nur nach Rückfrage beim Nutzer aufrufen, die jeden Host nennt. Liefert die vom Kern normalisierten Hosts; Fehler
 * (`invalid` u. a.) kommen als `CoreError`. Meldet `data:changed` für `secrets`.
 */
export async function bindSecretHosts(name: string, hosts: string[]): Promise<RpcResult<'secrets.bind_hosts'>> {
  const r = await rpc('secrets.bind_hosts', { name, hosts });
  bus.emit('data:changed', { table: 'secrets', id: name });
  return r;
}
