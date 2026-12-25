-- Who changed what in Site Admin: saves, moves, deletions, uploads, publishing
-- and sign-ins. Each environment keeps its own, next to its content, and the
-- production backup copies the table like any other.
-- lib/server/site-admin-audit-log.ts also creates the table with its first
-- event and removes rows after a year; this file keeps the schema in the
-- canonical migrations path.

CREATE TABLE IF NOT EXISTS site_admin_audit_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,    -- ISO time of the request
  actor         TEXT NOT NULL,    -- who was signed in
  action        TEXT NOT NULL,    -- for example "posts.update"
  result        TEXT NOT NULL,    -- success, source_conflict, not_found or error
  endpoint      TEXT NOT NULL,
  method        TEXT NOT NULL,
  status        INTEGER NOT NULL, -- the HTTP status that was answered
  code          TEXT,
  message       TEXT,
  metadata_json TEXT              -- the address or the name that was changed
);

CREATE INDEX IF NOT EXISTS idx_site_admin_audit_logs_at ON site_admin_audit_logs (at);
