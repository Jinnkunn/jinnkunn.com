import { Card } from "@/components/ui/card";
import type { CalendarSync, CalendarSyncReport } from "@/lib/shared/calendar-sync-status";
import styles from "./site-admin-dashboard.module.css";

export function SiteAdminCalendarSync({ sync, report, formatWhen }: {
  sync: CalendarSync | undefined;
  report: CalendarSyncReport;
  formatWhen: (value: string) => string;
}) {
  return (
    <Card className={styles.releaseOverview}>
      <div className={styles.cardHeader}>
        <div>
          <p className={styles.cardLabel}>Calendar sync</p>
          <h2 className={styles.cardTitle}>{report.title}</h2>
        </div>
        {report.needsAttention ? (
          <span className={styles.statusPill} data-state="attention">Needs attention</span>
        ) : null}
      </div>
      <p className={styles.cardText}>{report.detail}</p>
      {sync?.lastSyncedAt ? (
        <dl className={styles.kvGrid}>
          <div>
            <dt>Last sync</dt>
            <dd><time dateTime={sync.lastSyncedAt}>{formatWhen(sync.lastSyncedAt)}</time></dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>{sync.source}</dd>
          </div>
          <div>
            <dt>Sign-in expiry</dt>
            <dd>
              {sync.loginExpiresAt
                ? <time dateTime={sync.loginExpiresAt}>{formatWhen(sync.loginExpiresAt)}</time>
                : "Not recorded yet"}
            </dd>
          </div>
        </dl>
      ) : null}
    </Card>
  );
}
