"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import type { MutableRefObject } from "react";
import type { SiteAdminNavigationActions } from "./use-site-admin-navigation-guard";

import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading-state";
import { StatusNotice } from "@/components/ui/status-notice";
import { SiteAdminSettingsForm } from "@/components/site-admin/config/settings-form";
import { useSiteAdminConfigData } from "@/components/site-admin/config/use-config-data";
import type { NavItemRow } from "@/components/site-admin/config/types";
import formStyles from "@/components/site-admin/config/settings-form.module.css";
import { SiteAdminDraftStatus } from "./site-admin-draft-status";
import { SiteAdminMediaLibrary, type SiteAdminAsset } from "./site-admin-media-library";
import styles from "./site-admin-dashboard.module.css";

export function SiteAdminSettingsPanel({
  pending,
  live,
  onReview,
  onSaved,
  onDirtyChange,
  onSavingChange,
  navigationActions,
}: {
  /** Saved settings that are not on the public site yet, or known to be. */
  pending: boolean;
  live: boolean;
  onReview: () => void;
  onSaved: () => void;
  /** Lets the console include the settings draft in its unsaved-changes guard. */
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  navigationActions?: MutableRefObject<SiteAdminNavigationActions | null>;
}) {
  const {
    busy,
    err,
    nav,
    navByGroup,
    draftSettings,
    settingsDirty,
    settingsSavedAt,
    navDraft,
    setDraftSettings,
    saveSettings,
    updateNavDraftField,
    saveAllNavRows,
    addNavRow,
    saveDrafts,
    discardDrafts,
  } = useSiteAdminConfigData({ onSaved });
  const [section, setSection] = useState<"site" | "appearance" | "navigation">("site");
  const [cvPickerOpen, setCvPickerOpen] = useState(false);
  // Settings keep only the file's address, so its name is known just after a choice.
  const [pickedCv, setPickedCv] = useState<SiteAdminAsset | null>(null);
  const pendingNavCount = Object.keys(navDraft).length;
  const dirty = settingsDirty || pendingNavCount > 0;

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [onDirtyChange, dirty]);
  useEffect(() => {
    onSavingChange?.(busy);
    return () => onSavingChange?.(false);
  }, [busy, onSavingChange]);
  useLayoutEffect(() => {
    if (!navigationActions) return;
    navigationActions.current = { save: saveDrafts, discard: discardDrafts };
    return () => { navigationActions.current = null; };
  });

  function navValue<K extends keyof NavItemRow>(row: NavItemRow, key: K): NavItemRow[K] {
    return (navDraft[row.rowId]?.[key] as NavItemRow[K] | undefined) ?? row[key];
  }

  function moveNavRow(rows: NavItemRow[], index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= rows.length) return;
    const reordered = [...rows];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(nextIndex, 0, moved);
    reordered.forEach((row, order) => updateNavDraftField(row.rowId, { order }));
  }

  return (
    <section className={styles.settingsWorkspace}>
      {err ? <StatusNotice tone="danger">{err}</StatusNotice> : null}
      <div className={styles.settingsLayout}>
        <nav className={styles.settingsSubnav} aria-label="Settings sections">
          <button
            type="button"
            data-active={section === "site"}
            onClick={() => setSection("site")}
          >
            <strong>Site and SEO</strong>
            <small>Identity, sharing, and advanced policy</small>
          </button>
          <button
            type="button"
            data-active={section === "appearance"}
            onClick={() => setSection("appearance")}
          >
            <strong>Appearance</strong>
            <small>Monochrome scope and schedule</small>
          </button>
          <button
            type="button"
            data-active={section === "navigation"}
            onClick={() => setSection("navigation")}
          >
            <strong>Navigation</strong>
            <small>{nav.length} links · {pendingNavCount || "no"} unsaved</small>
          </button>
        </nav>

        <div className={styles.settingsContent}>
          <SiteAdminDraftStatus dirty={dirty} saving={busy} pending={pending} live={live} savedAt={settingsSavedAt}
            failed={dirty && Boolean(err)} onRetry={() => void saveDrafts()} onReview={onReview} />
          {section === "site" || section === "appearance" ? (
            <section className={styles.settingsSection}>
              <div className={styles.settingsHeader}>
                <div>
                  <p className={styles.cardLabel}>
                    {section === "appearance" ? "Appearance" : "Site settings"}
                  </p>
                  <h2 className={styles.panelTitle}>
                    {section === "appearance" ? "Public presentation" : "Identity and discovery"}
                  </h2>
                </div>
              </div>
              {draftSettings ? (
                <div className={formStyles.host}>
                  <SiteAdminSettingsForm
                    draftSettings={draftSettings}
                    busy={busy}
                    dirty={settingsDirty}
                    view={section}
                    cvFilename={pickedCv?.url === draftSettings.cvUrl ? pickedCv.filename : ""}
                    setDraftSettings={setDraftSettings}
                    onChooseCv={() => setCvPickerOpen(true)}
                    onSaveSettings={() => void saveSettings()}
                  />
                </div>
              ) : (
                <LoadingState label="Loading settings…" />
              )}
            </section>
          ) : (
            <section className={styles.settingsSection}>
              <div className={styles.settingsHeader}>
                <div>
                  <p className={styles.cardLabel}>Navigation</p>
                  <h2 className={styles.panelTitle}>Public links</h2>
                  <p className={styles.cardText}>
                    Edit labels, routes, visibility, and display order.
                  </p>
                </div>
                <div className={styles.panelActions}>
                  <Button
                    onClick={() => void addNavRow("top")}
                    variant="subtle"
                    size="sm"
                    disabled={busy}
                  >
                    Add primary
                  </Button>
                  <Button
                    onClick={() => void addNavRow("more")}
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                  >
                    Add more
                  </Button>
                  <SaveButton onClick={() => void saveAllNavRows()} pending={pendingNavCount > 0} disabled={busy}>
                    Save all
                  </SaveButton>
                </div>
              </div>
              {(["top", "more"] as const).map((group) => {
                const rows = [...navByGroup[group]].sort(
                  (left, right) => Number(navValue(left, "order")) - Number(navValue(right, "order")),
                );
                return (
                  <div className={styles.settingsNavGroup} key={group}>
                    <div className={styles.settingsNavGroupHeader}>
                      <strong>{group === "top" ? "Primary" : "More"}</strong>
                      <small>{rows.length} links</small>
                    </div>
                    <div className={styles.settingsNavList}>
                      {rows.map((row, index) => (
                        <div key={row.rowId} className={styles.settingsNavRow}>
                          <input
                            className={styles.textField}
                            aria-label="Navigation label"
                            value={String(navValue(row, "label"))}
                            onChange={(event) =>
                              updateNavDraftField(row.rowId, { label: event.target.value })
                            }
                          />
                          <input
                            className={styles.textField}
                            aria-label="Navigation route"
                            value={String(navValue(row, "href"))}
                            onChange={(event) =>
                              updateNavDraftField(row.rowId, { href: event.target.value })
                            }
                          />
                          <label className={styles.checkField}>
                            <input
                              type="checkbox"
                              checked={Boolean(navValue(row, "enabled"))}
                              onChange={(event) =>
                                updateNavDraftField(row.rowId, {
                                  enabled: event.target.checked,
                                })
                              }
                            />
                            Visible
                          </label>
                          <span className={styles.navRowState}>
                            {navDraft[row.rowId] ? (
                              <span className={styles.contentStateBadge}>Edited</span>
                            ) : !navValue(row, "enabled") ? (
                              <span className={styles.contentStateBadge}>Hidden</span>
                            ) : null}
                          </span>
                          <div className={styles.navMoveControls} aria-label={`Move ${navValue(row, "label")}`}>
                            <Button
                              onClick={() => moveNavRow(rows, index, -1)}
                              variant="ghost"
                              size="sm"
                              aria-label={`Move ${navValue(row, "label")} up`}
                              title="Move up"
                              disabled={busy || index === 0}
                            >
                              ↑
                            </Button>
                            <Button
                              onClick={() => moveNavRow(rows, index, 1)}
                              variant="ghost"
                              size="sm"
                              aria-label={`Move ${navValue(row, "label")} down`}
                              title="Move down"
                              disabled={busy || index === rows.length - 1}
                            >
                              ↓
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </section>
          )}
        </div>
      </div>

      {cvPickerOpen ? (
        <div className={styles.drawerScrim} role="presentation">
          <div className={styles.mediaPickerDialog} role="dialog" aria-modal="true" aria-label="Choose a CV">
            <SiteAdminMediaLibrary
              mode="pick"
              kind="pdf"
              onClose={() => setCvPickerOpen(false)}
              onSelect={(asset) => {
                setPickedCv(asset);
                setDraftSettings((current) => (current ? { ...current, cvUrl: asset.url } : current));
                setCvPickerOpen(false);
              }}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
