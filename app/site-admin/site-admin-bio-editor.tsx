"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { isBioLink, readBioTemplate, replaceBioRanges, type BioRun } from "@/lib/site-admin/bio-text-template";
import styles from "./site-admin-dashboard.module.css";

function TextRun({ value, label, disabled, change, run }: { value: string; label: string; disabled: boolean; change: (next: string) => void; run: BioRun }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (host.current && host.current.textContent !== value) host.current.textContent = value;
  }, [value]);
  return <span ref={host} className={styles.bioTextRun} data-bold={run.bold} data-italic={run.italic} data-link={Boolean(run.link)}
    contentEditable={disabled ? false : "plaintext-only"} suppressContentEditableWarning role="textbox" aria-label={label} aria-readonly={disabled}
    onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }}
    onInput={event => change(event.currentTarget.textContent || "")} />;
}

function LinkTarget({ value, label, disabled, startHere, apply, onDone }: { value: string; label: string; disabled: boolean; startHere: boolean; apply: (next: string) => void; onDone: () => void }) {
  const [draft, setDraft] = useState(value);
  return <label className={styles.bioLinkTarget}>{label}
    <input aria-label={`URL: ${label}`} className={styles.textField} value={draft} disabled={disabled} autoFocus={startHere}
      onKeyDown={event => { if ((event.key === "Enter" || event.key === "Escape") && !event.nativeEvent.isComposing) { event.preventDefault(); onDone(); } }}
      aria-invalid={draft !== value && !isBioLink(draft)} onChange={event => {
        const next = event.target.value; setDraft(next); if (isBioLink(next)) apply(next);
      }} onBlur={() => { if (!isBioLink(draft)) setDraft(value); }} />
    {draft !== value && !isBioLink(draft) ? <small role="status">Enter a web address, email link or site path to apply this link.</small> : null}
  </label>;
}

type Edit = { range: Pick<BioRun, "value" | "start" | "end">; value: string; url?: boolean };
function session(source: string) {
  return { source, displayed: source, fields: readBioTemplate(source) || [], edits: new Map<number, Edit>() };
}
export function SiteAdminBioEditor({ value, onChange, disabled, onEditComponent }: {
  value: string; onChange: (value: string) => void; disabled: boolean; onEditComponent?: (name: string) => void;
}) {
  const [model, setModel] = useState(() => session(value));
  const [openLinks, setOpenLinks] = useState<number | null>(null);
  const toggles = useRef<(HTMLButtonElement | null)[]>([]);
  if (value !== model.displayed) { setModel(session(value)); }
  const apply = (range: Edit["range"], next: string, url = false) => {
    const edits = new Map(model.edits);
    if (next === range.value) edits.delete(range.start); else edits.set(range.start, { range, value: next, url });
    const displayed = replaceBioRanges(model.source, edits);
    setModel({ ...model, edits, displayed }); onChange(displayed);
  };
  return <div className={styles.bioEditor} aria-label="Bio text">
    {model.fields.map((field, index) => {
      const links = [...new Map(field.runs.filter(r => r.link).map(r => [r.link!.start, r])).values()];
      return <div key={index} className={styles.bioField} data-kind={field.kind}>
        <div>{field.runs.map((run, n) => <TextRun key={run.start} run={run} disabled={disabled}
          value={model.edits.get(run.start)?.value ?? run.value} label={`Bio ${field.kind} ${index + 1}${field.runs.length > 1 ? `, part ${n + 1}` : ""}`}
          change={next => apply(run, next)} />)}
          {links.length ? <button type="button" className={styles.bioLinkToggle} aria-expanded={openLinks === index} ref={node => { toggles.current[index] = node; }}
            onClick={() => setOpenLinks(openLinks === index ? null : index)}>{links.length === 1 ? "Edit link" : "Edit links"}</button> : null}</div>
        {openLinks === index ? links.map((r, n) => <LinkTarget key={r.link!.start} label={model.edits.get(r.start)?.value || r.value} startHere={n === 0}
          value={model.edits.get(r.link!.start)?.value ?? r.link!.value} disabled={disabled} apply={next => apply(r.link!, next, true)}
          onDone={() => { setOpenLinks(null); toggles.current[index]?.focus(); }} />) : null}
      </div>;
    })}
    {onEditComponent && model.source.includes("<BioExperienceBlock") ? <div className={styles.linkRow}>
      <button type="button" onClick={() => onEditComponent("TeachingBlock")}>Edit teaching entries</button>
      <button type="button" onClick={() => onEditComponent("WorksBlock")}>Edit work entries</button>
    </div> : null}
  </div>;
}
