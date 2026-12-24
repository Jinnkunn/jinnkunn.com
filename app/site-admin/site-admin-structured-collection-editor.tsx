import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChangeEvent, DragEvent, KeyboardEvent, ReactNode } from "react";

import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { SiteAdminMarkdownEditor } from "./site-admin-markdown-editor";
import { SiteAdminMediaLibrary } from "./site-admin-media-library";
import { SiteAdminPublishButton } from "./site-admin-publication-status";
import type { EditorPublicationAction } from "./site-admin-editor-publication";
import { CollectionListField, CollectionTermField } from "./site-admin-collection-fields";
import {
  formatMonthRangePeriod,
  parseMonthRangePeriod,
} from "@/lib/shared/month-range";
import {
  componentEntryDomId,
  type ComponentEntryIssue,
  type ComponentGrouping,
  type DropPlacement,
} from "./site-admin-structured-collection-model";
import type { StructuredCollectionFieldSchema } from "./site-admin-structured-collection-schema";
import styles from "./site-admin-dashboard.module.css";

type MoveDirection = -1 | 1;

type StructuredCollectionEditorProps = {
  title: string;
  count: number;
  entryLabel: string;
  addLabel: string;
  onAdd: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  grouping: ComponentGrouping;
  onGroupingChange: (value: ComponentGrouping) => void;
  visibleEntryIds: string[];
  expandedEntryIds: string[];
  onExpandedEntryIdsChange: (value: string[]) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCheckpoint: () => void;
  draftStatus: string;
  onSave: () => void;
  saveDisabled: boolean;
  showSave: boolean;
  publicationActionForEntry: (entryId: string) => EditorPublicationAction | null;
  onPublish: (entryId: string) => void;
  /** There is something to save first, or the last save is still being compared with the live site. */
  publishUnsaved: boolean;
  publishDisabled: boolean;
  issueCount: number;
  onReviewIssues: () => void;
  onReviewPreviousIssue: () => void;
  onReviewNextIssue: () => void;
  /** Takes the entry that is dropped anywhere in the list. */
  dragProps: {
    onDragOver: (event: DragEvent<HTMLElement>) => void;
    onDrop: (event: DragEvent<HTMLElement>) => void;
  };
  source: {
    fileName: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    disabled: boolean;
  };
  children: ReactNode;
};

type StructuredCollectionEntryProps = {
  id: string;
  groupLabel: string;
  previousGroupLabel: string;
  grouping: ComponentGrouping;
  title: string;
  detail: string;
  description?: string;
  onAddToGroup?: () => void;
  onEditGroup?: () => void;
  groupCount?: number;
  state: string;
  issues: ComponentEntryIssue[];
  expanded: boolean;
  dragging: boolean;
  dropTarget?: DropPlacement;
  dragDisabled: boolean;
  index: number;
  count: number;
  onToggle: () => void;
  onMove: (direction: MoveDirection) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (placement: DropPlacement) => void;
  children: ReactNode;
};

type CollectionPanel = Pick<StructuredCollectionEditorProps,
  "visibleEntryIds" | "onExpandedEntryIdsChange" | "onCheckpoint" | "draftStatus" |
  "onSave" | "saveDisabled" | "showSave" | "publicationActionForEntry" | "onPublish" | "publishUnsaved" | "publishDisabled"> & {
    host: HTMLElement | null;
    activeId: string;
    compact: boolean;
  };
const CollectionPanelContext = createContext<CollectionPanel | null>(null);

type StructuredCollectionDividerProps = {
  dragging: boolean;
  dropTarget?: DropPlacement;
  dragDisabled: boolean;
  index: number;
  count: number;
  onMove: (direction: MoveDirection) => void;
  onDelete: () => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (placement: DropPlacement) => void;
};

export function StructuredCollectionEditor({
  title,
  count,
  entryLabel,
  addLabel,
  onAdd,
  secondaryLabel,
  onSecondary,
  search,
  onSearchChange,
  grouping,
  onGroupingChange,
  visibleEntryIds,
  expandedEntryIds,
  onExpandedEntryIdsChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onCheckpoint,
  draftStatus,
  onSave,
  saveDisabled,
  showSave,
  publicationActionForEntry,
  onPublish,
  publishUnsaved,
  publishDisabled,
  issueCount,
  onReviewIssues,
  onReviewPreviousIssue,
  onReviewNextIssue,
  dragProps,
  source,
  children,
}: StructuredCollectionEditorProps) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  const activeId = expandedEntryIds.find((id) => visibleEntryIds.includes(id)) || "";
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1100px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!compact || !activeId) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = overflow; };
  }, [activeId, compact]);
  const panel: CollectionPanel = {
    host, activeId, compact, visibleEntryIds, onExpandedEntryIdsChange, onCheckpoint,
    draftStatus, onSave, saveDisabled, showSave, publicationActionForEntry, onPublish, publishUnsaved, publishDisabled,
  };
  const handleEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    if (event.key === "ArrowUp") onReviewPreviousIssue();
    else onReviewNextIssue();
  };

  return (
    <CollectionPanelContext.Provider value={panel}>
    <div className={styles.newsEditor} onKeyDown={handleEditorKeyDown}>
      <div className={styles.componentCollectionHeader}>
        <div className={styles.componentCollectionIntro}>
          <h3 className={styles.visuallyHidden}>{title}</h3>
        </div>
        <div className={styles.componentCollectionTools}>
          <label className={styles.componentSearchField}>
            <span className={styles.visuallyHidden}>Search {entryLabel}</span>
            <input
              className={styles.textField}
              type="search"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={`Search ${entryLabel}`}
            />
          </label>
          <span className={styles.collectionCount}>
            {count} {entryLabel}
          </span>
          <div className={styles.componentViewControls}>
            <label>
              <span className={styles.visuallyHidden}>Group entries</span>
              <select
                className={`${styles.textField} ${styles.contentIndexFilter}`}
                value={grouping}
                onChange={(event) =>
                  onGroupingChange(event.target.value === "none" ? "none" : "auto")
                }
                aria-label="Group entries"
              >
                <option value="auto">Grouped</option>
                <option value="none">No groups</option>
              </select>
            </label>
            <Button onClick={onUndo} variant="ghost" size="sm" disabled={!canUndo} title="Undo last edit or deletion" aria-label="Undo collection edit">↶</Button>
            <Button onClick={onRedo} variant="ghost" size="sm" disabled={!canRedo} title="Redo collection edit" aria-label="Redo collection edit">↷</Button>
            {issueCount > 0 ? (
              <div className={styles.collectionIssueControls}>
                <Button
                  onClick={onReviewPreviousIssue}
                  variant="subtle"
                  tone="warning"
                  size="sm"
                  title="Previous issue (Option + Up)"
                  aria-label="Previous issue"
                >
                  ↑
                </Button>
                <Button onClick={onReviewIssues} variant="subtle" tone="warning" size="sm">
                  Review {issueCount}
                </Button>
                <Button
                  onClick={onReviewNextIssue}
                  variant="subtle"
                  tone="warning"
                  size="sm"
                  title="Next issue (Option + Down)"
                  aria-label="Next issue"
                >
                  ↓
                </Button>
              </div>
            ) : null}
          </div>
          <div className={styles.panelActions}>
            {secondaryLabel && onSecondary ? (
              <Button onClick={onSecondary} variant="subtle" size="sm">
                {secondaryLabel}
              </Button>
            ) : null}
            <Button onClick={onAdd} tone="accent" size="sm">
              {addLabel}
            </Button>
          </div>
        </div>
      </div>
      <div className={styles.collectionWorkspace} data-editing={Boolean(activeId)}>
        <div className={styles.newsEntryList} {...dragProps}>{children}</div>
        <div ref={setHost} className={styles.collectionPanelHost} />
      </div>
      <details className={styles.editorDetails}>
        <summary>
          <span>Collection source</span>
          <small>Advanced · {source.fileName}</small>
        </summary>
        <div className={styles.editorDetailsBody}>
          <CollectionSourceEditor source={source} />
        </div>
      </details>
    </div>
    </CollectionPanelContext.Provider>
  );
}

const EDITABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"]';

/** Where the panel stops under the page header when the page is scrolled. */
function panelRestingPlace(drawer: HTMLElement) {
  return parseFloat(window.getComputedStyle(drawer.parentElement!).top) || 0;
}

/** Scrolls the panel to its resting place, where the form has the whole window, and keeps its entry in view. */
function bringPanelUp(drawer: HTMLElement, card: HTMLElement | null) {
  const edge = panelRestingPlace(drawer);
  let distance = Math.max(0, drawer.getBoundingClientRect().top - edge);
  if (card) {
    const { top, bottom } = card.getBoundingClientRect();
    if (top - distance < edge) distance = top - edge;
    else distance = Math.max(distance, bottom - window.innerHeight + 16);
  }
  if (!distance) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollBy({ top: distance, behavior: still ? "auto" : "smooth" });
}

/** A dragged entry goes above or below the one under the pointer, whichever edge is nearer. */
function placeByPointer(event: DragEvent<HTMLElement>, place: (placement: DropPlacement) => void) {
  // The editing panel is a child of its entry in React, but not on the screen.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const { top, height } = event.currentTarget.getBoundingClientRect();
  place(event.clientY < top + height / 2 ? "before" : "after");
}

export function StructuredCollectionGroup({
  label,
  previousLabel,
  grouping,
  dropTarget,
  onDragOver,
  onAdd,
  onEdit,
  count,
}: {
  label: string;
  previousLabel: string;
  grouping: ComponentGrouping;
  dropTarget?: DropPlacement;
  onDragOver?: (placement: DropPlacement) => void;
  onAdd?: () => void;
  onEdit?: () => void;
  count?: number;
}) {
  if (grouping === "none" || !label || label === previousLabel) return null;
  return (
    <div
      className={styles.collectionGroupHeading}
      data-drop-target={dropTarget}
      onDragOver={() => onDragOver?.("before")}
    >
      <span>{label}{count !== undefined ? <small className={styles.groupCount}>{count}</small> : null}</span>
      {onEdit ? <IconButton onClick={onEdit} variant="ghost" size="sm" label={`Manage ${label}`}>⋯</IconButton> : null}
      {onAdd ? <IconButton onClick={onAdd} variant="ghost" size="sm" label={`Add entry to ${label}`}>+</IconButton> : null}
    </div>
  );
}

export function StructuredCollectionEntry({
  id,
  groupLabel,
  previousGroupLabel,
  grouping,
  title,
  detail,
  description,
  onAddToGroup,
  onEditGroup,
  groupCount,
  state,
  issues,
  expanded,
  dragging,
  dropTarget,
  dragDisabled,
  index,
  count,
  onToggle,
  onMove,
  onDuplicate,
  onDelete,
  onDragStart,
  onDragEnd,
  onDragOver,
  children,
}: StructuredCollectionEntryProps) {
  const panel = useContext(CollectionPanelContext);
  expanded = expanded && panel?.activeId === id;
  const publication = expanded ? panel?.publicationActionForEntry(id) : null;
  const wasExpandedRef = useRef(false);
  const drawerId = `${componentEntryDomId(id)}-drawer`;

  useEffect(() => {
    if (!expanded || panel?.compact) return;
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const drawer = document.getElementById(drawerId);
        if (!drawer) return;
        const top = Math.max(drawer.getBoundingClientRect().top, panelRestingPlace(drawer));
        drawer.style.setProperty("--collection-panel-height", `${Math.max(200, window.innerHeight - top - 16)}px`);
      });
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [drawerId, expanded, panel?.compact]);

  useEffect(() => {
    const card = document.getElementById(componentEntryDomId(id));
    let frame = 0;
    if (expanded) {
      const giveUp = performance.now() + 1500;
      const waitForField = () => {
        const drawer = document.getElementById(drawerId);
        // Do not steal focus if the user has already chosen a field.
        if (!drawer || document.activeElement !== drawer) return;
        const field = drawer.querySelector("[data-start-here]")?.querySelector<HTMLElement>(EDITABLE);
        if (field) field.focus({ preventScroll: true });
        // The text editor arrives a moment after the rest of the form.
        else if (performance.now() < giveUp) frame = window.requestAnimationFrame(waitForField);
      };
      frame = window.requestAnimationFrame(() => {
        const drawer = document.getElementById(drawerId);
        if (!drawer) return;
        if (!panel?.compact) bringPanelUp(drawer, card);
        if (drawer.contains(document.activeElement)) return;
        drawer.focus({ preventScroll: true });
        waitForField();
      });
    } else if (wasExpandedRef.current) {
      frame = window.requestAnimationFrame(() => {
        if (!panel?.activeId) card?.querySelector<HTMLElement>("[data-entry-trigger]")?.focus({ preventScroll: true });
      });
    }
    wasExpandedRef.current = expanded;
    return () => window.cancelAnimationFrame(frame);
  }, [drawerId, expanded, id, panel?.activeId, panel?.compact]);

  const handleDrawerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // A window opened from a field handles its own keys.
    if ((event.target as HTMLElement).closest("dialog")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onToggle();
      return;
    }
    if (event.key !== "Tab" || !panel?.compact) return;
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      event.currentTarget.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <StructuredCollectionGroup
        label={groupLabel}
        previousLabel={previousGroupLabel}
        grouping={grouping}
        dropTarget={dropTarget}
        onDragOver={onDragOver}
        onAdd={onAddToGroup}
        onEdit={onEditGroup}
        count={groupCount}
      />
      <article
        id={componentEntryDomId(id)}
        className={styles.newsEntryCard}
        data-dragging={dragging}
        data-drop-target={dropTarget}
        data-invalid={issues.length > 0}
        data-selected={expanded}
        onDragOver={(event) => placeByPointer(event, onDragOver)}
      >
        <div className={styles.collectionEntrySummary}>
          <CollectionDragHandle
            disabled={dragDisabled}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          />
          <button
            type="button"
            className={styles.collectionEntryTrigger}
            data-entry-trigger
            aria-expanded={expanded}
            aria-controls={drawerId}
            onClick={onToggle}
          >
            <span className={styles.collectionEntryTitle}><strong>{title}</strong>{description ? <small>{description}</small> : null}</span>
            <CollectionEntryMeta detail={detail} state={state} issueCount={issues.length} />
          </button>
        </div>
        {expanded && panel?.host ? createPortal(
          <>
            {panel.compact ? <button
              type="button"
              className={styles.collectionEntryScrim}
              aria-hidden="true"
              tabIndex={-1}
              onClick={onToggle}
            /> : null}
            <section
              id={drawerId}
              className={styles.collectionEntryDrawer}
              role={panel.compact ? "dialog" : "region"}
              aria-modal={panel.compact ? true : undefined}
              aria-label={`Edit ${title}`}
              tabIndex={-1}
              onKeyDown={handleDrawerKeyDown}
            >
              <header className={styles.collectionEntryDrawerHeader}>
                <div>
                  <h3>{title}</h3>
                  <small>{detail}</small>
                </div>
                <div className={styles.collectionPanelNav}>
                  <Button onClick={() => { panel.onCheckpoint(); panel.onExpandedEntryIdsChange([panel.visibleEntryIds[panel.visibleEntryIds.indexOf(id) - 1]]); }} disabled={panel.visibleEntryIds.indexOf(id) <= 0} variant="ghost" size="sm" title="Previous entry" aria-label="Previous entry">↑</Button>
                  <Button onClick={() => { panel.onCheckpoint(); panel.onExpandedEntryIdsChange([panel.visibleEntryIds[panel.visibleEntryIds.indexOf(id) + 1]]); }} disabled={panel.visibleEntryIds.indexOf(id) >= panel.visibleEntryIds.length - 1} variant="ghost" size="sm" title="Next entry" aria-label="Next entry">↓</Button>
                  <Button onClick={onToggle} variant="ghost" size="sm" title="Close editor" aria-label="Close entry editor">×</Button>
                </div>
              </header>
              <div className={styles.collectionEntryDrawerBody}>
                {children}
                <details className={styles.collectionEntryActionsMenu}>
                  <summary>Entry actions</summary>
                  <CollectionEntryActions
                    index={index}
                    count={count}
                    reorderDisabled={dragDisabled}
                    onMove={onMove}
                    onDuplicate={onDuplicate}
                  />
                  <Button onClick={onDelete} className={styles.collectionDeleteEntry} variant="ghost" tone="danger" size="sm">Delete</Button>
                </details>
              </div>
              <footer className={styles.collectionEntryDrawerFooter}>
                {panel.draftStatus ? <small className={styles.collectionPanelStatus} role="status">Collection: {panel.draftStatus}</small> : null}
                {panel.showSave ? (
                  <SaveButton onClick={panel.onSave} pending disabled={panel.saveDisabled}>Save draft</SaveButton>
                ) : null}
                {publication?.kind === "live" && !panel.publishUnsaved
                  ? <Button href={publication.href} external variant="subtle" size="sm">View live</Button>
                  : <SiteAdminPublishButton waiting={publication?.kind === "review"} detail={publication?.kind === "review" ? publication.detail : undefined} unsaved={panel.publishUnsaved} disabled={panel.publishDisabled} onPublish={() => panel.onPublish(id)} />}
                {!panel.compact ? (
                  <Button onClick={onToggle} variant="subtle" size="sm">Back to list</Button>
                ) : null}
              </footer>
            </section>
          </>, panel.compact ? document.body : panel.host
        ) : null}
      </article>
    </>
  );
}

export function StructuredCollectionDivider({
  dragging,
  dropTarget,
  dragDisabled,
  index,
  count,
  onMove,
  onDelete,
  onDragStart,
  onDragEnd,
  onDragOver,
}: StructuredCollectionDividerProps) {
  return (
    <div
      className={styles.newsDividerRow}
      data-dragging={dragging}
      data-drop-target={dropTarget}
      onDragOver={(event) => placeByPointer(event, onDragOver)}
    >
      <span className={styles.newsDividerLabel}>
        <CollectionDragHandle
          disabled={dragDisabled}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        />
        Divider
      </span>
      <div className={styles.historyActions}>
        <Button
          onClick={() => onMove(-1)}
          variant="subtle"
          size="sm"
          disabled={dragDisabled || index === 0}
        >
          Up
        </Button>
        <Button
          onClick={() => onMove(1)}
          variant="subtle"
          size="sm"
          disabled={dragDisabled || index === count - 1}
        >
          Down
        </Button>
        <Button onClick={onDelete} variant="subtle" tone="danger" size="sm">
          Delete
        </Button>
      </div>
    </div>
  );
}

export function StructuredCollectionEmpty({
  noun,
  searching,
}: {
  noun: string;
  searching: boolean;
}) {
  return (
    <div className={styles.collectionEmpty}>
      <strong>{searching ? `No matching ${noun}` : `No ${noun} yet`}</strong>
      <span>
        {searching
          ? "Try a different title, date, or metadata value."
          : "Add the first entry to populate this collection."}
      </span>
    </div>
  );
}

export function StructuredCollectionFieldIssue({
  issue,
}: {
  issue: ComponentEntryIssue | undefined;
}) {
  return issue ? <small className={styles.fieldError}>{issue.message}</small> : null;
}

const FORM_SECTIONS = ["", "Course details", "Publication", "Authors", "Venue", "Links", "Abstract"];

export function StructuredCollectionEntryForm<T extends { id: string }>({
  item,
  fields,
  issues,
  disabled,
  onChange,
}: {
  item: T;
  fields: readonly StructuredCollectionFieldSchema<T>[];
  issues: ComponentEntryIssue[];
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  const panel = useContext(CollectionPanelContext);
  const [touched, setTouched] = useState(new Set<string>());
  const [choosing, setChoosing] = useState<StructuredCollectionFieldSchema<T> | null>(null);
  const issueFor = (field: string) => touched.has(field) ? issues.find((issue) => issue.field === field) : undefined;
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
    event.preventDefault();
    if (!panel?.saveDisabled) panel?.onSave();
  };

  return (
    <div
      className={styles.componentEntryGrid}
      data-structured-entry-form={item.id}
      onKeyDown={handleKeyDown}
      onFocusCapture={(event) => {
        const field = (event.target as HTMLElement).closest<HTMLElement>("[data-component-field]")?.dataset.componentField;
        if (field) setTouched((current) => current.has(field) ? current : new Set([...current, field]));
      }}
    >
      {Array.from(new Set(fields.map((field) => field.section || ""))).sort((a, b) =>
        FORM_SECTIONS.indexOf(a) - FORM_SECTIONS.indexOf(b)
      ).map((section) => <section key={section} className={styles.collectionFormSection} aria-label={section || "Entry fields"}>
        {section ? <h4>{section}</h4> : null}
        {fields.filter((field) => (field.section || "") === section).map((field) => {
        const issue = issueFor(field.key);
        const value = field.read(item);
        const fieldOptions =
          typeof field.options === "function" ? field.options(item) : field.options || [];
        const className = field.control === "textarea" ? styles.textArea : styles.textField;
        const layout = { "data-half": field.half || undefined, "data-start-here": field.startHere || undefined };
        const repeatsHeading = field.label === section;
        const common = {
          className,
          value,
          disabled,
          placeholder: field.placeholder,
          "data-component-field": field.key,
          "aria-invalid": Boolean(issue),
          onBlur: () => { setTouched((current) => new Set([...current, field.key])); panel?.onCheckpoint(); },
          onChange: (
            event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
          ) => onChange(field.write(item, event.target.value)),
        };

        if (field.control === "term") return <div key={field.key} {...layout} data-component-field={field.key} onBlur={common.onBlur}>
          <CollectionTermField value={value} onChange={(next) => onChange(field.write(item, next))} disabled={disabled} />
          <StructuredCollectionFieldIssue issue={issue} />
        </div>;
        if (field.control === "list" && field.readList && field.writeList) return <div key={field.key} {...layout} data-component-field={field.key} onBlur={common.onBlur}>
          <CollectionListField label={field.label} hideLabel={repeatsHeading} itemLabel={field.itemLabel} values={field.readList(item)} onChange={(values, from) => onChange(field.writeList!(item, values, from))} disabled={disabled} placeholder={field.placeholder} />
          <StructuredCollectionFieldIssue issue={issue} />
        </div>;
        if (field.control === "markdown") return <div key={field.key} {...layout} data-component-field={field.key} onBlur={common.onBlur}>
          <span className={styles.fieldLabel}>{field.label}</span>
          <SiteAdminMarkdownEditor
            label={field.label}
            persistenceKey={`entry:${item.id}:${field.key}`}
            value={value}
            onChange={(next) => onChange(field.write(item, next))}
            blocking={disabled}
            minHeight={108}
            size="compact"
            proseDensity={field.proseDensity}
            allowImageUpload={false}
          />
          <StructuredCollectionFieldIssue issue={issue} />
        </div>;

        if (field.control === "month-range") {
          const range = field.readRange?.(item) || parseMonthRangePeriod(value);
          const writeRange = (next: {
            start: string;
            end: string;
            ongoing: boolean;
          }) => onChange(field.writeRange
            ? field.writeRange(item, { ...next, valid: true })
            : field.write(item, formatMonthRangePeriod(next)));

          if (!range.valid && !field.readRange?.(item)?.start) return <label key={field.key} className={styles.fieldLabel}>
            {field.label}<input {...common} type="text" />
            <Button variant="ghost" size="sm" onClick={() => writeRange({ start: "", end: "", ongoing: false })}>Choose months</Button>
          </label>;

          return (
            <fieldset
              className={`${styles.fieldLabel} ${styles.monthRangeField}${
                field.wide ? ` ${styles.componentFieldWide}` : ""
              }`}
              key={field.key}
              onBlur={common.onBlur}
            >
              <legend>{field.label}</legend>
              <div className={styles.monthRangeControl}>
                <label className={styles.monthRangeSegment}>
                  <span>Start</span>
                  <input
                    className={styles.textField}
                    type="month"
                    value={range.start}
                    disabled={disabled}
                    data-component-field={field.key}
                    aria-invalid={Boolean(issue)}
                    aria-label={`${field.label} start month`}
                    onChange={(event) =>
                      writeRange({ ...range, start: event.target.value })
                    }
                  />
                </label>
                <span className={styles.monthRangeSeparator} aria-hidden="true">
                  to
                </span>
                <label className={styles.monthRangeSegment}>
                  <span>End</span>
                  <input
                    className={styles.textField}
                    type="month"
                    value={range.end}
                    disabled={disabled || range.ongoing}
                    aria-label={`${field.label} end month`}
                    onChange={(event) =>
                      writeRange({ ...range, end: event.target.value })
                    }
                  />
                </label>
                <label className={styles.monthRangeOngoing}>
                  <input
                    type="checkbox"
                    checked={range.ongoing}
                    disabled={disabled}
                    onChange={(event) =>
                      writeRange({ ...range, ongoing: event.target.checked })
                    }
                  />
                  <span>Ongoing</span>
                </label>
              </div>
              <StructuredCollectionFieldIssue issue={issue} />
            </fieldset>
          );
        }

        const control = (
          <label
            className={`${styles.fieldLabel}${field.wide ? ` ${styles.componentFieldWide}` : ""}`}
            key={field.key}
            {...(field.media ? {} : layout)}
          >
            {repeatsHeading ? <span className={styles.visuallyHidden}>{field.label}</span> : field.label}
            {field.control === "textarea" ? (
              <textarea rows={8} {...common} />
            ) : field.control === "select" ? (
              <select {...common}>
                {fieldOptions.map((option) => (
                  <option key={`${field.key}-${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input {...common} type={field.inputType || "text"} list={field.control === "combobox" ? `${item.id}-${field.key}-options` : undefined} />
                {field.control === "combobox" ? <datalist id={`${item.id}-${field.key}-options`}>
                  {fieldOptions.map((option) => <option key={option.value} value={option.value} />)}
                </datalist> : null}
              </>
            )}
            <StructuredCollectionFieldIssue issue={issue} />
          </label>
        );
        return field.media ? <div key={field.key} {...layout} className={styles.assetField}>
          {control}
          <Button onClick={() => setChoosing(field)} variant="subtle" size="sm" disabled={disabled} aria-label={`Choose a file for ${field.label}`}>Choose</Button>
        </div> : control;
      })}</section>)}
      {choosing ? <SiteAdminActionDialog title="Choose a PDF" onClose={() => setChoosing(null)} wide>
        <SiteAdminMediaLibrary mode="pick" kind={choosing.media} onSelect={(asset) => {
          onChange(choosing.write(item, asset.url));
          setChoosing(null);
        }} />
      </SiteAdminActionDialog> : null}
    </div>
  );
}

function CollectionSourceEditor({ source }: { source: StructuredCollectionEditorProps["source"] }) {
  const [pending, setPending] = useState({ base: source.value, value: source.value });
  const value = pending.value === pending.base ? source.value : pending.value;
  const dirty = value !== source.value;
  return <div>
    <div className={styles.collectionSourceActions}>
      <Button variant="subtle" size="sm" disabled={!dirty || source.disabled} onClick={() => setPending({ base: source.value, value: source.value })}>Discard source edits</Button>
      <SaveButton pending={dirty} disabled={source.disabled} onClick={() => {
        source.onChange(value);
        setPending({ base: value, value });
      }}>Apply source</SaveButton>
    </div>
    <SiteAdminMarkdownEditor label={source.label} value={value} onChange={(next) => setPending({ base: source.value, value: next })} minHeight={320} size="large" blocking={source.disabled} initialMode="source" visualEditing={false} allowImageUpload={false} />
  </div>;
}

function CollectionEntryActions({
  index,
  count,
  onMove,
  onDuplicate,
  reorderDisabled,
}: {
  index: number;
  count: number;
  onMove: (direction: MoveDirection) => void;
  onDuplicate: () => void;
  reorderDisabled: boolean;
}) {
  return (
    <div className={styles.historyActions}>
      <Button
        onClick={() => onMove(-1)}
        variant="subtle"
        size="sm"
        disabled={reorderDisabled || index === 0}
      >
        Up
      </Button>
      <Button
        onClick={() => onMove(1)}
        variant="subtle"
        size="sm"
        disabled={reorderDisabled || index === count - 1}
      >
        Down
      </Button>
      <Button onClick={onDuplicate} variant="subtle" size="sm">
        Duplicate
      </Button>
    </div>
  );
}

function CollectionEntryMeta({
  detail,
  state,
  issueCount,
}: {
  detail: string;
  state: string;
  issueCount: number;
}) {
  return (
    <span className={styles.collectionEntryMeta}>
      <small>{detail}</small>
      {state !== "Saved" || issueCount > 0 ? <span
        className={styles.entryReadiness}
        data-state={issueCount > 0 ? "invalid" : state.toLocaleLowerCase()}
      >
        {issueCount > 0 ? `Fix ${issueCount}` : state}
      </span> : null}
    </span>
  );
}

function CollectionDragHandle({
  disabled,
  onDragStart,
  onDragEnd,
}: {
  disabled: boolean;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  return (
    <span
      className={styles.componentDragHandle}
      title={disabled ? "Clear search to reorder" : "Drag to reorder"}
      aria-label={disabled ? "Clear search to reorder" : "Drag to reorder"}
      role="img"
      draggable={!disabled}
      onClick={(event) => event.stopPropagation()}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      ⣿
    </span>
  );
}
