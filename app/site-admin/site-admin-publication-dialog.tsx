"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StatusNotice } from "@/components/ui/status-notice";
import { PAPER_ID_HINT, parsePaperId, type PublicationLookup } from "@/lib/shared/publication-lookup";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { readJson, SiteAdminRequestError } from "./site-admin-http";
import { applyLookup, findDuplicatePublication, newPublication } from "./site-admin-publication-draft";
import { StructuredCollectionEntryForm } from "./site-admin-structured-collection-editor";
import { publicationEntryIssues, type PublicationDraftEntry } from "./site-admin-structured-collection-model";
import { PUBLICATION_ENTRY_FIELDS } from "./site-admin-structured-collection-schema";
import styles from "./site-admin-dashboard.module.css";

function lookupError(failure: unknown): string {
  const { code = "", message = "" } = failure instanceof SiteAdminRequestError ? failure : {};
  if (code.startsWith("PUBLICATION_")) return message;
  return `The lookup did not get through${message ? ` (${message})` : ""}. Try again, or fill in the form yourself.`;
}

type YearOfNewPaper = { chosenYear?: string; defaultYear?: string };

/** Gives `children` the function that opens the window for a new paper. */
export function SiteAdminNewPublication({ items, onAdd, children }: {
  items: PublicationDraftEntry[];
  onAdd: (entry: PublicationDraftEntry) => void;
  children: (open: (year: YearOfNewPaper) => void) => ReactNode;
}) {
  const [year, setYear] = useState<YearOfNewPaper | null>(null);
  return <>
    {children(setYear)}
    {year ? <PublicationDialog {...year} items={items} onClose={() => setYear(null)}
      onAdd={(entry) => { setYear(null); onAdd(entry); }} /> : null}
  </>;
}

/** The collection saves itself after every change, so a new paper stays in this
 * window until the owner adds it. */
function PublicationDialog({ chosenYear, defaultYear, items, onClose, onAdd }: YearOfNewPaper & {
  items: PublicationDraftEntry[];
  onClose: () => void;
  onAdd: (entry: PublicationDraftEntry) => void;
}) {
  const [form, setForm] = useState(() => newPublication({ chosenYear, defaultYear }));
  const [edited, setEdited] = useState(false);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showIssues, setShowIssues] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const paperId = parsePaperId(pasted);
  const duplicate = findDuplicatePublication(form.draft, paperId, items);
  const issues = publicationEntryIssues(form.draft);

  useEffect(() => {
    input.current?.focus();
    return () => request.current?.abort();
  }, []);

  useEffect(() => {
    if (!edited) return;
    const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", askFirst);
    return () => window.removeEventListener("beforeunload", askFirst);
  }, [edited]);

  async function lookUp(event: FormEvent) {
    event.preventDefault();
    if (!paperId) return setError(PAPER_ID_HINT);
    request.current = new AbortController();
    const { signal } = request.current;
    setError("");
    setBusy(true);
    try {
      const { paper } = await readJson<{ paper: PublicationLookup }>("/api/site-admin/publication-lookup", {
        method: "POST",
        body: JSON.stringify({ id: paperId.id }),
        signal,
      });
      setForm((current) => applyLookup(current, paper, items));
    } catch (failure) {
      if (!signal.aborted) setError(lookupError(failure));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    if (!edited || window.confirm("Close without adding this paper? What you entered will be lost.")) onClose();
  }

  return <SiteAdminActionDialog title="Add publication" onClose={close} wide>
    <form className={styles.assetField} onSubmit={lookUp}>
      <label className={styles.fieldLabel}>
        DOI, arXiv link or arXiv ID
        <input ref={input} className={styles.textField} value={pasted}
          placeholder="10.1145/3442188.3445922 or arxiv.org/abs/1706.03762"
          onChange={(event) => { setPasted(event.target.value); setError(""); }} />
      </label>
      <Button type="submit" disabled={busy || !pasted.trim()}>{busy ? "Looking up…" : "Look up"}</Button>
    </form>
    <div className={styles.publicationLookupResult} role="status">
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : form.paper ? <StatusNotice tone="success">
        Filled in from {form.paper.source}. Check the details before you add the paper.
      </StatusNotice> : null}
      {form.kept.length ? <StatusNotice>
        Kept what you entered. The lookup found: {form.kept.map(({ label, found }) => `${label}: ${found}`).join("; ")}
      </StatusNotice> : null}
      {duplicate ? <StatusNotice tone="warning">
        Already in the list: “{duplicate.title}” ({duplicate.year}).
      </StatusNotice> : null}
    </div>
    <StructuredCollectionEntryForm
      item={form.draft}
      fields={PUBLICATION_ENTRY_FIELDS}
      issues={issues}
      disabled={false}
      onChange={(draft) => {
        setEdited(true);
        setForm((current) => ({ ...current, draft }));
      }}
    />
    <div className={styles.conflictActions}>
      <div role="alert">
        {showIssues && issues.length ? <StatusNotice tone="danger">{issues.map(({ message }) => message).join(" ")}</StatusNotice> : null}
      </div>
      <Button variant="subtle" onClick={close}>Cancel</Button>
      <Button tone="accent" onClick={() => issues.length ? setShowIssues(true) : onAdd(form.draft)}>
        {duplicate ? "Add anyway" : "Add publication"}
      </Button>
    </div>
  </SiteAdminActionDialog>;
}
