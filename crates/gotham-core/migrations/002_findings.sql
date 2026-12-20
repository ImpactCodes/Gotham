-- PROJECT GOTHAM · schema v2
-- Findings 7, 9, 11, 12 and 17 of docs/review/data-verifier.md and the open points on document versions.
-- Only adds columns and rebuilds derived structures; no row of a source table is changed or removed.
-- After this script the core refills search_docs from the source tables (db.rs, `after_migration`).

-- ── 9: first sighting of an event ──────────────────────────────────────────
-- fetched_at moves with every fetch; an event without event_time/published_at keeps its place on the time axis here.
ALTER TABLE events ADD COLUMN first_seen_at INTEGER;
UPDATE events SET first_seen_at = fetched_at;
CREATE INDEX events_first_seen ON events(first_seen_at);

-- ── 7: where a cached answer really came from (NULL = not redirected) ──────
ALTER TABLE http_cache ADD COLUMN final_url TEXT;

-- ── Documents: type, language and metadata belong to a version ─────────────
-- Known only for the current version; older ones stay NULL and fall back to the stored file's extension.
ALTER TABLE document_versions ADD COLUMN mime TEXT;
ALTER TABLE document_versions ADD COLUMN lang TEXT;
ALTER TABLE document_versions ADD COLUMN meta_json TEXT;
UPDATE document_versions SET
  mime = (SELECT d.mime FROM documents d WHERE d.id = document_versions.document_id AND d.current_version = document_versions.version),
  lang = (SELECT d.lang FROM documents d WHERE d.id = document_versions.document_id AND d.current_version = document_versions.version),
  meta_json = (SELECT d.meta_json FROM documents d WHERE d.id = document_versions.document_id AND d.current_version = document_versions.version);

-- ── 11, 12, 17: unified search ─────────────────────────────────────────────
-- search_docs is derived data. It is emptied here and refilled by the core, because AI text moves out of `body`.
DROP TRIGGER search_docs_ai;
DROP TRIGGER search_docs_ad;
DROP TRIGGER search_docs_au;
DROP TABLE search_fts;
DELETE FROM search_docs;
INSERT INTO search_tri(search_tri) VALUES('delete-all');

ALTER TABLE search_docs ADD COLUMN ai TEXT NOT NULL DEFAULT '';          -- AI-written text, never mixed with the original
ALTER TABLE search_docs ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0; -- 1: body holds only the beginning of a long document
ALTER TABLE search_docs ADD COLUMN at_kind TEXT;                         -- what `at` means: event | published | seen | updated | created
CREATE INDEX search_docs_truncated ON search_docs(kind) WHERE truncated = 1;

CREATE VIRTUAL TABLE search_fts USING fts5(title, body, place, ai, content='search_docs', content_rowid='rid', tokenize='unicode61 remove_diacritics 2', prefix='2 3');

CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_fts(rowid, title, body, place, ai) VALUES (new.rid, new.title, new.body, new.place, new.ai);
  INSERT INTO search_tri(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, title, body, place, ai) VALUES ('delete', old.rid, old.title, old.body, old.place, old.ai);
  INSERT INTO search_tri(search_tri, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER search_docs_au AFTER UPDATE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, title, body, place, ai) VALUES ('delete', old.rid, old.title, old.body, old.place, old.ai);
  INSERT INTO search_tri(search_tri, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO search_fts(rowid, title, body, place, ai) VALUES (new.rid, new.title, new.body, new.place, new.ai);
  INSERT INTO search_tri(rowid, title) VALUES (new.rid, new.title);
END;
