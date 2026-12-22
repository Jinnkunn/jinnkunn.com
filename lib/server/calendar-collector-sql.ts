// Which app feeds the public calendar, when it last synced, and when its website
// sign-in ends. Site Admin and the alert emails must agree on this.

/**
 * Docs supersedes the older collectors, so cleaning up one of those must not
 * make a stopped Docs sync look recent.
 */
export const CURRENT_COLLECTOR_SQL = `
  SELECT collector_id, MAX(synced_at) AS last_synced_at
    FROM calendar_sync_state
   GROUP BY collector_id
   ORDER BY collector_id LIKE 'electron-macos:%' DESC, last_synced_at DESC
   LIMIT 1`;

export const COLLECTOR_LOGIN_SQL =
  "SELECT login_expires_at FROM calendar_collector_logins WHERE collector_id = ?";
