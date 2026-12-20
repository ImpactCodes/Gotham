/** Typen der Watchlists (Anforderung 24). */
import type { Bi } from '@/core/types';

export type WatchPriority = 'low' | 'normal' | 'high' | 'critical';
export const PRIORITIES: WatchPriority[] = ['low', 'normal', 'high', 'critical'];
export const PRIORITY_LABEL: Record<WatchPriority, Bi> = {
  low: { de: 'Niedrig', en: 'Low' }, normal: { de: 'Normal', en: 'Normal' }, high: { de: 'Hoch', en: 'High' }, critical: { de: 'Kritisch', en: 'Critical' },
};
export const priorityRank = (p: string | null | undefined) => Math.max(0, PRIORITIES.indexOf((p ?? 'normal') as WatchPriority));

/**
 * Gespeicherte Themenbeobachtung (Tabelle `watchlists`).
 *
 * - `include`: Stichwörter, eines muss treffen. `Wort` = ganzes Wort (Groß-/Kleinschreibung, Umlaute und ß egal),
 *   `Wort*` = Wortanfang, `*wort` = Wortende, `"zwei Wörter"` = genaue Wortfolge, `A + B` = beide müssen vorkommen.
 * - `exclude`: gleiche Schreibweise; trifft einer in Titel oder Anriss einer Meldung, zählt diese Meldung nicht.
 * - `regions`: leer = überall. `DE` (Land, ISO 3166-1), `DE-SH` (Bundesland, ISO 3166-2), `bbox:W,S,O,N`.
 * - `sources`: leer = alle. `kind:news` | `kind:events`, `feed:<Feed>`, `source:<Quelle>`, `publisher:<Verlag>`,
 *   `layer:<Ebene>`, `category:<Kategorie>`, `severity:<0–4>` (Mindeststufe amtlicher Ereignisse). Einträge derselben Art
 *   gelten als Alternativen, verschiedene Arten zusammen.
 * - `windowHours`: Zeitraum; nur Meldungen und Ereignisse daraus zählen. `intervalSec`: Abstand der Läufe im Hintergrund.
 */
export interface Watchlist {
  id: string;
  name: string;
  include: string[];
  exclude: string[];
  regions: string[];
  sources: string[];
  windowHours: number;
  intervalSec: number;
  priority: WatchPriority;
  notify: boolean;
  /** KI-Briefing gewünscht; läuft im Hintergrund nur zusätzlich mit `ai.background` und angemeldetem KI-Modul */
  aiBriefing: boolean;
  enabled: boolean;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}
export type WatchlistInput = Partial<Omit<Watchlist, 'createdAt' | 'updatedAt' | 'lastRunAt'>> & { name: string; include: string[] };

/** Stand einer Meldungsgruppe oder eines Ereignisses beim letzten Lauf (in `state_json`) */
export interface StoryState {
  kind: 'news' | 'event';
  title: string;
  /** unabhängige Herkünfte (Meldungen) */
  independent: number;
  articles: number;
  publishers: string[];
  /** Vergleichsformen der Titel, um dieselbe Agenturmeldung in einer anderen Gruppe zu erkennen */
  titleKeys: string[];
  severity: number | null;
  status: string | null;
  breaking: boolean;
  lastAt: number;
  /** Alarm, der die Gruppe gemeldet hat; bei Dubletten die Gruppe, zu der sie gehört */
  duplicateOf?: string;
}
export interface WatchState { v: 1; at: number; stories: Record<string, StoryState> }

export type ChangeKind = 'new' | 'changed' | 'ended';

export interface KeywordHit {
  /** Stichwort, wie es in der Watchlist steht */
  term: string;
  field: 'title' | 'summary' | 'category' | 'region' | 'type';
  /** getroffene Wörter im Original */
  matched: string;
  /** Ausschnitt um die Fundstelle */
  excerpt: string;
}

export interface RegionHit {
  region: string;
  label: string;
  /** Grundlage: Ort im Titel (Kartenpunkt), Land laut Titel, Berichtsgebiet des Feeds, Nennung im Text, Ereignisdaten, Koordinate */
  basis: 'place' | 'scene' | 'feed' | 'text' | 'event' | 'coords';
  detail: string;
}

/** Nachvollziehbare Begründung eines Alarms; steht als JSON in `alerts.explanation` */
export interface AlertExplanation {
  v: 1;
  watchlist: { id: string; name: string };
  change: ChangeKind;
  /** Was sich gegenüber dem letzten Lauf geändert hat, als Sätze */
  changes: string[];
  previousRunAt: number | null;
  runAt: number;
  story: {
    key: string; kind: 'news' | 'event'; title: string; url: string | null; independent: number; articles: number;
    publishers: string[]; agencies: string[];
    /** Übernahmen derselben Meldung, die keinen eigenen Alarm ausgelöst haben */
    copies: { title: string; publisher: string }[];
  };
  /** Die Meldung oder das Ereignis, das ausgelöst hat */
  trigger: {
    refKind: 'article' | 'event'; refId: string; title: string; source: string; url: string | null;
    publishedAt: number | null; fetchedAt: number | null; dateUnknown: boolean; severity: number | null; status: string | null;
  };
  keywords: KeywordHit[];
  region: RegionHit | null;
  /** Quellenfilter, der die Quelle zugelassen hat; null = kein Filter */
  sourceRule: string | null;
  window: { hours: number; from: number; time: number; basis: 'published' | 'fetched' | 'event' | 'seen' };
  exclusions: { checked: string[]; excludedCopies: { title: string; publisher: string; term: string }[] };
}

export interface AlertRow {
  id: string;
  watchlist_id: string | null;
  title: string;
  explanation: string;
  ref_kind: string | null;
  ref_id: string | null;
  url: string | null;
  priority: WatchPriority;
  dedupe_key: string;
  created_at: number;
  read_at: number | null;
}

export interface StoryRef { key: string; title: string; kind: 'news' | 'event' }
export interface RunResult {
  watchlistId: string;
  at: number;
  previousRunAt: number | null;
  /** Treffer dieses Laufs (Gruppen und Ereignisse nach Deduplizierung) */
  matched: number;
  scanned: { articles: number; events: number };
  /** Lesemenge am Limit; ältere Einträge des Zeitraums fehlen */
  truncated: boolean;
  diff: {
    new: StoryRef[];
    changed: (StoryRef & { changes: string[] })[];
    removed: (StoryRef & { reason: 'expired' | 'ended' | 'deleted' | 'filtered' })[];
    /** gleiche Agenturmeldung in einer anderen Gruppe: kein eigener Alarm */
    duplicates: (StoryRef & { duplicateOf: string })[];
  };
  alerts: AlertRow[];
  notified: number;
  /** Grund, warum nichts geprüft wurde */
  skipped?: 'disabled' | 'not_found';
  /**
   * Dieser Lauf hat auf einen gleichzeitig gestarteten Lauf derselben Watchlist gewartet und vergleicht mit dessen Stand:
   * Was jener neu fand, ist hier nicht mehr „neu“ (seine Alarme sind schon angelegt).
   */
  afterConcurrentRun?: boolean;
}
