import type { FailKind } from '@/core/source';
import type { BBox, Bi } from '@/core/types';

/* ── Geocoding ────────────────────────────────────────────────────────── */
export type GeoProvider = 'geoapify' | 'nominatim' | 'photon';

export interface AddressHit {
  /** `anbieter:kennung`, bei OSM-Daten `nominatim:way/123` */
  id: string;
  provider: GeoProvider;
  /** vollständige Anzeige des Anbieters */
  label: string;
  name?: string;
  lat: number; lon: number;
  /** Ausdehnung [West, Süd, Ost, Nord], falls bekannt */
  bbox?: BBox;
  /** Art in Worten des Anbieters (house, city, street …) */
  kind?: string;
  country?: string;            // ISO-3166 alpha-2, groß
  countryName?: string;
  region?: string;             // Bundesland, Staat
  county?: string;
  city?: string; postcode?: string; street?: string; housenumber?: string;
  importance?: number;
  osm?: { type: 'node' | 'way' | 'relation'; id: number };
  attribution: string;
  /** Abrufzeit der Antwort, aus der der Treffer stammt (`geocode` setzt sie); Grundlage der Fundstelle in Fallakten */
  fetchedAt?: number;
}

export interface ProviderFailure { provider: GeoProvider; kind: FailKind; status?: number; message: string; retryAt?: number }

/**
 * ok: Treffer · empty: Anbieter hat geantwortet, nichts gefunden · error: kein Anbieter hat geantwortet ·
 * invalid: Eingabe zu kurz oder leer, nichts abgefragt
 */
export type GeocodeStatus = 'ok' | 'empty' | 'error' | 'invalid';

export interface GeocodeResult {
  status: GeocodeStatus;
  query: string;
  hits: AddressHit[];
  /** Anbieter, der geantwortet hat */
  provider: GeoProvider | null;
  /** erster Anbieter, der ausfiel, wenn ein anderer eingesprungen ist */
  fallbackFrom: GeoProvider | null;
  failures: ProviderFailure[];
  /** Geoapify übersprungen (kein Schlüssel oder abgeschaltet); kein Fehler */
  skipped: { provider: GeoProvider; reason: Bi }[];
  /** mehrere gleichnamige Orte an verschiedenen Stellen: der Nutzer muss wählen */
  ambiguous: boolean;
  namesakes: string[];
  /** wegen Land- oder Ausschnittsgrenze verworfen */
  filtered: number;
  fetchedAt: number | null;
  stale: boolean;
  fromCache: boolean;
  note?: Bi;
}

export interface GeocodeOptions {
  signal?: AbortSignal;
  /** höchstens so viele Treffer (Standard 8, höchstens 20) */
  limit?: number;
  lang?: 'de' | 'en';
  /** Land als harte Grenze (ISO alpha-2). Treffer ohne Landangabe fallen dann weg. */
  country?: string;
  /** Region (Bundesland, Staat) als harte Grenze, genau wie der Anbieter sie schreibt, z. B. „Schleswig-Holstein" */
  region?: string;
  /** Ausschnitt als harte Grenze [West, Süd, Ost, Nord] */
  bbox?: BBox;
  /** bevorzugte Nähe [lon, lat]; nur Gewichtung, keine Grenze */
  near?: [lon: number, lat: number];
}

/* ── Umgebungssuche ───────────────────────────────────────────────────── */
export type PoiCategory =
  | 'restaurant' | 'pizzeria' | 'fast_food' | 'supermarket' | 'fuel' | 'hotel' | 'hospital' | 'pharmacy'
  | 'police' | 'fire_station' | 'ambulance_station' | 'train_station' | 'stop' | 'car_repair' | 'webcam';

/**
 * geoapify: Geoapify Places (Schlüssel) · overpass: OpenStreetMap über eine Overpass-Instanz der Ausweichkette ·
 * photon: Photon (komoot), nur Teilergebnis (höchstens 50 nächste Objekte je Abruf) · webcams: Webcam-Modul der App
 */
export type PoiProvider = 'geoapify' | 'overpass' | 'photon' | 'webcams';

/** Woher die Objekte einer Suche oder Ebene gerade stammen; für Ebenen-Info, Umgebungssuche und Deutschland-Ansicht */
export interface PoiOrigin {
  /** z. B. „OpenStreetMap über maps.mail.ru (VK Maps)" oder „Photon (komoot), Teilergebnis: höchstens 50 nächste Objekte" */
  label: Bi;
  providers: PoiProvider[];
  /** Hosts, die geantwortet haben (Overpass-Instanz, photon.komoot.io, api.geoapify.com) */
  hosts: string[];
  /** nur ein Teil der Objekte: Photon-Ersatz oder Höchstzahl der Antwort erreicht */
  partial: boolean;
  /** ganz oder teilweise aus dem Zwischenspeicher der App (30 min) */
  fromCache: boolean;
  /** Datenstand der OpenStreetMap-Daten laut Overpass (`timestamp_osm_base`), falls bekannt */
  dataAt: number | null;
}

/** Ein Versuch der Overpass-Ausweichkette */
export interface OverpassAttempt {
  /** Kennung der Instanz, z. B. `vk`, `fossgis` */
  instance: string;
  host: string;
  /** Kennung der Quelle im Quellenmanager */
  sourceId: string;
  /** ok: geantwortet · error: ausgefallen · skipped: pausiert (Rückzug), abgeschaltet oder außerhalb der Abdeckung */
  status: 'ok' | 'error' | 'skipped';
  failure?: PoiFailure;
  status_http?: number;
  /** bei `skipped` wegen Rückzug: frühester nächster Versuch */
  until?: number;
  reason?: Bi;
  durationMs?: number;
}

export interface Place {
  /** `anbieter:kennung` (overpass:node/123, geoapify:<place_id>, webcam:<id>) */
  id: string;
  /** derselbe OSM-Datensatz über Anbieter hinweg (osm:node/123) */
  osmKey: string | null;
  name: string | null;
  category: PoiCategory;
  lat: number; lon: number;
  /** selbst gerechnete Großkreisentfernung zum Suchmittelpunkt in Metern; null ohne Mittelpunkt (Kartenebenen) */
  distanceM: number | null;
  address: string | null;
  openingHours: string | null;
  website: string | null;
  /** öffentlich angegebene geschäftliche Kontaktdaten des Objekts; keine Mobilnummern */
  phone: string | null;
  email: string | null;
  operator: string | null;
  cuisine: string | null;
  provider: PoiProvider;
  /** Kennung der Quelle im Quellenmanager */
  sourceId: string;
  sourceName: string;
  attribution: string;
  fetchedAt: number;
  stale: boolean;
  /** Seite des Datensatzes bei OpenStreetMap */
  osmUrl: string | null;
  /** nur Webcams: Kennung im Webcam-Modul */
  cameraId?: string;
  cameraStatus?: string;
}

/** Ausfallarten der Umgebungssuche. Jede ist ein eigener Zustand und nie „keine Treffer". */
export type PoiFailure =
  | 'timeout' | 'server_timeout' | 'gateway_timeout' | 'overloaded' | 'server_error' | 'rate_limited' | 'quota' | 'rejected'
  | 'unavailable' | 'blocked' | 'offline' | 'disabled' | 'missing_secret' | 'unauthorized' | 'bad_request' | 'bad_payload' | 'http';

export interface ProviderRun {
  provider: PoiProvider;
  categories: PoiCategory[];
  /** ok/empty: hat geantwortet · error: ausgefallen · skipped: nicht eingerichtet (kein Schlüssel, abgeschaltet) */
  status: 'ok' | 'empty' | 'error' | 'skipped';
  count: number;
  fetchedAt?: number;
  stale?: boolean;
  /** Anbieter, für den dieser eingesprungen ist */
  fallbackFrom?: PoiProvider;
  failure?: PoiFailure;
  reason?: Bi;
  status_http?: number;
  retryAt?: number;
  attempts?: number;
  /** Antwort hat die Höchstzahl erreicht: es kann mehr geben */
  limitReached?: boolean;
  /** Host, der geantwortet hat (bei Overpass die Instanz der Ausweichkette) */
  host?: string;
  /** Herkunft in Worten, z. B. „OpenStreetMap über maps.mail.ru (VK Maps)" */
  label?: Bi;
  /** nur Teilergebnis (Photon) */
  partial?: boolean;
  /** aus dem Zwischenspeicher der App, ohne neuen Abruf */
  fromCache?: boolean;
  /** Overpass: alle Instanzen dieses Laufs in der Reihenfolge der Ausweichkette */
  tried?: OverpassAttempt[];
}

export interface PoiFailureInfo {
  provider: PoiProvider;
  categories: PoiCategory[];
  failure: PoiFailure;
  reason: Bi;
  status?: number;
  retryAt?: number;
  attempts?: number;
  /** Overpass: alle Instanzen der Ausweichkette mit Ergebnis */
  tried?: OverpassAttempt[];
}

export interface Dropped {
  /** nicht öffentlich oder private Wohnnutzung (Datenschutzregel) */
  private: number;
  /** außerhalb des Radius nach eigener Rechnung */
  outside: number;
  /** keiner gewählten Kategorie zuzuordnen */
  unmatched: number;
}

/**
 * ok: alle Kategorien beantwortet, Treffer vorhanden · empty: alle beantwortet, nichts gefunden ·
 * partial: ein Teil der Kategorien ist ausgefallen (`failures`) oder nur als Teilergebnis beantwortet (`subset`, Photon) ·
 * error: keine Kategorie beantwortet
 */
export type NearbyStatus = 'ok' | 'empty' | 'partial' | 'error';

export interface NearbyResult {
  status: NearbyStatus;
  center: { lat: number; lon: number };
  radiusM: number;
  categories: PoiCategory[];
  /** nach Entfernung sortiert */
  places: Place[];
  /** gefunden je Kategorie, vor der Kappung */
  counts: Partial<Record<PoiCategory, number>>;
  /** je Kategorie über `limitPerCategory` hinaus weggelassen */
  truncated: Partial<Record<PoiCategory, number>>;
  runs: ProviderRun[];
  failures: PoiFailureInfo[];
  /** Kategorien, die nur als Teilergebnis beantwortet sind (Photon nach Ausfall aller Overpass-Instanzen) */
  subset: PoiCategory[];
  /** Woher die Orte stammen; null ohne Antwort */
  origin: PoiOrigin | null;
  dropped: Dropped;
  fetchedAt: number;
  stale: boolean;
}

export interface NearbyOptions {
  signal?: AbortSignal;
  lang?: 'de' | 'en';
  /** Standard 200 je Kategorie, die nächsten zuerst */
  limitPerCategory?: number;
  /**
   * Weitere Runden durch die Overpass-Ausweichkette nach Überlast oder Zeitüberschreitung (Standard 0, höchstens 2).
   * Die Kette selbst ersetzt die frühere Wiederholung beim selben Server.
   */
  overpassRetries?: number;
  /** Wartezeit vor einer weiteren Runde (Standard 4000 ms, wächst je Runde) */
  retryDelayMs?: number;
}
