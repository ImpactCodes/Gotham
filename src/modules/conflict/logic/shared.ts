/**
 * Gemeinsame Hilfen der Pakete Konflikte, Proteste und der Quellen für Geopolitik und Sicherheitslage:
 * Quellenangaben, Abrufzustände, Ländermarker, Textschlüssel und das Beenden verschwundener Ereignisse (Befund N6).
 */
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { countryByIso2 } from '@/core/parse';
import { registry } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { isAbort, SourceError, toSourceError, type FailKind } from '@/core/source';
import type { Bi } from '@/core/types';

/* ── Herkunft ─────────────────────────────────────────────────────────── */
/**
 * Art der Angabe. `media`: aktuelle Medienmeldung oder maschinell daraus kodiert (GDELT) · `research`: kuratierter,
 * zeitversetzt veröffentlichter Forschungsdatensatz (UCDP, ACLED) · `official`: Behörde oder internationale Organisation ·
 * `reference`: Nachschlagewerk (Wikidata, Wikipedia) · `derived`: von GOTHAM aus mehreren Angaben zusammengesetzt.
 */
export type DataKind = 'media' | 'research' | 'official' | 'reference' | 'derived';

export const KIND_LABEL: Record<DataKind, Bi> = {
  media: { de: 'Aktuelle Medienmeldung', en: 'Current media report' },
  research: { de: 'Forschungsdatensatz (zeitversetzt)', en: 'Research dataset (delayed)' },
  official: { de: 'Amtliche Angabe', en: 'Official information' },
  reference: { de: 'Nachschlagewerk', en: 'Reference work' },
  derived: { de: 'Abgeleitet', en: 'Derived' },
};

export interface SourceRef {
  id: string; name: string; publisher: string; license: string; attribution: string; homepage: string;
  kind: DataKind;
}

/** Angaben der registrierten Quelle; fehlt sie (Test, abgeschaltetes Paket), bleibt die Kennung sichtbar. */
export function sourceRef(id: string, kind: DataKind): SourceRef {
  const d = registry.sources.get(id);
  return { id, kind, name: d?.name ?? id, publisher: d?.publisher ?? id, license: d?.license ?? '', attribution: d?.attribution ?? d?.name ?? id, homepage: d?.homepage ?? '' };
}

/* ── Abrufzustand je Quelle ───────────────────────────────────────────── */
/**
 * ok: Daten erhalten · empty: Abruf gelungen, keine Treffer · error: Abruf fehlgeschlagen · blocked: gesperrt ·
 * missing_secret: Schlüssel fehlt · disabled: abgeschaltet oder nicht verfügbar · skipped: für diese Anfrage nicht nötig
 */
export type FetchState = 'ok' | 'empty' | 'error' | 'blocked' | 'missing_secret' | 'disabled' | 'skipped';

export interface FetchStatus {
  sourceId: string;
  state: FetchState;
  count: number;
  fetchedAt: number | null;
  stale: boolean;
  /** Grund oder Fehlermeldung, bei ok/empty null */
  message: string | null;
  kind?: FailKind;
}

const stateOf = (kind: FailKind): FetchState =>
  kind === 'blocked' ? 'blocked' : kind === 'missing_secret' ? 'missing_secret' : kind === 'disabled' ? 'disabled' : 'error';

export const failedStatus = (sourceId: string, e: unknown): FetchStatus => {
  const err = e instanceof SourceError ? e : toSourceError(e, sourceId);
  return { sourceId, state: stateOf(err.kind), count: 0, fetchedAt: null, stale: false, message: err.message, kind: err.kind };
};
export const okStatus = (sourceId: string, count: number, fetchedAt: number | null, stale = false, message: string | null = null): FetchStatus =>
  ({ sourceId, state: count ? 'ok' : 'empty', count, fetchedAt, stale, message });
export const skippedStatus = (sourceId: string, message: string): FetchStatus =>
  ({ sourceId, state: 'skipped', count: 0, fetchedAt: null, stale: false, message });

/**
 * Führt einen Abruf aus, ohne dass sein Fehler andere stört. Abbrüche werden weitergereicht.
 * `count` zählt die Treffer für „keine Treffer“ gegenüber „Abruf fehlgeschlagen“.
 */
export async function settle<T>(
  sourceId: string, run: () => Promise<{ data: T; fetchedAt: number; stale: boolean }>, count: (data: T) => number,
): Promise<{ data: T | null; status: FetchStatus }> {
  try {
    const r = await run();
    return { data: r.data, status: okStatus(sourceId, count(r.data), r.fetchedAt, r.stale) };
  } catch (e) {
    if (isAbort(e)) throw e;
    return { data: null, status: failedStatus(sourceId, e) };
  }
}

/** Fehler zu einem gescheiterten Zustand, damit eine Ebene ihn als eigenen Fehler melden kann */
export const statusError = (s: FetchStatus): SourceError =>
  new SourceError(s.kind ?? 'http', s.sourceId, s.message ?? 'Abruf fehlgeschlagen');

/** Fehler, die die Oberfläche als „Abruf fehlgeschlagen“ zeigt (nicht gesperrt, nicht abgeschaltet, kein fehlender Schlüssel) */
export const isFailure = (s: FetchStatus) => s.state === 'error';

/* ── Schlüssel ────────────────────────────────────────────────────────── */
let secretNames: { at: number; names: Set<string> } | null = null;
bus.on('data:changed', ({ table }) => { if (table === 'secrets' || table === '*') secretNames = null; });

/** Ist ein Schlüssel hinterlegt? Der Wert selbst bleibt im Kern. */
export async function hasSecret(name: string): Promise<boolean> {
  if (!secretNames || Date.now() - secretNames.at > 60_000) {
    const list = await rpc('secrets.status', {});
    secretNames = { at: Date.now(), names: new Set(list.filter((s) => s.present).map((s) => s.name)) };
  }
  return secretNames.names.has(name);
}
/** Für Tests */
export const forgetSecrets = () => { secretNames = null; };

/* ── Länder ───────────────────────────────────────────────────────────── */
export interface CountryAnchor { iso2: string; lat: number; lon: number; name: Bi }

/**
 * Mittelpunkt der größten Landfläche eines Landes für Angaben, die ein ganzes Land betreffen (Reisewarnung, Sanktionen,
 * Luftraum). Kein Ereignisort. Ungültige Mittelpunkte (z. B. Länge über 180°) ergeben null statt eines falschen Punkts.
 */
export function countryAnchor(iso2: string | null | undefined): CountryAnchor | null {
  const c = countryByIso2(iso2);
  if (!c || c.lat == null || c.lon == null || Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180) return null;
  return { iso2: c.iso2, lat: c.lat, lon: c.lon, name: { de: c.de, en: c.en } };
}
export const countryName = (iso2: string | null | undefined): Bi | null => {
  const c = countryByIso2(iso2);
  return c ? { de: c.de, en: c.en } : null;
};

/* ── Text ─────────────────────────────────────────────────────────────── */
/** Kleinbuchstaben ohne Akzente und Satzzeichen, für Vergleiche und Schlüssel */
export const fold = (s: string): string =>
  s.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Registrierbarer Teil der Adresse (ohne „www.“), für die Herkunft einer Meldung */
export function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(?:www\d?|m|amp|mobile)\./, '') || null;
  } catch {
    return null;
  }
}

/** Kalendertag (JJJJ-MM-TT) eines Zeitpunkts in einer Zeitzone */
const dayFormats = new Map<string, Intl.DateTimeFormat>();
export function dayOf(t: number, zone = 'UTC'): string {
  let f = dayFormats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(zone, f);
  }
  return f.format(t);
}

/** Begrenzte Parallelität für mehrere Abrufe derselben Quelle */
export async function pool<T, R>(items: T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* ── Ende verschwundener Ereignisse (Befund N6) ───────────────────────── */
export const FINAL_STATUSES = new Set(['ended', 'cancelled', 'withdrawn', 'expired']);

export interface Retirement { status: string; reason: Bi }

/**
 * Gespeicherte Ereignisse einer Ebene, die in einem vollständigen, frischen Abruf fehlen, bekommen einen Endzustand
 * statt ewig mit ihrer letzten Stufe stehen zu bleiben. Nur nach einem Abruf ohne Fehler und ohne veraltete Daten aufrufen.
 * `decide` liefert den Endzustand oder null (unverändert lassen). Gibt die Zahl der beendeten Ereignisse zurück.
 */
export async function retireMissing(
  layerId: string, keep: ReadonlySet<string>, window: { from: number; to: number },
  decide: (row: Row, now: number) => Retirement | null, now = Date.now(),
): Promise<number> {
  const rows = await rpc('events.query', { layerIds: [layerId], from: window.from, to: window.to, limit: 5000 });
  const events = rows.flatMap((r) => {
    if (keep.has(r.id) || FINAL_STATUSES.has(String(r.status ?? ''))) return [];
    const end = decide(r, now);
    if (!end) return [];
    const props = (r.props_json ?? {}) as Record<string, unknown>;
    return [{
      id: r.id as string, layer_id: layerId, source_id: r.source_id as string, title: r.title as string, fetched_at: now, status: end.status,
      props_json: { ...props, retired: { at: now, status: end.status, reason: end.reason, previousStatus: r.status ?? null } },
    }];
  });
  if (!events.length) return 0;
  await rpc('events.upsert_many', { events });
  bus.emit('data:changed', { table: 'events' });
  return events.length;
}

/** Startet `retireMissing` im Hintergrund; ein Fehler betrifft nur den Verlauf, nie die Anzeige. */
export function retireLater(...args: Parameters<typeof retireMissing>): void {
  retireMissing(...args).catch((e) => console.error(`Ebene ${args[0]}: Ende verschwundener Ereignisse nicht gespeichert`, e));
}
