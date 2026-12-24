import type { ReactNode } from "react";
import type { PublicationReview } from "@/lib/shared/publication-snapshot";
import type { PublicationChangeDetails, PublicationFieldChange } from "@/lib/shared/publication-review-details";
import styles from "./site-admin-dashboard.module.css";

const KIND_LABELS: Record<string, string> = { added: "New", deleted: "Removed", moved: "Moved" };

/** Where nothing was before, or nothing is left, there is only one side to show. */
function FieldChanges({ fields, isNew, beforeLabel, afterLabel }: { fields: PublicationFieldChange[]; isNew: boolean; beforeLabel: string; afterLabel: string }) {
  const added = fields.every((field) => !field.before);
  const removed = !added && fields.every((field) => !field.after);
  if (added || removed) return <dl className={styles.publicationFields} data-single="true">
    {fields.map((field, index) => <div key={`${field.label}-${index}`}><dt>{field.label}{removed ? " (removed)" : isNew ? "" : " (added)"}</dt><dd><p>{field.after || field.before}</p></dd></div>)}
  </dl>;
  return <dl className={styles.publicationFields}>
    {fields.map((field, index) => <div key={`${field.label}-${index}`}>
      <dt>{field.label}{field.part ? <small> · only what changed</small> : null}</dt>
      <dd className={styles.publicationDiff}>
        <div><small>{beforeLabel}</small><p>{field.before || (field.part ? "Not there yet" : "Not set")}</p></div>
        <div><small>{afterLabel}</small><p>{field.after || "Removed"}</p></div>
      </dd>
    </div>)}
  </dl>;
}

/** One entry, and every field, tells about itself below. */
function overview({ summary, fields, entries }: PublicationChangeDetails) {
  return fields.length || (entries.length === 1 && !summary.includes(" · ")) ? "" : summary;
}

export function SiteAdminPublicationChanges({ changes, beforeLabel = "Published", afterLabel = "Saved draft", noteFor }: {
  changes: PublicationReview["changes"]; beforeLabel?: string; afterLabel?: string; noteFor?: (change: PublicationReview["changes"][number]) => ReactNode;
}) {
  return <ul className={styles.publishReviewList}>
    {changes.map((item) => <li key={item.path}>
      <h3 className={styles.reviewHeading}>{item.title}{KIND_LABELS[item.kind] ? <small> · {KIND_LABELS[item.kind]}</small> : null}</h3>
      {item.details ? <>
        <p className={styles.editorHint}>Affects: {item.details.siteWide ? "public pages across the site" : item.details.routes.length ? item.details.routes.map((route, index) => <span key={route}>
          {index ? ", " : ""}{/^\/(?!\/)[^\s\\]*$/.test(route) ? <a href={route} target="_blank" rel="noopener noreferrer">{route}</a> : route}
        </span>) : "content layout"}</p>
        {noteFor?.(item)}
        {overview(item.details) ? <p className={styles.cardText}>{overview(item.details)}</p> : null}
        {item.details.fields.length ? <FieldChanges fields={item.details.fields} isNew={item.kind === "added"} beforeLabel={beforeLabel} afterLabel={afterLabel} /> : null}
        {item.details.entries.length ? <ul className={styles.publicationEntries}>
          {item.details.entries.map((entry, index) => <li key={`${entry.kind}-${index}`}>
            <details open={item.details?.entries.length === 1}><summary>{entry.kind === "added" ? "Added" : entry.kind === "deleted" ? "Removed" : "Updated"}: <strong>{entry.title}</strong></summary>
              <FieldChanges fields={entry.fields} isNew={entry.kind === "added"} beforeLabel={beforeLabel} afterLabel={afterLabel} />
            </details>
          </li>)}
        </ul> : null}
      </> : null}
      <details className={styles.publicationSource}><summary>Advanced source comparison</summary>
        <p className={styles.editorHint}>{item.oldPath ? `${item.oldPath} → ` : ""}{item.path}</p>
        <div className={styles.publicationDiff}>
          <div><h4>{beforeLabel}</h4><pre>{item.before || "Not present"}</pre></div>
          <div><h4>{afterLabel}</h4><pre>{item.after || "Removed"}</pre></div>
        </div>
      </details>
    </li>)}
  </ul>;
}
