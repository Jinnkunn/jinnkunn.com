-- Which problems the site has emailed its owner about, so that nobody gets the
-- same email every hour. A row goes away when its problem is over.
-- cloudflare/owner-alerts.mjs also creates the table on its first run; this file
-- keeps the schema in the canonical migrations path.

CREATE TABLE IF NOT EXISTS open_alerts (
  topic         TEXT PRIMARY KEY, -- what was checked, for example "calendar"
  reason        TEXT NOT NULL,    -- what is wrong with it
  since         INTEGER NOT NULL, -- when that was first seen
  last_sent_at  INTEGER           -- last email about it, NULL if none yet
);
