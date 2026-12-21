-- What the Mac mini last reported about its backups of production. The table
-- lives in the shared staging control-plane database, so Site Admin shows the
-- same warning in both environments. release-jobs-service.ts also creates it on
-- first use; this file keeps the schema in the canonical migrations path.

CREATE TABLE IF NOT EXISTS release_backup_report (
  id           TEXT PRIMARY KEY, -- always "production"
  report_json  TEXT NOT NULL,    -- BackupReport in lib/shared/backup-health.ts
  updated_at   INTEGER NOT NULL
);
