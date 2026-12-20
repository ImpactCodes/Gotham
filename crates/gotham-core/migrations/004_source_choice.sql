-- PROJECT GOTHAM · schema v4
-- FIX3: who switched a source on or off. Without it a source whose default changed later (e.g. foto-webcam: unusable until
-- 18.12., free since 19.12.) kept its old value forever, because the app only creates missing rows with the default.
--   NULL      nobody chose: the app's current default applies and may change with an update
--   'user'    the user's choice: kept as it is
--   'system', 'ai'  written by the app: follows the default like NULL
--   'legacy'  switched before this column existed; the app decides once whether the value was a choice (src/core/source.ts)
-- The core fills the column from the writer's actor whenever a write sets `enabled` (repo.rs). Only adds a column.
ALTER TABLE sources ADD COLUMN enabled_by TEXT;
UPDATE sources SET enabled_by = 'legacy';
