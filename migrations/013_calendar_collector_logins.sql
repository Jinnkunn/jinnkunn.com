-- When the website sign-in used by each calendar app ends, so Site Admin can
-- ask for a new one in time. Holds the date only, never the token.
-- This is a reminder, not calendar data: it is not part of the verified mirror.
CREATE TABLE IF NOT EXISTS calendar_collector_logins (
  collector_id      TEXT PRIMARY KEY,
  login_expires_at  TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
