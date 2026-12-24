import type { ReactNode } from "react";
import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { SiteAdminPublishButton } from "./site-admin-publication-status";
import styles from "./site-admin-dashboard.module.css";

/** The line above an editor that keeps a draft of its own. It reads like the line above a post:
 * what is open, how it stands, and what can be done with it. */
export function SiteAdminDraftStatus({ title, state, tools, dirty, saving, pending, live, failed, needsReview, storageFailed, localSavedAt, savedAt, recovery, onSave, saveDisabled = false, onRestore, onDismiss, onReview }: {
  title: string;
  /** Shown instead of how the draft stands. */
  state?: string;
  tools?: ReactNode;
  dirty: boolean; saving: boolean; pending: boolean; live?: boolean; failed?: boolean; needsReview?: boolean; storageFailed?: boolean;
  localSavedAt?: string; savedAt?: string; recovery?: { savedAt: string } | null;
  /** Tells whether the draft was saved. */
  onSave: () => Promise<boolean>; saveDisabled?: boolean;
  onRestore?: () => void; onDismiss?: () => void;
  onReview: () => void;
}) {
  const label = state ?? (saving ? "Saving draft…" : needsReview ? "Review recovered edits before saving" : failed ? "Draft save failed" : dirty ? localSavedAt ? "Saved on this device only" : "Unsaved edits" : pending ? "Draft saved · not yet published" : live ? "Saved · matches the published site" : "Draft saved");
  const tone = state ? "blocked" : saving ? "saving" : needsReview || failed || dirty || pending ? "smart-release" : live ? "noop" : "blocked";
  async function publish() {
    if (dirty && !await onSave()) return;
    onReview();
  }
  return <div className={styles.editorChrome} role="group" aria-label="Draft status">
    <div className={styles.editorToolbar}>
      <h2 className={styles.panelTitle}>{title}</h2>
      <div className={styles.editorStatus}>
        <span className={styles.statusPill} data-state={tone} role="status" aria-live="polite">{label}</span>
        {savedAt && !dirty ? <span className={styles.editorHint} data-save-time>Saved {new Date(savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span> : null}
      </div>
      {tools ? <div className={styles.editorTools}>{tools}</div> : null}
      <div className={styles.editorSaving}>
        <SaveButton onClick={() => void onSave()} pending={dirty} disabled={saving || saveDisabled} aria-busy={saving}>
          {failed ? "Retry save" : "Save draft"}
        </SaveButton>
        <SiteAdminPublishButton waiting={pending} unsaved={dirty && !needsReview} disabled={saving || saveDisabled} onPublish={() => void publish()} />
      </div>
    </div>
    {storageFailed ? <p className={styles.editorHint} role="alert">Local recovery is unavailable in this browser. Keep this page open until the draft is saved.</p> : null}
    {recovery ? <div className={styles.linkRow}>
      <span>Local edits from {new Date(recovery.savedAt).toLocaleString()} are available.</span>
      <Button onClick={onRestore} disabled={saving} variant="subtle" size="sm">Restore local edits</Button>
      <Button onClick={onDismiss} disabled={saving} variant="ghost" size="sm">Discard local copy</Button>
    </div> : null}
  </div>;
}
