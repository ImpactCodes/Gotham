import type { Bi } from '@/core/types';

/** Dienste der Autobahn-API, die als Ereignisse gelten */
export type TrafficKind = 'warning' | 'closure' | 'roadworks';

export interface TrafficEvent {
  /** `identifier` der Autobahn GmbH */
  id: string;
  kind: TrafficKind;
  /** Autobahn, z. B. „A1" */
  road: string;
  title: string;
  /** Fahrtrichtung, z. B. „Dortmund → Köln" */
  direction: string | null;
  lat: number; lon: number;
  geometry: GeoJSON.LineString | null;
  description: string[];
  /** Strecke gesperrt laut Anbieter (`isBlocked`) */
  blocked: boolean;
  /** angekündigt, noch nicht wirksam (`future`) */
  future: boolean;
  startsAt: number | null;
  endsAt: number | null;
  delayMin: number | null;
  speedKmh: number | null;
  /** z. B. SLOW_TRAFFIC, STATIONARY_TRAFFIC */
  trafficType: string | null;
  impact: { lower: string | null; upper: string | null; symbols: string[] } | null;
  /** Zulieferer der Meldung, z. B. „inrix" */
  origin: string | null;
  fetchedAt: number;
}

export interface TrafficStats {
  total: number;
  warnings: number;
  closures: number;
  roadworks: number;
  /** davon als gesperrt gemeldet */
  blocked: number;
  /** angekündigt, noch nicht wirksam */
  future: number;
  /** Staus und stockender Verkehr mit Zeitverlust */
  jams: number;
  byRoad: { road: string; count: number }[];
  longestDelays: { id: string; road: string; title: string; delayMin: number }[];
}

export interface RoadFailure { road: string; kind: TrafficKind; message: string; failKind: string }

export interface AutobahnStatus {
  at: number;
  kinds: TrafficKind[];
  roads: number;
  requests: number;
  failed: RoadFailure[];
  stale: boolean;
}

export interface RailAvailability {
  /** amtliche Störungsmeldungen der Bahn */
  official: 'unavailable';
  reason: Bi;
  /** Ersatz aus Nachrichten */
  newsLayer: string;
}
