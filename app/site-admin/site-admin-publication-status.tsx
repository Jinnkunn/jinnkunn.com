import type { SiteAdminReleaseJobLike, SiteAdminReleaseProgress } from "@/lib/site-admin/release-progress";
import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import type { ReleaseJobOutcome } from "./site-admin-console-model";
import type { EditorPublicationAction } from "./site-admin-editor-publication";
import { SiteAdminPublishingProgress } from "./site-admin-publishing-progress";
import styles from "./site-admin-dashboard.module.css";

export type PublicationAttempt = {
  origin: string;
  job: SiteAdminReleaseJobLike;
  scope: string;
  outcome?: Exclude<ReleaseJobOutcome, { state: "active" }>;
};

export function SiteAdminEditorPublicationControl({ action, disabled, onReview }: {
  action: EditorPublicationAction;
  disabled: boolean;
  onReview: (scope: string) => void;
}) {
  return action.kind === "live"
    ? <Button href={action.href} external variant="subtle" size="sm">View live</Button>
    : <SaveButton onClick={() => onReview(action.scope)} pending={!disabled}>{action.label}</SaveButton>;
}

/** How the last publication is doing, or why it failed. That it worked is an ordinary message. */
export function SiteAdminPublicationStatus({ progress, outcome, onRetry, onDetails, onDismiss }: {
  progress: SiteAdminReleaseProgress | null;
  outcome?: PublicationAttempt["outcome"];
  onRetry: () => void;
  onDetails: () => void;
  onDismiss: () => void;
}) {
  if (!progress && (!outcome || outcome.state === "succeeded")) return null;
  const details = <Button onClick={onDetails} variant="ghost" size="sm">Details</Button>;
  return (
    <section className={`${styles.message} ${styles.publicationStatus}`} aria-label="Publication status">
      {progress ? <><SiteAdminPublishingProgress progress={progress} compact />{details}</> : outcome?.state !== "succeeded" && outcome ? <>
        <div role="alert">
          <strong>{outcome.state === "canceled" ? "Publishing was canceled" : outcome.failurePhase ? `${outcome.failurePhase} failed` : "Publishing failed"}</strong>
          <p>{outcome.message}</p>
          <p>Your saved changes are safe. The public site has not changed.</p>
        </div>
        <div className={styles.panelActions}>
          <Button onClick={onRetry} variant="subtle" size="sm">Review and retry</Button>
          {details}
          <Button onClick={onDismiss} variant="ghost" size="sm">Dismiss</Button>
        </div>
      </> : null}
    </section>
  );
}
