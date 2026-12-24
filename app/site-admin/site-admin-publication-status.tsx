import type { SiteAdminReleaseJobLike, SiteAdminReleaseProgress } from "@/lib/site-admin/release-progress";
import { Button } from "@/components/ui/button";
import type { ReleaseJobOutcome } from "./site-admin-console-model";
import { SiteAdminPublishingProgress } from "./site-admin-publishing-progress";
import styles from "./site-admin-dashboard.module.css";

export type PublicationAttempt = {
  origin: string;
  job: SiteAdminReleaseJobLike;
  scope: string;
  outcome?: Exclude<ReleaseJobOutcome, { state: "active" }>;
};

/** Has the same name everywhere: the window it opens tells what goes live, and asks before anything does.
 * It can also be pressed while something is unsaved, which is then saved first. */
export function SiteAdminPublishButton({ waiting, detail, unsaved = false, disabled, onPublish }: {
  /** Something here is saved and not on the public site. */
  waiting: boolean;
  detail?: string;
  unsaved?: boolean;
  disabled: boolean;
  onPublish: () => void;
}) {
  return <Button onClick={onPublish} size="sm" variant={waiting ? "solid" : "subtle"} tone={waiting ? "accent" : "neutral"}
    disabled={disabled || !(waiting || unsaved)} title={detail}>Publish…</Button>;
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
          <Button onClick={onRetry} variant="subtle" size="sm">Try again…</Button>
          {details}
          <Button onClick={onDismiss} variant="ghost" size="sm">Dismiss</Button>
        </div>
      </> : null}
    </section>
  );
}
