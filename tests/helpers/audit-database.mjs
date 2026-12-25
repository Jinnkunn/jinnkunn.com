// A site database for route tests that only care about the audit log. Without
// one, the events of a test run would go to a file inside the checkout.

/** `binding` stands in for `SITE_ADMIN_DB`; `events` lists what it was given. */
export function auditOnlyDatabase() {
  const events = [];
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => {
      // Anything else a route reads here would silently see an empty database.
      if (!sql.includes("site_admin_audit_logs")) throw new Error(`This database only takes audit events: ${sql.trim().slice(0, 60)}`);
      if (/^\s*INSERT\b/.test(sql)) {
        const [, actor, action, result, endpoint, method, status, code, message, metadata] = values;
        events.push({ actor, action, result, endpoint, method, status, code, message, metadata: JSON.parse(metadata) });
      }
      return { results: [], meta: { changes: 0 } };
    },
  });
  return { binding: { prepare: (sql) => statement(sql) }, events };
}
