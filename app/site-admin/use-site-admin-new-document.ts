"use client";
import { useEffect, useRef, useState } from "react";
import { clearLocalDraft, readLocalDraft, writeLocalDraft } from "./site-admin-draft-storage";
import { emptyNewDocument, hasNewDocumentEdits, isNewDocument, type NewDocument, type NewDocumentKind } from "./site-admin-new-document";
import { todayInHalifax } from "./site-admin-structured-collection-model";

export function useSiteAdminNewDocument(actor: string) {
  const key = `${actor}:composer`;
  const [form, setForm] = useState(() => emptyNewDocument("posts", todayInHalifax()));
  const latest = useRef(form);
  const [recoverable, setRecoverable] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    const refresh = () => setRecoverable(isNewDocument(readLocalDraft(key, "new")?.form));
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [key]);

  function begin(kind: NewDocumentKind) {
    const saved = readLocalDraft<NewDocument>(key, "new")?.form;
    const next = isNewDocument(saved) ? saved : emptyNewDocument(kind, todayInHalifax());
    latest.current = next; setForm(next); setStorageFailed(false);
  }
  function clear() {
    clearLocalDraft(key, "new"); setRecoverable(false); setStorageFailed(false);
  }
  function update(patch: Partial<NewDocument>) {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setForm(next);
    if (!hasNewDocumentEdits(next)) { clear(); return; }
    const stored = writeLocalDraft(key, "new", { source: next.body, form: next, savedAt: new Date().toISOString() });
    setStorageFailed(!stored); setRecoverable(stored);
  }
  return { form, begin, update, clear, recoverable, storageFailed };
}
