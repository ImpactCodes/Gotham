/**
 * Alles für den Vessel Inspector (Anforderung 15): Live-Telemetrie aus dem Bestand, vollständige Stammdaten, abgeleiteter
 * Flaggenstaat, gedeuteter Zielhafen, gespeicherter Verlauf innerhalb der Speicherdauer, Quellen und Lizenzen.
 * „Keine Treffer" (`status: 'none'`) und „Abruf fehlgeschlagen" (`status: 'error'`) bleiben getrennt.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { fmtAgo } from '@/core/format';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { isAbort, toSourceError, type SourceError } from '@/core/source';
import type { Bi } from '@/core/types';
import { CATEGORY_LABEL, stationKind } from './ais';
import { cachedStatic, getVessel, staticIndex, useVesselByMmsi } from './feed';
import { estimatePosition, type EstimatedPosition } from './interpolate';
import { FLAG_NOTE, flagFromMmsi } from './mid';
import { FIX_TYPE } from './parse';
import { resolveDestination, type ResolvedDestination } from './ports';
import { interpolationOn } from './settings';
import { loadTrack, retentionHours, trackDistanceNm } from './track';
import type { Eta, Flag, StationKind, TrackPoint, Vessel, VesselStatic } from './types';
import { courseText, metersText, rotText, speedText, type UnitSystem } from './units';

export type LookupStatus = 'ok' | 'none' | 'error' | 'skipped';
export interface SourceCredit { id: string; name: string; license: string; attribution: string }

export interface VesselDetail {
  mmsi: string;
  station: StationKind;
  /** Live-Datensatz aus dem Bestand; null, wenn das Schiff gerade nicht empfangen wird */
  live: Vessel | null;
  /** jetzt, fortgeschrieben aus Kurs und Fahrt; `estimated` kennzeichnet Schätzungen und veraltete Positionen */
  position: EstimatedPosition | null;
  static: VesselStatic | null;
  staticStatus: LookupStatus;
  staticError: SourceError | null;
  /** aus der MMSI abgeleitet (`flag.derived`), Begründung in `flagNote` */
  flag: Flag | null;
  flagNote: Bi;
  /** UN/LOCODE-Kennungen im gemeldeten Zielhafen, über das Verzeichnis gedeutet (abgeleitet) */
  destinations: ResolvedDestination[];
  destinationError: SourceError | null;
  track: TrackPoint[];
  trackError: Error | null;
  trackDistanceNm: number;
  retentionHours: number;
  /** erste gespeicherte Position im Speicherzeitraum */
  firstSeenAt: number | null;
  notes: Bi[];
  sources: SourceCredit[];
}

const credit = (id: string): SourceCredit | null => {
  const d = registry.sources.get(id);
  return d ? { id, name: d.name, license: d.license, attribution: d.attribution } : null;
};

async function lookupStatic(mmsi: string, signal?: AbortSignal): Promise<{ value: VesselStatic | null; status: LookupStatus; error: SourceError | null }> {
  const hit = cachedStatic(mmsi);
  if (hit) return { value: hit, status: 'ok', error: null };
  try {
    const st = await staticIndex(signal);
    const value = st.byMmsi.get(mmsi) ?? null;
    return { value, status: value ? 'ok' : st.error ? 'error' : 'none', error: value ? null : st.error };
  } catch (e) {
    if (isAbort(e)) throw e;
    return { value: null, status: 'error', error: toSourceError(e, 'digitraffic-ais') };
  }
}

/** Daten für den Vessel Inspector. Wirft nur bei Abbruch; Teilfehler stehen in den jeweiligen Feldern. */
export async function vesselDetail(mmsi: string, opts: { signal?: AbortSignal; now?: number; interpolate?: boolean } = {}): Promise<VesselDetail> {
  const key = mmsi.trim();
  const now = opts.now ?? Date.now();
  const live = getVessel(key);
  const station = stationKind(key);
  const [stat, trackResult] = await Promise.all([
    lookupStatic(key, opts.signal),
    loadTrack(key, { now }).then((track) => ({ track, error: null as Error | null }), (e: unknown) => {
      if (isAbort(e)) throw e;
      return { track: [] as TrackPoint[], error: e instanceof Error ? e : new Error(String(e)) };
    }),
  ]);
  const destinationText = stat.value?.destination ?? live?.destination ?? null;
  let destinations: ResolvedDestination[] = [];
  let destinationError: SourceError | null = null;
  try {
    destinations = await resolveDestination(destinationText, opts.signal);
  } catch (e) {
    if (isAbort(e)) throw e;
    destinationError = toSourceError(e, 'digitraffic-ports');
  }
  const notes: Bi[] = [];
  if (!live) notes.push({ de: 'Derzeit nicht im Empfang; gezeigt werden Stammdaten und gespeicherter Verlauf.', en: 'Not currently received; static data and stored track are shown.' });
  if (live?.outdated) notes.push({ de: `Position veraltet: letzte Meldung ${fmtAgo(live.positionAt, now)}.`, en: `Position outdated: last report ${fmtAgo(live.positionAt, now)}.` });
  if (live?.positionMode === 'dead-reckoning') notes.push({ de: 'Der Sender meldet einen Koppelort (keine Satellitenortung).', en: 'The transponder reports a dead-reckoning position (no satellite fix).' });
  if (live?.positionMode === 'inoperative') notes.push({ de: 'Der Sender meldet die Ortung als ausgefallen; die Position ist unzuverlässig.', en: 'The transponder reports its positioning system as inoperative; the position is unreliable.' });
  if (stat.status === 'none') notes.push({ de: 'Keine Stammdaten empfangen: Name, Typ, Maße und Ziel fehlen. Ohne Typ greift der Militärfilter nicht.', en: 'No static data received: name, type, dimensions and destination are missing. Without a type the military filter cannot apply.' });
  if (stat.value?.eta) notes.push({ de: 'AIS meldet die Ankunftszeit ohne Jahr; das Jahr ist ergänzt.', en: 'AIS reports the arrival time without a year; the year was added.' });
  if (destinationText) notes.push({ de: 'Zielhafen und Ankunftszeit gibt die Besatzung von Hand ein; sie können veraltet sein.', en: 'Destination and arrival time are entered manually by the crew and may be outdated.' });
  if (stat.value?.imo && stat.value.imoValid === false) notes.push({ de: 'Die gemeldete IMO-Nummer hat eine falsche Prüfziffer.', en: 'The reported IMO number has an invalid check digit.' });
  const ids = ['digitraffic-ais', ...(destinations.length ? ['digitraffic-ports'] : [])];
  return {
    mmsi: key, station, live, position: live ? estimatePosition(live, now, opts.interpolate ?? interpolationOn()) : null,
    static: stat.value, staticStatus: stat.status, staticError: stat.error,
    flag: live?.flag ?? flagFromMmsi(key), flagNote: FLAG_NOTE, destinations, destinationError,
    track: trackResult.track, trackError: trackResult.error, trackDistanceNm: trackDistanceNm(trackResult.track),
    retentionHours: retentionHours(), firstSeenAt: trackResult.track[0]?.at ?? null, notes,
    sources: ids.map(credit).filter((c): c is SourceCredit => !!c),
  };
}

/**
 * Inspektor-Daten als Hook. Stammdaten, Zielhafen und Verlauf werden beim Öffnen geladen; die Live-Telemetrie folgt jedem
 * neuen Abruf (`detail.live`), ohne erneut nachzuschlagen.
 */
export function useVesselDetail(mmsi: string | null | undefined): { detail: VesselDetail | null; loading: boolean; refresh: () => void } {
  const [state, setState] = useState<{ detail: VesselDetail | null; loading: boolean }>({ detail: null, loading: false });
  const [tick, setTick] = useState(0);
  const live = useVesselByMmsi(mmsi);
  useEffect(() => {
    if (!mmsi) { setState({ detail: null, loading: false }); return; }
    const controller = new AbortController();
    setState((s) => ({ detail: s.detail?.mmsi === mmsi ? s.detail : null, loading: true }));
    vesselDetail(mmsi, { signal: controller.signal }).then(
      (detail) => setState({ detail, loading: false }),
      (e) => { if (!isAbort(e)) { console.error('Schiffsdaten nicht geladen', e); setState({ detail: null, loading: false }); } },
    );
    return () => controller.abort();
  }, [mmsi, tick]);
  const detail = useMemo(
    () => (state.detail && live && state.detail.live !== live
      ? { ...state.detail, live, flag: live.flag ?? state.detail.flag, position: estimatePosition(live, Date.now(), interpolationOn()) }
      : state.detail),
    [state.detail, live],
  );
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { detail, loading: state.loading, refresh };
}

/* ── Felder des Inspektors ────────────────────────────────────────────── */
export interface InspectorField {
  key: 'name' | 'type' | 'flag' | 'imo' | 'mmsi' | 'callSign' | 'speed' | 'cog' | 'heading' | 'length' | 'beam' | 'draught' | 'navStatus'
    | 'destination' | 'eta' | 'lastPosition' | 'source' | 'rot' | 'positionAccuracy' | 'fixType';
  label: Bi;
  /** null: nicht verfügbar (die Oberfläche zeigt „–" oder blendet aus) */
  value: string | null;
  /** abgeleitet statt gemeldet */
  derived?: boolean;
  note?: Bi;
}

const iso = (t: number, precision: Eta['precision'] | 'minute' = 'minute') => {
  const s = new Date(t).toISOString();
  return precision === 'day' ? s.slice(0, 10) : `${s.slice(0, 10)} ${s.slice(11, 16)} UTC`;
};

/** Felder in der Reihenfolge von Anforderung 15, dazu Drehrate, Ortungsgenauigkeit und Ortungsgerät */
export function inspectorFields(d: VesselDetail, units: UnitSystem = 'nautical', now = Date.now()): InspectorField[] {
  const v = d.live;
  const s = d.static;
  const type = s?.shipType ?? v?.shipType ?? null;
  const dims = s?.dimensions;
  const eta = s?.eta ?? v?.eta ?? null;
  const L = (de: string, en: string): Bi => ({ de, en });
  const t = (b: Bi | null | undefined) => (b ? tr(b.de, b.en) : null);
  const dest = s?.destination ?? v?.destination ?? null;
  const resolved = d.destinations.map((x) => `${x.locode} = ${x.name}${x.country ? ` (${t(x.country)})` : ''}`).join('; ');
  const fields: InspectorField[] = [
    { key: 'name', label: L('Schiffsname', 'Vessel name'), value: s?.name ?? v?.name ?? null },
    {
      key: 'type', label: L('Schiffstyp', 'Vessel type'), value: type && type.code != null ? `${t(type.label)} (${type.code})` : null,
      note: type?.category === 'cargo' || type?.category === 'passenger' ? CATEGORY_LABEL[type.category] : undefined,
    },
    { key: 'flag', label: L('Flaggenstaat', 'Flag state'), value: d.flag ? `${t(d.flag.name)} (MID ${d.flag.mid})` : null, derived: true, note: d.flagNote },
    { key: 'imo', label: L('IMO-Nummer', 'IMO number'), value: s?.imo ?? v?.imo ?? null, note: s?.imo && s.imoValid === false ? L('Prüfziffer falsch', 'Invalid check digit') : undefined },
    { key: 'mmsi', label: L('MMSI', 'MMSI'), value: d.mmsi },
    { key: 'callSign', label: L('Rufzeichen', 'Call sign'), value: s?.callSign ?? v?.callSign ?? null },
    { key: 'speed', label: L('Geschwindigkeit über Grund', 'Speed over ground'), value: speedText(v?.sogKt, units, v?.sogAtLeast) },
    { key: 'cog', label: L('Kurs über Grund', 'Course over ground'), value: courseText(v?.cogDeg) },
    { key: 'heading', label: L('Schiffsausrichtung', 'Heading'), value: courseText(v?.headingDeg) },
    { key: 'length', label: L('Länge', 'Length'), value: metersText(dims?.lengthM ?? v?.lengthM, units, dims?.lengthAtLeast ?? v?.lengthAtLeast) },
    { key: 'beam', label: L('Breite', 'Beam'), value: metersText(dims?.beamM ?? v?.beamM, units, dims?.beamAtLeast ?? v?.beamAtLeast) },
    { key: 'draught', label: L('Tiefgang', 'Draught'), value: metersText(s?.draughtM ?? v?.draughtM, units, s?.draughtAtLeast ?? v?.draughtAtLeast, 1) },
    { key: 'navStatus', label: L('Navigationsstatus', 'Navigational status'), value: t(v?.navStatus?.label) },
    {
      key: 'destination', label: L('Gemeldeter Zielhafen', 'Reported destination'), value: dest ? (resolved ? `${dest} (${resolved})` : dest) : null,
      derived: resolved ? true : undefined, note: resolved ? L('UN/LOCODE über das Hafenverzeichnis gedeutet', 'UN/LOCODE resolved via the port directory') : undefined,
    },
    {
      key: 'eta', label: L('Gemeldete Ankunftszeit', 'Reported arrival time'), value: eta ? iso(eta.at, eta.precision) : null,
      note: eta ? L(`Jahr ergänzt (AIS ohne Jahr)${eta.precision === 'day' ? ', ohne Uhrzeit gemeldet' : ''}`, `Year added (AIS has no year)${eta.precision === 'day' ? ', reported without time' : ''}`) : undefined,
    },
    {
      key: 'lastPosition', label: L('Letzte Positionsmeldung', 'Last position report'),
      value: v?.positionAt != null ? `${iso(v.positionAt)} (${fmtAgo(v.positionAt, now)})` : d.track.length ? `${iso(d.track[d.track.length - 1].at)} (${tr('gespeichert', 'stored')})` : null,
      note: v?.outdated ? L('veraltet', 'outdated') : undefined,
    },
    { key: 'source', label: L('Datenquelle', 'Data source'), value: d.sources.map((c) => `${c.name} (${c.license})`).join(', ') || null },
    { key: 'rot', label: L('Drehrate', 'Rate of turn'), value: rotText(v?.rot) },
    {
      key: 'positionAccuracy', label: L('Ortungsgenauigkeit', 'Position accuracy'),
      value: v?.positionAccurate == null ? null : v.positionAccurate ? tr('besser als 10 m', 'better than 10 m') : tr('schlechter als 10 m', 'worse than 10 m'),
    },
    { key: 'fixType', label: L('Ortungsgerät', 'Position fixing device'), value: s?.positionFixType != null ? t(FIX_TYPE[s.positionFixType]) : null },
  ];
  return fields;
}
