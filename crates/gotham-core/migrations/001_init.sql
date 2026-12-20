-- PROJECT GOTHAM · schema v1
-- Conventions: ids are TEXT (uuid v4 unless stated), times are INTEGER unix epoch milliseconds (UTC),
-- columns ending in _json hold JSON text and travel over RPC as parsed JSON, booleans are INTEGER 0/1.

CREATE TABLE application_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, layout_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

-- ── Research objects ───────────────────────────────────────────────────────
CREATE TABLE entities (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, norm_name TEXT NOT NULL DEFAULT '',
  aliases_json TEXT NOT NULL DEFAULT '[]', description TEXT, country TEXT, lat REAL, lon REAL,
  external_ids_json TEXT NOT NULL DEFAULT '{}',          -- {"wikidata":"Q..","lei":"..","source:native":".."}
  origin TEXT NOT NULL DEFAULT 'manual',                 -- manual | import | source | ai
  ai_summary TEXT, merged_into TEXT REFERENCES entities(id),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX entities_type ON entities(type, name);
CREATE INDEX entities_norm ON entities(norm_name);
CREATE INDEX entities_country ON entities(country);
CREATE INDEX entities_merged ON entities(merged_into);
CREATE INDEX entities_updated ON entities(updated_at);

CREATE TABLE entity_properties (
  id TEXT PRIMARY KEY, entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  key TEXT NOT NULL, value TEXT NOT NULL, valid_from INTEGER, valid_to INTEGER,
  source_record_id TEXT, evidence_id TEXT, origin TEXT NOT NULL DEFAULT 'manual', created_at INTEGER NOT NULL);
CREATE INDEX entity_properties_entity ON entity_properties(entity_id, key);

CREATE TABLE relationships (
  id TEXT PRIMARY KEY, from_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  type TEXT NOT NULL, label TEXT, status TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | proposed | rejected
  confidence REAL, valid_from INTEGER, valid_to INTEGER, origin TEXT NOT NULL DEFAULT 'manual', rationale TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX relationships_from ON relationships(from_id, type);
CREATE INDEX relationships_to ON relationships(to_id, type);
CREATE INDEX relationships_status ON relationships(status);

CREATE TABLE claims (
  id TEXT PRIMARY KEY, subject_id TEXT, predicate TEXT NOT NULL, value TEXT, object_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',                   -- open | supported | disputed | rejected
  origin TEXT NOT NULL DEFAULT 'manual', confidence REAL, case_id TEXT,
  valid_from INTEGER, valid_to INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX claims_subject ON claims(subject_id);
CREATE INDEX claims_case ON claims(case_id);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY, claim_id TEXT, relationship_id TEXT, entity_id TEXT, event_id TEXT,
  document_id TEXT, version INTEGER, page INTEGER, start_char INTEGER, end_char INTEGER, quote TEXT,
  article_id TEXT, source_record_id TEXT, url TEXT, origin_key TEXT,  -- origin_key: shared origin of syndicated reports
  created_at INTEGER NOT NULL);
CREATE INDEX evidence_claim ON evidence(claim_id);
CREATE INDEX evidence_rel ON evidence(relationship_id);
CREATE INDEX evidence_entity ON evidence(entity_id);
CREATE INDEX evidence_doc ON evidence(document_id);

CREATE TABLE merge_log (
  id TEXT PRIMARY KEY, winner_id TEXT NOT NULL, loser_id TEXT NOT NULL, snapshot_json TEXT NOT NULL,
  at INTEGER NOT NULL, undone_at INTEGER);

-- ── Events & places ────────────────────────────────────────────────────────
CREATE TABLE events (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,                               -- "<source_id>:<native_id>"
  layer_id TEXT NOT NULL, source_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, summary TEXT, status TEXT, severity INTEGER NOT NULL DEFAULT 0,
  event_time INTEGER, published_at INTEGER, fetched_at INTEGER NOT NULL,
  lat REAL, lon REAL, geometry_json TEXT, country TEXT, region TEXT, url TEXT, group_key TEXT,
  props_json TEXT NOT NULL DEFAULT '{}');
CREATE INDEX events_layer_time ON events(layer_id, event_time);
CREATE INDEX events_time ON events(event_time);
CREATE INDEX events_group ON events(group_key);
CREATE INDEX events_country ON events(country, event_time);
CREATE VIRTUAL TABLE events_rtree USING rtree(rid, min_lon, max_lon, min_lat, max_lat);

CREATE TABLE locations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
  kind TEXT NOT NULL DEFAULT 'marker',                   -- marker | place | region
  note TEXT, color TEXT, icon TEXT, favorite INTEGER NOT NULL DEFAULT 0, geometry_json TEXT, case_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

-- ── Cases ──────────────────────────────────────────────────────────────────
CREATE TABLE cases (
  id TEXT PRIMARY KEY, case_no TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT, question TEXT,
  status TEXT NOT NULL DEFAULT 'open',                   -- open | active | review | closed | archived
  priority TEXT NOT NULL DEFAULT 'normal',               -- low | normal | high | critical
  tags_json TEXT NOT NULL DEFAULT '[]', period_from INTEGER, period_to INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER);

CREATE TABLE case_items (
  id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,  -- entity | document | article | event | location | map_view | graph_view | search | webcam | conversation | report | url
  ref_id TEXT, label TEXT NOT NULL, payload_json TEXT, added_at INTEGER NOT NULL);
CREATE INDEX case_items_case ON case_items(case_id, kind);
CREATE UNIQUE INDEX case_items_unique ON case_items(case_id, kind, ref_id) WHERE ref_id IS NOT NULL;

CREATE TABLE notes (
  id TEXT PRIMARY KEY, case_id TEXT, entity_id TEXT, document_id TEXT, title TEXT, body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'note',                     -- note | hypothesis | question | assessment
  status TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX notes_case ON notes(case_id, kind);
CREATE INDEX notes_entity ON notes(entity_id);
CREATE INDEX notes_document ON notes(document_id);

-- ── Documents & RAG ────────────────────────────────────────────────────────
CREATE TABLE documents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, file_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  sha256 TEXT NOT NULL, lang TEXT, current_version INTEGER NOT NULL DEFAULT 1, page_count INTEGER,
  status TEXT NOT NULL DEFAULT 'indexed',                -- indexed | no_text | error
  tags_json TEXT NOT NULL DEFAULT '[]', meta_json TEXT NOT NULL DEFAULT '{}', ai_summary TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX documents_sha ON documents(sha256);

CREATE TABLE document_versions (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, sha256 TEXT NOT NULL, file_name TEXT NOT NULL, stored_name TEXT NOT NULL,
  size INTEGER NOT NULL, text_len INTEGER NOT NULL DEFAULT 0, page_count INTEGER, note TEXT, created_at INTEGER NOT NULL,
  UNIQUE(document_id, version));

CREATE TABLE document_pages (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  page INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(document_id, version, page)) WITHOUT ROWID;

CREATE TABLE document_chunks (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,                 -- explicit rowid: external-content FTS needs rowids that survive VACUUM
  id TEXT NOT NULL UNIQUE, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, page INTEGER NOT NULL, idx INTEGER NOT NULL,
  start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, text TEXT NOT NULL); -- offsets: UTF-16 code units within the page text
CREATE INDEX document_chunks_doc ON document_chunks(document_id, version, idx);
CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='document_chunks', content_rowid='rid', tokenize='unicode61 remove_diacritics 2', prefix='3 4');

CREATE TABLE annotations (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  page INTEGER NOT NULL, start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, quote TEXT NOT NULL,
  note TEXT, color TEXT NOT NULL DEFAULT '#F2A93B', created_at INTEGER NOT NULL);
CREATE INDEX annotations_doc ON annotations(document_id, version, page);

-- ── Sources ────────────────────────────────────────────────────────────────
CREATE TABLE sources (
  id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, interval_sec INTEGER, timeout_ms INTEGER,
  config_json TEXT NOT NULL DEFAULT '{}', last_ok_at INTEGER, last_err_at INTEGER, last_error TEXT,
  last_duration_ms INTEGER, requests_today INTEGER NOT NULL DEFAULT 0, requests_day TEXT,
  imported_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE source_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, at INTEGER NOT NULL, level TEXT NOT NULL,
  status INTEGER, duration_ms INTEGER, count INTEGER, message TEXT);
CREATE INDEX source_log_source ON source_log(source_id, at);
CREATE TABLE source_records (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, native_id TEXT NOT NULL, url TEXT, title TEXT,
  published_at INTEGER, fetched_at INTEGER NOT NULL, raw_json TEXT, origin_key TEXT, UNIQUE(source_id, native_id));

CREATE TABLE news_articles (
  id TEXT PRIMARY KEY,                                   -- sha1 of normalised url
  feed_id TEXT NOT NULL, publisher TEXT NOT NULL, title TEXT NOT NULL, summary TEXT, url TEXT NOT NULL,
  published_at INTEGER NOT NULL, fetched_at INTEGER NOT NULL, scope TEXT NOT NULL, category TEXT NOT NULL,
  lang TEXT, region TEXT, country TEXT, lat REAL, lon REAL, place TEXT,
  priority INTEGER NOT NULL DEFAULT 0,                   -- 0 normal, 1 important, 2 breaking
  cluster_id TEXT, agency TEXT, ai_summary TEXT);
CREATE INDEX news_time ON news_articles(published_at);
CREATE INDEX news_scope ON news_articles(scope, published_at);
CREATE INDEX news_cluster ON news_articles(cluster_id);

-- ── Live traffic (retention controlled per provider) ───────────────────────
CREATE TABLE aviation_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT, hex TEXT NOT NULL, flight TEXT, reg TEXT, type TEXT, lat REAL, lon REAL,
  alt_ft REAL, gs_kt REAL, track REAL, vr_fpm REAL, squawk TEXT, seen_at INTEGER NOT NULL, source_id TEXT NOT NULL);
CREATE INDEX aviation_hex ON aviation_records(hex, seen_at);
CREATE INDEX aviation_seen ON aviation_records(seen_at);
CREATE TABLE maritime_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT, mmsi TEXT NOT NULL, name TEXT, lat REAL, lon REAL, sog_kt REAL, cog REAL,
  heading REAL, nav_status INTEGER, seen_at INTEGER NOT NULL, source_id TEXT NOT NULL);
CREATE INDEX maritime_mmsi ON maritime_records(mmsi, seen_at);
CREATE INDEX maritime_seen ON maritime_records(seen_at);

-- ── Webcams ────────────────────────────────────────────────────────────────
CREATE TABLE webcam_sources (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT, country TEXT, lat REAL NOT NULL, lon REAL NOT NULL, operator TEXT,
  kind TEXT NOT NULL, embed_type TEXT NOT NULL, url TEXT, page_url TEXT, refresh_sec INTEGER, license TEXT,
  analysis_allowed INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'user', enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);
CREATE TABLE webcam_favorites (webcam_id TEXT PRIMARY KEY, added_at INTEGER NOT NULL);
CREATE TABLE camera_walls (id TEXT PRIMARY KEY, name TEXT NOT NULL, layout INTEGER NOT NULL, slots_json TEXT NOT NULL, updated_at INTEGER NOT NULL);

-- ── Saved views ────────────────────────────────────────────────────────────
CREATE TABLE saved_searches (id TEXT PRIMARY KEY, name TEXT NOT NULL, query TEXT NOT NULL, filters_json TEXT, created_at INTEGER NOT NULL);
CREATE TABLE search_history (id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL, hits INTEGER, at INTEGER NOT NULL);
CREATE TABLE graph_layouts (id TEXT PRIMARY KEY, name TEXT NOT NULL, case_id TEXT, data_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE map_layouts (id TEXT PRIMARY KEY, name TEXT NOT NULL, case_id TEXT, data_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE map_layers (id TEXT PRIMARY KEY, name TEXT NOT NULL, geojson_json TEXT NOT NULL, style_json TEXT, visible INTEGER NOT NULL DEFAULT 1, feature_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);

-- ── Watchlists ─────────────────────────────────────────────────────────────
CREATE TABLE watchlists (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, include_json TEXT NOT NULL DEFAULT '[]', exclude_json TEXT NOT NULL DEFAULT '[]',
  regions_json TEXT NOT NULL DEFAULT '[]', sources_json TEXT NOT NULL DEFAULT '[]', window_hours INTEGER NOT NULL DEFAULT 24,
  interval_sec INTEGER NOT NULL DEFAULT 900, priority TEXT NOT NULL DEFAULT 'normal', notify INTEGER NOT NULL DEFAULT 1,
  ai_briefing INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, last_run_at INTEGER, state_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE alerts (
  id TEXT PRIMARY KEY, watchlist_id TEXT, title TEXT NOT NULL, explanation TEXT NOT NULL, ref_kind TEXT, ref_id TEXT,
  url TEXT, priority TEXT NOT NULL DEFAULT 'normal', dedupe_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, read_at INTEGER);
CREATE INDEX alerts_time ON alerts(created_at);

-- ── AI ─────────────────────────────────────────────────────────────────────
CREATE TABLE ai_conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, case_id TEXT, mode TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE ai_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE, seq INTEGER NOT NULL, role TEXT NOT NULL, content_json TEXT NOT NULL, meta_json TEXT, created_at INTEGER NOT NULL);
CREATE INDEX ai_messages_conv ON ai_messages(conversation_id, seq);
CREATE TABLE ai_usage (id TEXT PRIMARY KEY, at INTEGER NOT NULL, model TEXT NOT NULL, purpose TEXT NOT NULL, conversation_id TEXT, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL, price_known INTEGER NOT NULL DEFAULT 1);
CREATE INDEX ai_usage_at ON ai_usage(at);
CREATE TABLE ai_cache (key TEXT PRIMARY KEY, kind TEXT NOT NULL, model TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE ai_proposals (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL,               -- entity | relationship | event | fact | contradiction
  payload_json TEXT NOT NULL, document_id TEXT, page INTEGER, quote TEXT, rationale TEXT,
  status TEXT NOT NULL DEFAULT 'pending',                -- pending | accepted | rejected
  case_id TEXT, created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE INDEX ai_proposals_status ON ai_proposals(status, created_at);

CREATE TABLE reports (id TEXT PRIMARY KEY, title TEXT NOT NULL, case_id TEXT, content_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

-- ── Audit, cache, unified search ───────────────────────────────────────────
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL DEFAULT 'user', -- user | ai | system
  action TEXT NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, case_id TEXT, label TEXT,
  before_json TEXT, after_json TEXT, group_id TEXT, undone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX audit_row ON audit_logs(table_name, row_id, at);
CREATE INDEX audit_case ON audit_logs(case_id, at);
CREATE INDEX audit_group ON audit_logs(group_id);
CREATE INDEX audit_redo ON audit_logs(undone) WHERE undone = 1;

CREATE TABLE http_cache (key TEXT PRIMARY KEY, url TEXT NOT NULL, status INTEGER NOT NULL, headers_json TEXT NOT NULL, body BLOB NOT NULL, fetched_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX http_cache_exp ON http_cache(expires_at);

-- kind: entity | document | article | event | case | note | location | report
CREATE TABLE search_docs (
  rid INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  type TEXT, source TEXT, country TEXT, place TEXT, at INTEGER, lat REAL, lon REAL, UNIQUE(kind, ref_id));
CREATE INDEX search_docs_kind ON search_docs(kind, at);
CREATE INDEX search_docs_title ON search_docs(title COLLATE NOCASE);
CREATE VIRTUAL TABLE search_fts USING fts5(title, body, place, content='search_docs', content_rowid='rid', tokenize='unicode61 remove_diacritics 2', prefix='2 3');
CREATE VIRTUAL TABLE search_tri USING fts5(title, content='search_docs', content_rowid='rid', tokenize='trigram remove_diacritics 1');

-- ── Index maintenance (added by the core) ──────────────────────────────────
CREATE TRIGGER chunks_ai AFTER INSERT ON document_chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rid, new.text);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON document_chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rid, old.text);
END;
CREATE TRIGGER chunks_au AFTER UPDATE ON document_chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rid, old.text);
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rid, new.text);
END;

CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_fts(rowid, title, body, place) VALUES (new.rid, new.title, new.body, new.place);
  INSERT INTO search_tri(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, title, body, place) VALUES ('delete', old.rid, old.title, old.body, old.place);
  INSERT INTO search_tri(search_tri, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER search_docs_au AFTER UPDATE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, title, body, place) VALUES ('delete', old.rid, old.title, old.body, old.place);
  INSERT INTO search_tri(search_tri, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO search_fts(rowid, title, body, place) VALUES (new.rid, new.title, new.body, new.place);
  INSERT INTO search_tri(rowid, title) VALUES (new.rid, new.title);
END;

-- Removing a source row always removes its search document (covers prune, cascades and raw deletes).
CREATE TRIGGER entities_sd AFTER DELETE ON entities BEGIN DELETE FROM search_docs WHERE kind = 'entity' AND ref_id = old.id; END;
CREATE TRIGGER documents_sd AFTER DELETE ON documents BEGIN DELETE FROM search_docs WHERE kind = 'document' AND ref_id = old.id; END;
CREATE TRIGGER news_sd AFTER DELETE ON news_articles BEGIN DELETE FROM search_docs WHERE kind = 'article' AND ref_id = old.id; END;
CREATE TRIGGER cases_sd AFTER DELETE ON cases BEGIN DELETE FROM search_docs WHERE kind = 'case' AND ref_id = old.id; END;
CREATE TRIGGER notes_sd AFTER DELETE ON notes BEGIN DELETE FROM search_docs WHERE kind = 'note' AND ref_id = old.id; END;
CREATE TRIGGER locations_sd AFTER DELETE ON locations BEGIN DELETE FROM search_docs WHERE kind = 'location' AND ref_id = old.id; END;
CREATE TRIGGER reports_sd AFTER DELETE ON reports BEGIN DELETE FROM search_docs WHERE kind = 'report' AND ref_id = old.id; END;
CREATE TRIGGER events_sd AFTER DELETE ON events BEGIN
  DELETE FROM search_docs WHERE kind = 'event' AND ref_id = old.id;
  DELETE FROM events_rtree WHERE rid = old.rid;
END;
