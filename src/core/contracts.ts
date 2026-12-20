/**
 * The single contract between the UI and the Rust core (crates/gotham-core).
 * Every call goes through `rpc(cmd, args)`. Change this file and the Rust dispatcher together.
 */

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
export type Row = Record<string, any>;

/** Tables reachable through the generic repository. The Rust side whitelists table and column names. */
export type TableName =
  | 'workspaces' | 'entities' | 'entity_properties' | 'relationships' | 'claims' | 'evidence' | 'merge_log'
  | 'events' | 'locations' | 'cases' | 'case_items' | 'notes'
  | 'documents' | 'document_versions' | 'annotations'
  | 'sources' | 'source_log' | 'source_records' | 'news_articles'
  | 'webcam_sources' | 'webcam_favorites' | 'camera_walls'
  | 'saved_searches' | 'search_history' | 'graph_layouts' | 'map_layouts' | 'map_layers'
  | 'watchlists' | 'alerts'
  | 'ai_conversations' | 'ai_messages' | 'ai_usage' | 'ai_cache' | 'ai_proposals'
  | 'reports' | 'audit_logs';

export type WhereOp = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'like' | 'in' | 'isnull' | 'notnull';
export type Where = [column: string, op: WhereOp, value?: any];

export interface ListQuery {
  table: TableName;
  where?: Where[];                       // AND-combined, always bound as parameters
  orderBy?: { col: string; desc?: boolean }[];
  limit?: number;                        // default 500, max 50000
  offset?: number;
}

export interface NetRequest {
  url: string;
  method?: 'GET' | 'POST';
  /**
   * Values may contain "{{secret:NAME}}"; Rust substitutes it only for hosts bound to that secret. Also allowed in url query
   * values and body. The value is written as its place needs it: percent-encoded in the query and in a body sent as
   * `application/x-www-form-urlencoded`, escaped inside a JSON body (`application/json`), unchanged elsewhere.
   */
  headers?: Record<string, string>;
  body?: string;
  responseType?: 'text' | 'json' | 'base64';   // default text; text is decoded by charset header / xml prolog
  timeoutMs?: number;                           // default 20000
  retries?: number;                             // default 1, exponential backoff, honours Retry-After
  cacheTtlSec?: number;                         // >0: serve from http_cache while fresh
  staleIfError?: boolean;                       // default true: return expired cache entry when the request fails
  maxBytes?: number;                            // default 40 MiB
  sourceId?: string;                            // books the request in sources/source_log
  /**
   * What the caller expects. With it the core refuses answers that are no data although the status is 2xx:
   * an HTML page where json/xml/csv/bytes/image was expected and an empty body are errors `invalid`
   * (detail.reason 'html' | 'empty'), a verification or block page is an error `blocked`, also for 'text'.
   * An answer that cannot be of the expected kind is `invalid` as well, detail.reason names the kind:
   * 'xml' (does not start with "<"), 'csv' (markup, an object, or one line without a separator),
   * 'image' (no known image signature), 'json' (does not parse). 'bytes' and 'text' promise nothing more.
   * Refused answers are never cached and count as failed requests of the source; the last good copy is served
   * as `stale` instead. Cached copies are checked the same way: one that would be refused is not served.
   * Without `expect` only the header `cf-mitigated: challenge` is refused.
   */
  expect?: NetExpect;
}
export type NetExpect = 'json' | 'xml' | 'csv' | 'text' | 'bytes' | 'image';
/** Why a request failed although data is returned: the error the caller would have got without the cached copy. */
export interface StaleReason {
  code: string;                                 // http_status | rate_limited | timeout | network | blocked | invalid
  status?: number;                              // HTTP status, when the provider answered
  message: string;
}
export interface NetResponse {
  status: number;
  headers: Record<string, string>;
  body: any;                                    // string, parsed json or base64 string
  fromCache: boolean;
  stale: boolean;                               // the request failed; body is the last good copy, see staleReason
  fetchedAt: number;                            // time of the fetch the body comes from
  durationMs: number;
  finalUrl: string;                             // address that answered, after redirects; secrets masked, no fragment
  redirected: boolean;                          // true: finalUrl differs from the requested address (login page, moved content)
  staleReason?: StaleReason;                    // set exactly when stale is true
}

export interface SearchQuery {
  text: string;                                 // raw user query incl. operators, see docs/ARCHITECTURE.md §Search
  kinds?: string[];
  limit?: number;
  offset?: number;
  fuzzy?: boolean;                              // default true: trigram fallback when fewer than 5 exact hits
  /** Time range, `before` exclusive. Combined with after:/before: in the text: the narrower bound wins. */
  after?: number; before?: number;
  bbox?: [number, number, number, number];      // w,s,e,n
  /** These narrow the result together with the same filters in the text (AND), they never widen it. */
  country?: string; source?: string; type?: string;
  /**
   * Whose calendar `after:2024-06-01` / `before:` in the text mean: offset east of UTC in minutes
   * (`-new Date().getTimezoneOffset()`). Omit it to use the time zone of the computer the core runs on,
   * including its daylight saving rules for the date in question. `before:` excludes the named day.
   */
  tzOffsetMin?: number;
  includeAi?: boolean;                          // default true; false leaves AI-written text (ai_summary) out of the search
}
export interface SearchHit {
  kind: 'entity' | 'document' | 'article' | 'event' | 'case' | 'note' | 'location' | 'report';
  refId: string; title: string;
  snippet: string;                              // plain text, matches wrapped in \u0001 … \u0002
  type: string | null; source: string | null; country: string | null; place: string | null;
  at: number | null; lat: number | null; lon: number | null;
  /** What `at` is. Entities, cases, notes, locations and reports only have their last change, documents their import. */
  atKind: 'event' | 'published' | 'seen' | 'updated' | 'created' | null;   // seen = first fetch of an undated event
  score: number;
  fuzzy: boolean;                               // suggestion for a typing error, not an exact hit
  /** 'ai': the hit only exists because of AI-written text; the snippet is then AI text and must be shown as such. */
  matchedIn: 'text' | 'ai';
  /** Text longer than the main index (400,000 bytes). Documents are still searched completely, through their chunks; of a report only the beginning is searchable. */
  truncated: boolean;
  page: number | null;                          // page of the passage in `snippet` (long documents only)
}
export interface SearchResult {
  total: number;                                // exact hits; facets describe these
  fuzzyTotal: number;                           // hits with fuzzy: true, appended to `hits`, not part of total or facets
  hits: SearchHit[]; tookMs: number;
  facets: { kind: Record<string, number>; source: Record<string, number>; type: Record<string, number> };
  parsed: string;
}

export interface ChunkHit { id: string; documentId: string; documentTitle: string; version: number; page: number; startChar: number; endChar: number; text: string; score: number }

/**
 * `truncated`: the answer is incomplete. graph.neighbors: see NeighborData. graph.shortest_path:
 * no path within maxDepth, a longer one may exist (empty and not truncated = there is no connection).
 * Edges are rows of `relationships` plus `evidenceCount` (rows in `evidence` for the relationship) and
 * `evidenceIndependent` (of those, different origins: reports sharing an origin_key are one confirmation).
 * A relationship can be `confirmed` with evidenceCount 0: confirmed says who decided, not what backs it.
 */
export interface GraphData { nodes: Row[]; edges: Row[]; truncated: boolean }
/**
 * Time for which relationships must be valid: one moment (`at`) or a window (`validFrom`/`validTo`, either may be
 * omitted), epoch ms. A relationship without valid_from/valid_to counts at any time. `at` together with a window is `invalid`.
 */
export interface GraphValidity { at?: number; validFrom?: number; validTo?: number }
export interface NeighborData extends GraphData {
  depthUsed: number;                            // levels searched: the requested depth, at most 6
  /** Neighbours of the last searched level left out at the node limit (smallest ids are kept). What lies behind them was not looked at. */
  omitted: number;
  /** Why `truncated`: 'limit' = node limit reached, 'depth' = more depth was asked for than is searched and something lies beyond. */
  limitedBy: ('limit' | 'depth')[];
}
export interface PathData extends GraphData {
  /** true: the answer is final. With no nodes: there is no connection at all. false (= truncated): none within maxDepth, a longer one may exist. */
  exhausted: boolean;
  depthUsed: number;                            // maxDepth that was applied (1 to 12)
  /** Set when a path was found. usesProposed: at least one relationship of it is not confirmed. */
  usesProposed?: boolean;
  /** false: the relationships of the path were never valid at the same time (A–B until 2015, B–C from 2023). */
  temporalOverlap?: boolean;
  /** Only with usesProposed: true = no path over confirmed relationships exists; false = none within maxDepth. */
  confirmedExhausted?: boolean;
}

export interface ImportDocument {
  fileName: string; mime: string;
  dataBase64: string;                           // original file, stored under data/documents/<sha256>.<ext>
  title?: string; lang?: string; meta?: Record<string, Json>;   // lang/meta are stored per version; omitted ones carry over
  pages: string[];                              // extracted text per page/sheet/section (done in the UI worker)
  documentId?: string;                          // set: store as a new version of this document
  note?: string;
  caseId?: string;
}

/**
 * One event as delivered by a source. Optional fields that are missing or null were "not delivered": on a
 * refresh they keep the stored value (0 and {} are values). `clear` names the fields the source has stopped
 * delivering on purpose: they are emptied, unless the same call delivers a value for them.
 * The core adds `first_seen_at` (first fetch; undated events are placed there on the time axis),
 * `last_seen_at` (last fetch that listed the event, see events.mark_seen) and `ended_at`.
 */
export interface EventInput {
  id: string; layer_id: string; source_id: string; type?: string; title: string; summary?: string | null; status?: string | null;
  severity?: number | null; event_time?: number | null; published_at?: number | null; fetched_at: number;
  lat?: number | null; lon?: number | null; geometry_json?: any; country?: string | null; region?: string | null;
  url?: string | null; group_key?: string | null; props_json?: any;
  clear?: EventField[];
}
/** Fields of an event that can be emptied. severity becomes 0, type '', props_json {}; lat and lon go together. */
export type EventField = 'summary' | 'status' | 'severity' | 'type' | 'event_time' | 'published_at' | 'lat' | 'lon' | 'geometry_json'
  | 'country' | 'region' | 'url' | 'group_key' | 'props_json';
export interface EventQuery {
  layerIds?: string[]; from?: number; to?: number; bbox?: [number, number, number, number]; minSeverity?: number; country?: string; groupKey?: string; limit?: number;
  open?: boolean;                               // true: only events without `ended_at`
}
/** What one fetch of a source listed for a layer. */
export interface EventSighting {
  sourceId: string;
  ids: string[];                                // events of this source the fetch contained
  seenAt: number;                               // time of that fetch
  /**
   * The list is everything the source currently has for the layer: the fetch succeeded completely, is no stale
   * copy and was not limited to a map section or time window. Only then a missing event counts as ended.
   */
  complete: boolean;
}

export interface SystemInfo {
  appVersion: string; dataDir: string; dbPath: string; dbSizeBytes: number; schemaVersion: number;
  runtime: 'tauri' | 'devserver'; os: string; cpuCount: number; memTotalMb: number; memUsedMb: number; processMemMb: number;
  encryptedAtRest: boolean; startedAt: number;
}

/* ── Weltradio (crates/gotham-core/src/radio.rs): der Kern spielt nur Sender, die er selbst über ihre UUID nachschlägt ── */
export interface RadioOpened {
  session: string; uuid: string; name: string; homepage: string | null; codec: string; bitrate: number | null; countryCode: string | null;
  format: 'mp3' | 'aac';
  /** Typ für `MediaSource.addSourceBuffer` */
  mime: 'audio/mpeg' | 'audio/aac';
  /** Host, der den Ton tatsächlich liefert (nach Weiterleitungen) */
  streamHost: string;
  /** Name, den der Sender selbst angibt (icy-name) */
  icyName: string | null;
  limits: { maxRuntimeSec: number; bytesPerSec: number; idleSec: number };
}
/** Fehler wie RpcError; `detail.stage`: 'directory' (Verzeichnis) oder 'stream' (Sender) */
export interface RadioEnded { code: string; message: string; detail?: { stage?: string; reason?: string; status?: number; host?: string } }
export interface RadioChunk {
  dataBase64: string; bytes: number;
  /** „Jetzt läuft" laut Sender (ICY StreamTitle), unbestätigt */
  title: string | null; titleSeq: number;
  /** gesetzt, wenn der Strom zu Ende ist und alles gelesen wurde */
  ended: RadioEnded | null;
  totalBytes: number; bufferedBytes: number;
}

/** cmd → [args, result] */
export interface RpcMap {
  'system.info': [{}, SystemInfo];
  'system.log': [{ level: 'info' | 'warn' | 'error'; scope: string; message: string }, null];
  'system.logs': [{ limit?: number }, { at: number; level: string; scope: string; message: string }[]];
  'system.open_external': [{ url: string }, null];                       // https/http/mailto/tel only, default browser
  'system.stats': [{}, { table: string; rows: number }[]];

  /** Keys under `net.`, `secrets.` and `core.` are managed by the core: settings.all omits them, get/set/delete refuse them (`invalid`). */
  'settings.all': [{}, Record<string, any>];
  'settings.get': [{ key: string }, any];
  'settings.set': [{ key: string; value: any }, null];
  'settings.delete': [{ key: string }, null];

  'secrets.set': [{ name: string; value: string }, null];                // Windows Credential Manager
  /** Stored secrets only; access tokens the core fetches itself (e.g. opensky_token) are not listed and not settable. */
  'secrets.status': [{}, { name: string; present: boolean; hint: string | null; hosts: string[] }[]]; // hint = last 4 chars
  'secrets.delete': [{ name: string }, null];
  /**
   * Hosts of a custom secret (custom1 to custom3), at most 10. Each is normalised ("https://Api.Example.org/x" → "api.example.org");
   * wildcards and private, local or reserved addresses are refused (`invalid`). An empty list unbinds. Ask the user before calling.
   */
  'secrets.bind_hosts': [{ name: string; hosts: string[] }, { name: string; hosts: string[] }];

  /** Secrets (placeholders) only go over https; a body with a placeholder needs a Content-Type header (else `invalid`). */
  'net.fetch': [NetRequest, NetResponse];
  /**
   * User-added feeds / streams: one exact host (no wildcard, no private address), optionally only below `pathPrefix`
   * ("/" plus whole segments, no escapes). Ask the user before calling.
   */
  'net.allow_host': [{ host: string; reason: string; pathPrefix?: string | string[] }, null];
  /** pathPrefix: only addresses below these paths are allowed (hosts of shared services such as path-style S3 buckets), on every redirect hop */
  'net.allowed_hosts': [{}, { host: string; builtin: boolean; reason: string | null; pathPrefix?: string[] }[]];
  'net.remove_host': [{ host: string }, null];
  'net.clear_cache': [{}, { removed: number }];

  'repo.list': [ListQuery, Row[]];
  'repo.count': [{ table: TableName; where?: Where[] }, number];
  'repo.get': [{ table: TableName; id: string }, Row | null];
  /**
   * Insert or partial update by primary key. Missing id → uuid, created_at/updated_at are maintained. Returns the full row. Audited + search-indexed.
   * relationships: `status` must be confirmed | proposed | rejected (else `invalid`). A new one without `origin` gets that of
   * its writer (actor ai → 'ai', system → 'import', else 'manual'); without `status` only origin 'manual' is 'confirmed',
   * everything else 'proposed'. from_id/to_id naming an entity that was merged away are moved to the entity it became
   * (see the returned row); `conflict` if both ends are the same entity only because of that.
   * sources (schema 4): a row that sets `enabled` without `enabled_by` records its writer there (`user` without actor). Only
   * `enabled_by = 'user'` is a choice the app keeps; other rows follow the source's current default (src/core/source.ts).
   */
  'repo.upsert': [{ table: TableName; row: Row; actor?: 'user' | 'ai' | 'system'; group?: string }, Row];
  'repo.upsert_many': [{ table: TableName; rows: Row[]; actor?: 'user' | 'ai' | 'system'; group?: string }, { count: number }];
  'repo.delete': [{ table: TableName; id: string; actor?: 'user' | 'ai' | 'system'; group?: string }, { deleted: number }];
  'repo.delete_where': [{ table: TableName; where: Where[] }, { deleted: number }];   // where must not be empty

  'audit.undo': [{}, { label: string } | null];                          // reverts the newest not-undone user group
  'audit.redo': [{}, { label: string } | null];

  /** skipped: the stored row comes from a newer fetch (fetched_at), nothing was changed */
  'events.upsert_many': [{ events: EventInput[] }, { inserted: number; updated: number; skipped: number }];
  /**
   * Books what a fetch listed. Listed events: `last_seen_at` moves to `seenAt`, an ended event is open again.
   * Complete groups: open events of this layer and source that are not listed get `ended_at = seenAt`; their last
   * state stays. Nothing is ended by an incomplete group, and a fetch older than the stored state changes nothing.
   */
  'events.mark_seen': [{ layerId: string; groups: EventSighting[] }, { seen: number; ended: number; reopened: number }];
  /** from/to select by event_time, else published_at, else first_seen_at. Rows carry last_seen_at and ended_at (null = open or never checked). */
  'events.query': [EventQuery, Row[]];
  /** Counts events with event_time or published_at. includeUndated adds the others at their first fetch. */
  'events.histogram': [{ layerIds?: string[]; from: number; to: number; buckets: number; includeUndated?: boolean }, { t: number; n: number }[]];

  /** Partial update of known articles: null in a required column leaves the stored value. */
  'news.upsert_many': [{ articles: Row[] }, { inserted: number; insertedIds: string[] }];
  /**
   * n = articles, stories = distinct reports (articles sharing a cluster_id are one story), publishers = distinct publishers.
   * One row per bucket and country; byCountry: false gives one row per bucket (country null). Use `stories` to count confirmations.
   */
  'news.volume': [{ from: number; to: number; bucketMs: number; country?: string; byCountry?: boolean }, { t: number; country: string | null; n: number; stories: number; publishers: number }[]];

  'search.query': [SearchQuery, SearchResult];
  'search.suggest': [{ prefix: string; limit?: number }, { kind: string; refId: string; title: string }[]];
  'search.rebuild': [{}, { indexed: number; tookMs: number }];

  'docs.import': [ImportDocument, { documentId: string; version: number; duplicateOf: string | null; chunks: number }];
  'docs.pages': [{ documentId: string; version?: number }, { page: number; text: string }[]];
  /** fileName and mime are those of the requested version */
  'docs.file': [{ documentId: string; version?: number }, { fileName: string; mime: string; dataBase64: string }];
  'docs.search_chunks': [{ text: string; documentIds?: string[]; caseId?: string; limit?: number }, ChunkHit[]]; // BM25, OR-combined terms

  /** depth: default 1, at most 6 (see NeighborData.depthUsed). limit: nodes, default 300. At the limit the same neighbours are returned every time. */
  'graph.neighbors': [{ ids: string[]; depth?: number; types?: string[]; entityTypes?: string[]; includeProposed?: boolean; limit?: number } & GraphValidity, NeighborData];
  /**
   * Shortest connection, direction ignored. With includeProposed confirmed relationships are searched first; a path over
   * proposed ones is only returned when no confirmed path is found within maxDepth (default 6, at most 12).
   */
  'graph.shortest_path': [{ from: string; to: string; maxDepth?: number; includeProposed?: boolean } & GraphValidity, PathData];
  'graph.case': [{ caseId: string }, GraphData];
  'entities.find_duplicates': [{ entityId?: string; limit?: number }, { a: Row; b: Row; score: number; reason: string }[]];
  /**
   * Records of different type or with different lei/wikidata ids contradict each other: error `conflict` with
   * detail.conflicts [{ field, winner, loser }]. `force: true` merges anyway and keeps the winner's values.
   * `kept`: other registers where both held a different value (two register numbers): the loser's value stays on the
   * winner under the key `storedAs` ("hrb#2"). `dropped`: values of the loser a forced merge left on the loser's record.
   */
  'entities.merge': [{ winnerId: string; loserId: string; force?: boolean }, {
    mergeId: string;
    kept: { field: string; winner: string; loser: string; storedAs: string }[];
    dropped: { field: string; winner: string; loser: string }[];
  }];
  'entities.unmerge': [{ mergeId: string }, null];

  'cases.create': [{ title: string; description?: string; question?: string; priority?: string; tags?: string[] }, Row]; // case_no GTH-YYYY-NNNN
  'cases.duplicate': [{ caseId: string }, Row];
  'cases.export': [{ caseId: string; includeDocuments?: boolean }, { fileName: string; dataBase64: string }]; // zip with manifest.json
  'cases.import': [{ dataBase64: string }, Row];

  'traffic.record_aviation': [{ rows: Row[] }, { count: number }];
  'traffic.aviation_track': [{ hex: string; from?: number }, Row[]];
  'traffic.record_maritime': [{ rows: Row[] }, { count: number }];
  'traffic.maritime_track': [{ mmsi: string; from?: number }, Row[]];

  /**
   * Retention per table: aviation_records and maritime_records by seen_at (hours), events by their time, news_articles by
   * publication (articles in a case stay), source_log and search_history (days). A period that is omitted or 0 leaves its
   * table untouched; `deleted` only names tables a period was given for (plus http_cache, expired for a week).
   */
  'maintenance.prune': [{ aviationHours?: number; maritimeHours?: number; eventsDays?: number; newsDays?: number; logDays?: number }, { deleted: Record<string, number> }];
  'maintenance.vacuum': [{}, { before: number; after: number }];
  'maintenance.encrypt_at_rest': [{ enable: boolean }, { encrypted: boolean }]; // Windows EFS on the data directory

  'backup.create': [{ passphrase?: string; note?: string }, { fileName: string; path: string; size: number; createdAt: number; encrypted: boolean }];
  'backup.list': [{}, { fileName: string; path: string; size: number; createdAt: number; encrypted: boolean }[]];
  'backup.restore': [{ fileName: string; passphrase?: string }, { restored: boolean }]; // makes a safety backup first
  'backup.delete': [{ fileName: string }, null];

  /** Writes to the user's Downloads\Palantir GOTHAM folder (or exports dir) and returns the path. */
  'export.save': [{ fileName: string; dataBase64?: string; text?: string }, { path: string }];
  'export.reveal': [{ path: string }, null];

  'bench.seed': [{ entities: number; relationships: number }, { tookMs: number }];   // refuses unless GOTHAM_DATA_DIR ends with "bench"
  'radio.open': [{ uuid: string }, RadioOpened];
  'radio.read': [{ session: string; minBytes?: number; maxBytes?: number; waitMs?: number }, RadioChunk];
  'radio.close': [{ session: string }, { closed: boolean }];
}

export type RpcCommand = keyof RpcMap;
export type RpcArgs<K extends RpcCommand> = RpcMap[K][0];
export type RpcResult<K extends RpcCommand> = RpcMap[K][1];
export interface RpcError { code: string; message: string; detail?: any }
/** codes: not_found, invalid, forbidden_host, timeout, network, http_status, rate_limited, blocked, budget, missing_secret, db, io, conflict, unsupported */
