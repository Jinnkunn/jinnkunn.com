"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useId, useState } from "react";
import { problemText } from "@/lib/shared/publication-review-details";
import type { PublicationReview } from "@/lib/shared/publication-snapshot";
import type { PublicationProblem } from "@/lib/shared/publication-validation";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { SiteAdminPublicationChanges } from "./site-admin-publication-changes";
import styles from "./site-admin-dashboard.module.css";

export function SiteAdminPublicationReviewDialog({ review, loading, error, busy, disabled, hasUnsaved, target, initialScope, note, nameOf, readScope, onClose, onRefresh, onConfirm, onIssue, onShow }: {
  review: PublicationReview | null; loading: boolean; error: string; busy: boolean;
  disabled: boolean; hasUnsaved: boolean;
  /** The site it goes to, or nothing in a local copy, which cannot publish. */
  target: string;
  initialScope: string;
  /** Why more than the open edit was chosen. It goes when something else is chosen. */
  note: string;
  nameOf: (path: string) => string;
  readScope: (scope: string, signal: AbortSignal) => Promise<PublicationReview>;
  onClose: () => void; onRefresh: () => void; onConfirm: (review: PublicationReview) => void;
  onIssue: (issue: PublicationProblem) => void;
  /** Makes a hidden page or post visible, and comes back with the new comparison. */
  onShow: (path: string) => void;
}) {
  const [choice, setChoice] = useState(initialScope);
  const scopeId = useId();
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; review?: PublicationReview; error?: string }>();
  const options = review?.availableScopes || [];
  // Some files can only go out with all the others. Which ones is known once the comparison is here.
  const together = !loading && !options.some((option) => option.id === choice) &&
    Boolean(review?.changes.some(({ path }) => choice === `document:${path}`));
  const scope = together ? "all" : choice;
  const scoped = Boolean(scope && scope !== "all");
  const canReadScope = scoped && options.some((option) => option.id === scope);
  const unavailable = scoped && Boolean(review) && !canReadScope;
  const needsSelection = !scope || unavailable;
  const key = `${scope}:${review?.baselineSha}:${review?.snapshotSha}:${refresh}`;
  useEffect(() => {
    if (!canReadScope || loading) return;
    const request = new AbortController();
    void readScope(scope, request.signal).then(
      (next) => { if (!request.signal.aborted) setLoaded({ key, review: next }); },
      (failure) => { if (!request.signal.aborted) setLoaded({ key, error: failure instanceof Error ? failure.message : String(failure) }); },
    );
    return () => request.abort();
  }, [scope, canReadScope, key, loading, readScope]);
  const result = canReadScope && loaded?.key === key ? loaded : undefined;
  const active = scope === "all" ? review : result?.review;
  const waiting = loading || (canReadScope && !result);
  const activeError = error || result?.error;
  const changes = waiting ? [] : active?.changes || [];
  const several = scope === "all" && changes.length > 1;
  const reason = choice !== initialScope ? "" : note || (together && several ? "This change goes live together with everything else you have saved." : "");
  const explanation = scope === "all" ? reason || (several ? "Everything you have saved goes live." : "")
    : canReadScope ? `${reason || "Only this goes live."} Other drafts stay saved.` : "";
  const blockers = active?.validation?.blockers || [];
  // The checks read the whole site. What is not going live now is left for later.
  const warnings = active?.validation?.warnings || [];
  const changed = new Set(active?.changes.map(({ path }) => path));
  const toCheck = warnings.filter((issue) => !issue.hidden && changed.has(issue.path));
  const elsewhere = warnings.filter((issue) => !toCheck.includes(issue));
  const hidden = new Set(active?.inventory?.filter((item) => item.hidden).map(({ path }) => path));
  /** Publishing does not show a hidden page. That is easy to miss, unless hiding it is the change. */
  const hiddenNote = ({ path, kind, details }: PublicationReview["changes"][number]) =>
    kind === "deleted" || !hidden.has(path) || details?.fields.some(({ label, before }) => label === "Visibility" && before) ? null
      : <p className={styles.hiddenNote}>It is hidden, so visitors will not see it.
        <Button size="sm" variant="subtle" disabled={busy} onClick={() => onShow(path)}>Make it visible</Button></p>;
  const issueList = (issues: PublicationProblem[]) => <ul className={styles.reviewIssueList}>
    {issues.map((issue, index) => <li key={`${issue.path}:${issue.entryId}:${issue.field}:${index}`}>
      <button type="button" onClick={() => onIssue(issue)}><strong>{nameOf(issue.path)}</strong> · {problemText(issue)}</button>
    </li>)}
  </ul>;
  return <SiteAdminActionDialog title={target ? `Publish to ${target}` : "Publish"} onClose={onClose} wide busy={busy}>
    <div className={styles.publicationReview}>
      <div className={styles.publicationScope}>
        <label htmlFor={scopeId}>Changes to publish</label>
        <select id={scopeId} className={styles.textField} value={scope} disabled={busy || loading} onChange={(event) => { setLoaded(undefined); setChoice(event.target.value); }}>
          {!scope ? <option value="">Choose a change</option> : null}
          {scoped && !canReadScope ? <option value={scope}>Current edit</option> : null}
          {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          <option value="all">All saved changes ({review?.pendingChangeCount ?? review?.changes.length ?? 0})</option>
        </select>
        {explanation ? <p className={styles.cardText}>{explanation}</p> : null}
      </div>
      {!target ? <p role="status">This is a local copy. Nothing can be published from here.</p> : null}
      {!waiting && unavailable ? <p role="status">This edit has nothing left to publish on its own. Choose another change.</p> : null}
      {hasUnsaved ? <p role="alert">Save your open draft first.</p> : null}
      {waiting ? <p role="status">Comparing your saved content with the public site…</p> : null}
      {activeError ? <p role="alert">{activeError}</p> : null}
      {blockers.length ? <section aria-label="Publication issues">
        <h3 className={styles.reviewHeading}>Needs attention before publishing</h3>
        {issueList(blockers)}
      </section> : null}
      {!needsSelection && changes.length ? <SiteAdminPublicationChanges changes={changes} beforeLabel="Now" afterLabel="After publishing" noteFor={hiddenNote} /> : null}
      {!waiting && active?.changes.length === 0 ? <p className={styles.cardText}>Nothing to publish here: it matches the public site.</p> : null}
      {!waiting && toCheck.length ? <section aria-label="Publication warnings">
        <h3 className={styles.reviewHeading}>Worth checking</h3>
        <p className={styles.cardText}>You can publish without fixing these.</p>
        {issueList(toCheck)}
      </section> : null}
      {!waiting && elsewhere.length ? <details className={styles.publicationSource}>
        <summary>{elsewhere.length} {elsewhere.length === 1 ? "note" : "notes"} about other content</summary>
        {issueList(elsewhere)}
      </details> : null}
    </div>
    <div className={`${styles.conflictActions} ${styles.publicationActions}`}>
      <Button variant="subtle" onClick={onClose}>Cancel</Button>
      {activeError || unavailable ? <Button variant="subtle" disabled={waiting || busy} onClick={() => { setRefresh((value) => value + 1); onRefresh(); }}>Refresh review</Button> : null}
      <Button tone="accent" disabled={disabled || needsSelection || waiting || Boolean(activeError) || !active?.changes.length || blockers.length > 0} aria-busy={busy} onClick={() => active && onConfirm(active)}>{busy ? "Publishing…" : several ? "Publish all changes" : "Publish"}</Button>
    </div>
  </SiteAdminActionDialog>;
}
