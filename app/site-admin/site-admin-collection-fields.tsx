import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { formatTeachingTerm, parseTeachingTerm, TEACHING_SEASONS, teachingAcademicYears } from "./site-admin-teaching-term";
import styles from "./site-admin-dashboard.module.css";

export function CollectionTermField({ value, onChange, disabled }: {
  value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const parsed = parseTeachingTerm(value);
  const [custom, setCustom] = useState(Boolean(value && !parsed));
  return <fieldset className={styles.collectionFieldGroup}>
    <legend>Term</legend>
    <label className={styles.collectionCustomTerm}>
      <input type="checkbox" checked={custom} disabled={disabled} onChange={(event) => setCustom(event.target.checked)} />
      Custom term
    </label>
    {custom ? <input className={styles.textField} aria-label="Term" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} /> :
      <div className={styles.collectionTermFields}>
        <label className={styles.fieldLabel}>Academic year
          <select className={styles.textField} aria-label="Academic year" disabled={disabled} value={parsed?.year || ""}
            onChange={(event) => onChange(formatTeachingTerm(event.target.value, parsed?.season || ""))}>
            <option value="">Choose year</option>
            {teachingAcademicYears(new Date().getFullYear(), parsed?.year).map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </label>
        <label className={styles.fieldLabel}>Season
          <select className={styles.textField} aria-label="Season" disabled={disabled || !parsed?.year} value={parsed?.season || ""}
            onChange={(event) => onChange(formatTeachingTerm(parsed?.year || "", event.target.value))}>
            <option value="">Choose season</option>
            {TEACHING_SEASONS.map((season) => <option key={season} value={season}>{season}</option>)}
          </select>
        </label>
      </div>}
    {value ? <output className={styles.editorHint}>{value}</output> : null}
  </fieldset>;
}

/** Short texts in an order that matters, such as the authors of a paper. */
export function CollectionListField({ label, hideLabel = false, itemLabel = label, values, onChange, disabled, placeholder }: {
  label: string;
  /** The heading above already says it. */
  hideLabel?: boolean;
  itemLabel?: string;
  values: string[];
  /** `from` holds the place each value had before, or null for a new one. */
  onChange: (values: string[], from: (number | null)[]) => void;
  disabled: boolean;
  placeholder?: string;
}) {
  const [pending, setPending] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const moved = useRef<{ place: number; step: -1 | 1 } | null>(null);
  // The buttons belong to places, so the focus goes along with the moved value.
  useEffect(() => {
    const { place, step } = moved.current || {};
    moved.current = null;
    if (place === undefined) return;
    const buttons = list.current?.children[place]?.querySelectorAll<HTMLButtonElement>("[data-step]:not(:disabled)");
    const same = Array.from(buttons || []).find((button) => button.dataset.step === String(step));
    (same || buttons?.[0])?.focus();
  }, [values]);
  const places = values.map((_, index) => index);
  function commit() {
    const value = pending.trim();
    if (!value) return;
    onChange([...values, value], [...places, null]);
    setPending("");
  }
  function move(index: number, step: -1 | 1) {
    const from = [...places];
    [from[index], from[index + step]] = [from[index + step], from[index]];
    moved.current = { place: index + step, step };
    onChange(from.map((place) => values[place]), from);
  }
  return <fieldset className={styles.collectionFieldGroup}>
    <legend className={hideLabel ? styles.visuallyHidden : undefined}>{label}</legend>
    {values.length ? <ol ref={list} className={styles.collectionTokens}>
      {values.map((value, index) => <li key={index}>
        <CollectionListItem label={`${itemLabel} ${index + 1}`} value={value} disabled={disabled}
          onChange={(next) => onChange(values.map((current, place) => place === index ? next : current), places)} />
        {values.length > 1 ? <>
          <IconButton variant="ghost" size="sm" data-step={-1} disabled={disabled || index === 0} label={`Move ${value} up`} onClick={() => move(index, -1)}>↑</IconButton>
          <IconButton variant="ghost" size="sm" data-step={1} disabled={disabled || index === values.length - 1} label={`Move ${value} down`} onClick={() => move(index, 1)}>↓</IconButton>
        </> : null}
        <IconButton variant="ghost" size="sm" disabled={disabled} label={`Remove ${value}`}
          onClick={() => { const rest = places.filter((place) => place !== index); onChange(rest.map((place) => values[place]), rest); }}>×</IconButton>
      </li>)}
    </ol> : null}
    <div className={styles.collectionTokenInput}>
      <input className={styles.textField} aria-label={`Add ${label.toLowerCase()}`} disabled={disabled}
        placeholder={placeholder || label} value={pending} onChange={(event) => setPending(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); commit(); } }} />
      <Button variant="subtle" size="sm" disabled={disabled || !pending.trim()} onClick={commit} aria-label={`Add ${label.toLowerCase()} value`}>+</Button>
    </div>
  </fieldset>;
}

function CollectionListItem({ label, value, onChange, disabled }: {
  label: string; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  // The list never holds an empty text: a cleared field keeps the text it had.
  const [typed, setTyped] = useState<string | null>(null);
  const before = useRef(value);
  return <input className={styles.textField} aria-label={label} disabled={disabled} value={typed ?? value}
    onFocus={() => { before.current = value; }}
    onChange={(event) => {
      const next = event.target.value;
      setTyped(next);
      if (next.trim()) onChange(next.trim());
    }}
    onBlur={() => {
      if (typed !== null && !typed.trim()) onChange(before.current);
      setTyped(null);
    }} />;
}
