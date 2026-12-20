-- PROJECT GOTHAM · schema v3
-- Finding N6 of docs/review/data-verifier-2.md: an event that disappears from its source had no end.
-- Only adds columns and an index; no row of any table is removed, and derived data (search index, cache) stays as it is.

-- fetched_at only moves when the source delivers a change. last_seen_at moves with every fetch that still lists the event.
ALTER TABLE events ADD COLUMN last_seen_at INTEGER;
UPDATE events SET last_seen_at = fetched_at;

-- Set when a complete, fresh fetch of the event's source no longer lists it (a withdrawn warning). NULL: open, or never checked.
ALTER TABLE events ADD COLUMN ended_at INTEGER;

-- The check "which open events of this layer and source are missing" must not scan the history.
CREATE INDEX events_open ON events(layer_id, source_id) WHERE ended_at IS NULL;
