/**
 * Häfen (IMF PortWatch) und UN/LOCODE-Orte (Digitraffic) für Hafenübersicht, Hafenstatistik und das Deuten gemeldeter Zielhäfen.
 * Beide Listen werden einmal geladen und im Speicher gehalten; der Kern speichert die Antworten zusätzlich zwischen.
 */
import { useEffect, useMemo, useState } from 'react';
import { countryByIso2 } from '@/core/parse/countries';
import { isAbort, toSourceError, type SourceError } from '@/core/source';
import type { BBox, Bi } from '@/core/types';
import { fetchPortLocations, fetchPortWatchPorts } from '@/sources/maritime.source';
import { inBox } from './coverage';
import type { Port, PortLocation } from './types';

const DAY = 86_400_000;

/** Der gemeinsame Abruf läuft weiter, wenn ein einzelner Aufrufer abbricht; nur dessen Warten endet. */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/* ── PortWatch ────────────────────────────────────────────────────────── */
export interface PortIndex { all: Port[]; byLocode: Map<string, Port>; fetchedAt: number; stale: boolean }
let index: { value: PortIndex; at: number } | null = null;
let loading: Promise<PortIndex> | null = null;

function build(ports: Port[], fetchedAt: number, stale: boolean): PortIndex {
  const byLocode = new Map<string, Port>();
  for (const p of ports) if (p.locode && !byLocode.has(p.locode)) byLocode.set(p.locode, p);
  return { all: ports, byLocode, fetchedAt, stale };
}

/** Alle Häfen der Hafendatenbank; höchstens einmal am Tag neu */
export async function portIndex(signal?: AbortSignal): Promise<PortIndex> {
  if (index && Date.now() - index.at < DAY && !index.value.stale) return index.value;
  loading ??= fetchPortWatchPorts()
    .then((r) => { const value = build(r.ports, r.fetchedAt, r.stale); index = { value, at: Date.now() }; return value; })
    .finally(() => { loading = null; });
  return abortable(loading, signal);
}

/** Häfen im Ausschnitt (ohne Ausschnitt: alle). Leere Liste heißt „keine Häfen hier", ein Fehler „Abruf fehlgeschlagen". */
export async function ports(bbox?: BBox | null, opts: { signal?: AbortSignal } = {}): Promise<{ ports: Port[]; fetchedAt: number; stale: boolean }> {
  const i = await portIndex(opts.signal);
  return { ports: bbox ? portsIn(i.all, bbox) : i.all, fetchedAt: i.fetchedAt, stale: i.stale };
}

/** Häfen im Ausschnitt, auch über die Datumsgrenze */
export function portsIn(list: Port[], [w, s, e, n]: BBox): Port[] {
  const boxes: BBox[] = e >= w ? [[w, s, e, n]] : [[w, s, 180, n], [-180, s, e, n]];
  return list.filter((p) => boxes.some((b) => inBox(b, p.lat, p.lon)));
}

export function searchPorts(list: Port[], text: string, limit = 20): Port[] {
  const q = text.trim().toUpperCase();
  if (!q) return [];
  return list.filter((p) => p.name.toUpperCase().includes(q) || p.locode === q.replace(/\s+/g, '') || (p.country ?? '').toUpperCase().includes(q)).slice(0, limit);
}

export interface PortsView { status: 'loading' | 'ok' | 'empty' | 'error'; ports: Port[]; total: number; fetchedAt: number | null; stale: boolean; error: SourceError | null }

/** Hafenliste für das Panel „ports": im Ausschnitt oder nach Suchtext; lädt die Liste beim ersten Aufruf */
export function usePorts(opts: { bbox?: BBox | null; text?: string } = {}): PortsView {
  const [state, setState] = useState<{ index: PortIndex | null; error: SourceError | null }>({ index: index?.value ?? null, error: null });
  useEffect(() => {
    const controller = new AbortController();
    portIndex(controller.signal).then(
      (i) => setState({ index: i, error: null }),
      (e) => { if (!isAbort(e)) setState((s) => ({ index: s.index, error: toSourceError(e, 'imf-portwatch') })); },
    );
    return () => controller.abort();
  }, []);
  const bboxKey = opts.bbox?.join(',') ?? '';
  const list = useMemo(() => {
    if (!state.index) return [];
    const base = opts.bbox ? portsIn(state.index.all, opts.bbox) : state.index.all;
    return opts.text ? searchPorts(base, opts.text, 200) : base;
  }, [state.index, bboxKey, opts.text]);
  const status = state.error && !state.index ? 'error' : !state.index ? 'loading' : list.length ? 'ok' : 'empty';
  return { status, ports: list, total: state.index?.all.length ?? 0, fetchedAt: state.index?.fetchedAt ?? null, stale: state.index?.stale ?? false, error: state.error };
}

/** Für Tests */
export const setPortIndex = (ports: Port[] | null) => { index = ports ? { value: build(ports, Date.now(), false), at: Date.now() } : null; loading = null; };

/* ── UN/LOCODE (Digitraffic) ──────────────────────────────────────────── */
let locodes: Map<string, PortLocation> | null = null;
let locodesLoading: Promise<Map<string, PortLocation>> | null = null;

async function locodeIndex(signal?: AbortSignal): Promise<Map<string, PortLocation>> {
  if (locodes) return locodes;
  locodesLoading ??= fetchPortLocations()
    .then((r) => (locodes = new Map(r.data.locations.map((l) => [l.locode, l]))))
    .finally(() => { locodesLoading = null; });
  return abortable(locodesLoading, signal);
}

export interface ResolvedDestination { locode: string; name: string; country: Bi | null; lat: number | null; lon: number | null; derived: true }

/**
 * UN/LOCODE-Kennungen im gemeldeten Zielhafen („FIUKI >> NOHRY", „LVRIX"). Gedeutet wird nur, was genau als Kennung
 * dasteht (zwei Buchstaben eines Landes und drei Zeichen) und im Verzeichnis steht; Ortsnamen im Freitext werden nicht erraten.
 */
export function locodeCandidates(destination: string | null | undefined): string[] {
  if (!destination) return [];
  const tokens = destination.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // „DE HAM" als zwei Teile
    const pair = /^[A-Z]{2}$/.test(t) && /^[A-Z0-9]{3}$/.test(tokens[i + 1] ?? '') ? t + tokens[i + 1] : null;
    const code = /^[A-Z]{2}[A-Z0-9]{3}$/.test(t) ? t : pair;
    if (code && countryByIso2(code.slice(0, 2)) && !out.includes(code)) out.push(code);
    if (pair) i++;
  }
  return out;
}

/** Deutet die Kennungen über das Hafenverzeichnis von Digitraffic, ersatzweise über PortWatch, falls geladen */
export async function resolveDestination(destination: string | null | undefined, signal?: AbortSignal): Promise<ResolvedDestination[]> {
  const codes = locodeCandidates(destination);
  if (!codes.length) return [];
  const list = await locodeIndex(signal);
  return codes.flatMap((code): ResolvedDestination[] => {
    const hit = list.get(code);
    const pw = index?.value.byLocode.get(code);
    const c = countryByIso2(code.slice(0, 2));
    if (hit) return [{ locode: code, name: hit.name, country: c ? { de: c.de, en: c.en } : null, lat: hit.lat, lon: hit.lon, derived: true }];
    if (pw) return [{ locode: code, name: pw.name, country: c ? { de: c.de, en: c.en } : null, lat: pw.lat, lon: pw.lon, derived: true }];
    return [];
  });
}

/** Für Tests */
export const setLocodeIndex = (list: PortLocation[] | null) => { locodes = list ? new Map(list.map((l) => [l.locode, l])) : null; locodesLoading = null; };
