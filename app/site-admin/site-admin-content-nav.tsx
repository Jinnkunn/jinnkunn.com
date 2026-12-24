import { Card } from "@/components/ui/card";
import styles from "./site-admin-dashboard.module.css";

export type ContentNavItem = {
  /** What `onChoose` gets. */
  value: string;
  label: string;
  /** How many there are, for example "12" and "entries". */
  count?: string;
  unit?: string;
  /** Something in it is saved and not on the public site yet. */
  pending?: boolean;
};

export type ContentNavGroup = {
  label: string;
  items: ContentNavItem[];
  /** Offered only by the picker, which replaces the list in a narrow window. */
  overview?: { value: string; label: string };
};

/** Everything that can be edited: one line for each, so the whole list fits beside the editor. */
export function SiteAdminContentNav({ groups, current, picked, onChoose }: {
  groups: ContentNavGroup[];
  current: string;
  /** The picker names one choice only, so a pinned document comes before its list. */
  picked: string;
  onChoose: (value: string) => void;
}) {
  return (
    <Card className={styles.sidePanel}>
      <label className={styles.mobileContentPicker}>
        <span className={styles.visuallyHidden}>Browse content</span>
        <select className={styles.textField} value={picked} onChange={(event) => onChoose(event.target.value)}>
          {groups.map(({ label, overview, items }) => (
            <optgroup key={label} label={label}>
              {overview ? <option value={overview.value}>{overview.label}</option> : null}
              {items.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </optgroup>
          ))}
        </select>
      </label>

      <nav className={styles.contentNav} aria-label="Content">
        {groups.map(({ label, items }) => (
          <div key={label} className={styles.contentNavSection} role="group" aria-label={label}>
            {/* The other groups speak for themselves. */}
            {label === "Pinned" ? <p className={styles.contentNavHeading} aria-hidden="true">{label}</p> : null}
            {items.map((item) => {
              const active = item.value === current || item.value === picked;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={styles.contentNavButton}
                  data-active={active}
                  aria-current={active ? "page" : undefined}
                  title={item.pending ? `${item.label}: saved changes are not published yet` : undefined}
                  onClick={() => onChoose(item.value)}
                >
                  <span>{item.label}</span>
                  {item.pending ? <i className={styles.pendingDot} aria-hidden="true" /> : null}
                  {item.count ? <small>{item.count}<span className={styles.visuallyHidden}> {item.unit}</span></small> : null}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </Card>
  );
}
