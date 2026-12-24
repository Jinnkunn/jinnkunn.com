"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent, type FocusEvent, type KeyboardEvent } from "react";
import {
  COURSE_ROW_KINDS, COURSE_ROW_NAMES, COURSE_SEASONS, courseDateText, courseFactLine, courseProblems, isCourseDate,
  isCourseUrl, rowHasTime, sortCourseRows, type Course, type CourseDetail, type CourseLink, type CourseRow, type CourseRowKind,
} from "@jinnkunn/content-core/course";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { pdfLinkText } from "@/lib/shared/pdf-assets";
import { todayInHalifax } from "@/lib/shared/presentation-time";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import {
  addClasses, changeKind, classDates, classDays, COURSE_DAYS, courseDayName, courseList, courseTermParts, fillTopics,
  freeClassDates, newCourseRow, newDeadline, nextClassDate, pastedTopics, postponeTopic, rowKeys, usualLinkName,
  type CourseListWeek,
} from "./site-admin-course-model";
import { SiteAdminMediaLibrary } from "./site-admin-media-library";
import shared from "./site-admin-dashboard.module.css";
import styles from "./site-admin-course-editor.module.css";

const USUAL_DETAILS = ["Lectures", "Labs", "Tutorials", "Office hours", "Teaching assistants", "Email", "Textbook", "Grading"];
/** Without it a browser takes six digits for the year, and typing does not go on to the month. */
const LAST_DATE = "2099-12-31";
const TOPIC_HINTS: Record<CourseRowKind, string> = {
  class: "Topic", deadline: "What is due", exam: "Name of the exam", off: "Reason, for example a holiday",
};

type CourseNames = Pick<Course, "code" | "term" | "school">;

/** The code, term and school of a course. The dialog for a new course has them too. */
export function CourseNameFields({ course, onChange }: { course: CourseNames; onChange: (change: Partial<CourseNames>) => void }) {
  const { season, year } = courseTermParts(course.term);
  const thisYear = Number(todayInHalifax().slice(0, 4));
  const years = [...new Set([year, ...[-1, 0, 1, 2].map((step) => String(thisYear + step))])].filter(Boolean).sort();
  const setTerm = (...parts: string[]) => onChange({ term: parts.filter(Boolean).join(" ") });
  return (
    <div className={styles.names}>
      <label className={shared.fieldLabel}>Course code
        <input className={shared.textField} data-document-field="course.code" placeholder="ABCD 1234" value={course.code}
          onChange={(event) => onChange({ code: event.target.value })} />
      </label>
      <label className={shared.fieldLabel}>Term
        <select className={shared.textField} data-document-field="course.term" value={season} onChange={(event) => setTerm(event.target.value, year)}>
          <option value="">Choose</option>
          {COURSE_SEASONS.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label className={shared.fieldLabel}>Year
        <select className={shared.textField} value={year} onChange={(event) => setTerm(season, event.target.value)}>
          <option value="">Choose</option>
          {years.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label className={shared.fieldLabel}>School
        <input className={shared.textField} placeholder="Optional" value={course.school} onChange={(event) => onChange({ school: event.target.value })} />
      </label>
    </div>
  );
}

/** What a course page shows above and below its text. */
export function SiteAdminCourseEditor({ course, onChange, disabled }: {
  course: Course;
  onChange: (course: Course) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className={styles.editor} disabled={disabled}>
      <legend className={shared.visuallyHidden}>Course</legend>
      <CourseFacts course={course} onChange={onChange} />
      <CourseSchedule course={course} onChange={onChange} />
    </fieldset>
  );
}

function CourseFacts({ course, onChange }: { course: Course; onChange: (course: Course) => void }) {
  // Filled in once, at the start. After that the schedule is what changes.
  const [isNew] = useState(!course.schedule.length);
  return (
    <details className={`${shared.editorDetails} ${styles.about}`} open={isNew}>
      <summary><span>About the course</span><small>{courseFactLine(course)}</small></summary>
      <div className={shared.editorDetailsBody}>
        <CourseNameFields course={course} onChange={(names) => onChange({ ...course, ...names })} />
        <CourseDetails details={course.details} onChange={(details) => onChange({ ...course, details })} />
        <div className={shared.collectionFieldGroup} role="group" aria-label="Links at the top of every page">
          <span className={styles.groupName}>Links at the top of every page</span>
          <CourseLinks links={course.links} field="course.links" where="the course" usualName={course.links.length ? "" : "Syllabus"}
            onChange={(links) => onChange({ ...course, links })} />
          <p className={shared.editorHint}>Pages below this one in the page list are added here by themselves, unless they have a password of their own.</p>
        </div>
      </div>
    </details>
  );
}

function CourseDetails({ details, onChange }: { details: CourseDetail[]; onChange: (details: CourseDetail[]) => void }) {
  const names = useId();
  const list = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState(0);
  useEffect(() => {
    if (added) list.current?.querySelector<HTMLInputElement>(":scope > :last-child input")?.focus();
  }, [added]);
  const change = (index: number, patch: Partial<CourseDetail>) =>
    onChange(details.map((detail, place) => place === index ? { ...detail, ...patch } : detail));
  return (
    <div className={shared.collectionFieldGroup} role="group" aria-label="Details">
      <span className={styles.groupName}>Details</span>
      <div ref={list} className={styles.details}>
        {details.map((detail, index) => {
          const name = detail.label || `detail ${index + 1}`;
          return (
            <div key={index} className={styles.detail}>
              <input className={shared.textField} aria-label={`Name of detail ${index + 1}`} list={names} placeholder="Office hours"
                data-document-field={`course.details.${index}.label`} value={detail.label} onChange={(event) => change(index, { label: event.target.value })} />
              <textarea className={`${shared.textArea} ${styles.detailText}`} aria-label={`Text for ${name}`} rows={1}
                data-document-field={`course.details.${index}.text`} value={detail.text} onChange={(event) => change(index, { text: event.target.value })} />
              <IconButton variant="ghost" label={`Move ${name} up`} disabled={!index}
                onClick={() => onChange(details.with(index - 1, detail).with(index, details[index - 1]))}>↑</IconButton>
              <IconButton variant="ghost" label={`Remove ${name}`} onClick={() => onChange(details.toSpliced(index, 1))}>×</IconButton>
            </div>
          );
        })}
      </div>
      <datalist id={names}>{USUAL_DETAILS.map((name) => <option key={name} value={name} />)}</datalist>
      <div><Button variant="subtle" size="sm" onClick={() => { onChange([...details, { label: "", text: "" }]); setAdded(added + 1); }}>+ Detail</Button></div>
      <p className={shared.editorHint}>When and where the course meets, office hours, contacts. A text can hold links, such as [Book a time](https://example.com).</p>
    </div>
  );
}

function CourseLinks({ links, onChange, field, where, usualName }: {
  links: CourseLink[];
  onChange: (links: CourseLink[]) => void;
  field: string;
  where: string;
  usualName: string;
}) {
  const [place, setPlace] = useState<number | null>(null);
  const current = place === null ? undefined : links[place];
  function save(link: CourseLink) {
    onChange(current ? links.map((item) => item === current ? link : item) : [...links, link]);
    setPlace(null);
  }
  return (
    <span className={styles.links}>
      {links.map((link, index) => (
        <button key={index} type="button" className={styles.link} data-document-field={`${field}.${index}`} title={link.url}
          data-invalid={!link.label || !isCourseUrl(link.url)} aria-label={`Change the link ${link.label || link.url}`} onClick={() => setPlace(index)}>
          {link.label || "No name"}
        </button>
      ))}
      <Button variant="ghost" size="sm" className={styles.addLink} data-part="links" aria-label={`Add a link to ${where}`} onClick={() => setPlace(links.length)}>+ Link</Button>
      {place !== null ? <CourseLinkDialog link={current} where={where} usualName={usualName} onSave={save} onClose={() => setPlace(null)}
        onRemove={() => { onChange(links.toSpliced(place, 1)); setPlace(null); }} /> : null}
    </span>
  );
}

function CourseLinkDialog({ link, where, usualName, onSave, onRemove, onClose }: {
  link?: CourseLink;
  where: string;
  usualName: string;
  onSave: (link: CourseLink) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(link?.label || usualName);
  const [url, setUrl] = useState(link?.url || "");
  const [problem, setProblem] = useState("");
  function save() {
    if (!label.trim()) setProblem("Name the link.");
    else if (!isCourseUrl(url.trim())) setProblem("Enter an address that starts with https:// or /, or choose a PDF below.");
    else onSave({ label: label.trim(), url: url.trim() });
  }
  return (
    <SiteAdminActionDialog title={link ? "Change the link" : `Add a link to ${where}`} onClose={onClose} wide>
      <form onSubmit={(event) => { event.preventDefault(); save(); }}>
        <div className={styles.linkFields}>
          <label className={shared.fieldLabel}>Name
            <input className={shared.textField} placeholder="Slides" value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          <label className={shared.fieldLabel}>Address
            <input className={shared.textField} data-start-here placeholder="https://… or /teaching/…" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
        </div>
        {problem ? <p className={shared.fieldError} role="alert">{problem}</p> : null}
        <div className={shared.composerFooter}>
          <Button type="submit" tone="accent" size="sm">{link ? "Change the link" : "Add the link"}</Button>
          {link ? <Button variant="ghost" size="sm" tone="danger" onClick={onRemove}>Remove the link</Button> : null}
        </div>
      </form>
      <h3 className={shared.reviewHeading}>Or choose a PDF</h3>
      <p className={shared.editorHint}>An uploaded file is public, also when this page has a password. Keep solutions and marks out of here.</p>
      <SiteAdminMediaLibrary mode="pick" kind="pdf" onSelect={(asset) => onSave({ label: label.trim() || pdfLinkText(asset.filename), url: asset.url })} />
    </SiteAdminActionDialog>
  );
}

function CourseSchedule({ course, onChange }: { course: Course; onChange: (course: Course) => void }) {
  const { schedule } = course;
  const root = useRef<HTMLElement>(null);
  const focusNext = useRef<{ row?: CourseRow; part: string } | null>(null);
  const [known, setKnown] = useState(() => rowKeys(schedule));
  const latest = known.rows === schedule ? known : rowKeys(schedule, known);
  if (latest !== known) setKnown(latest);
  const { keys } = latest;
  /** A row with a new date stays where it was until the focus leaves it. */
  const [held, setHeld] = useState<{ key: string; date: string; order: string[] } | null>(null);
  const [adding, setAdding] = useState(!schedule.length);
  const [undo, setUndo] = useState<{ text: string; schedule: CourseRow[] } | null>(null);
  /** The row whose class was called off just now. Its topic may have to move on. */
  const [calledOff, setCalledOff] = useState("");

  const problems = new Map(courseProblems(course).map(({ field, message }) => [field, message]));
  const shown = schedule.map((row, index) => ({ index, key: keys[index], row: held && held.key === keys[index] ? { ...row, date: held.date } : row }));
  if (held) shown.sort((a, b) => held.order.indexOf(a.key) - held.order.indexOf(b.key));
  const { weeks, undated } = courseList({ weeks: course.weeks, schedule: shown.map(({ row }) => row) });
  const today = todayInHalifax();
  const past = weeks.filter(({ ends }) => ends < today).length;
  // After the last week there is nothing to make room for.
  const over = past < weeks.length ? past : 0;

  function focusPart(row: CourseRow | undefined, part: string) {
    const place = row ? `[data-row="${schedule.indexOf(row)}"] ` : "";
    const element = root.current?.querySelector<HTMLElement>(`${place}[data-part="${part}"]`);
    const closed = element?.closest<HTMLDetailsElement>("details:not([open])");
    if (closed) closed.open = true;
    element?.focus();
    if (element instanceof HTMLInputElement && element.type === "text") element.setSelectionRange(element.value.length, element.value.length);
  }
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target) focusPart(target.row, target.part);
  });

  function apply(next: CourseRow[], { focus, message = "" }: { focus?: { row?: CourseRow; part: string }; message?: string } = {}) {
    if (focus) {
      focusNext.current = focus;
      setHeld(null);
    }
    setUndo(message ? { text: message, schedule } : null);
    setCalledOff("");
    onChange({ ...course, schedule: next });
  }
  const change = (index: number, patch: Partial<CourseRow>) =>
    apply(schedule.map((row, place) => place === index ? { ...row, ...patch } : row));

  function add(row: CourseRow) {
    // A class comes before what is due that day.
    const next = sortCourseRows(row.kind === "class" ? [row, ...schedule] : [...schedule, row]);
    apply(next, { focus: { row, part: isCourseDate(row.date) ? "topic" : "date" } });
  }

  function nextTopic(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const kind = schedule[index].kind === "off" ? "class" : schedule[index].kind;
    const same = (row: CourseRow, place: number) => row.kind === kind && (event.shiftKey ? place < index : place > index);
    const row = event.shiftKey ? schedule.findLast(same) : schedule.find(same);
    if (row) focusPart(row, "topic");
    // Not a new class at once: most often this was the last topic of the term.
    else if (kind === "class" && !event.shiftKey) focusPart(undefined, "add");
  }

  function pasteTopics(event: ClipboardEvent<HTMLInputElement>, index: number) {
    const topics = pastedTopics(event.clipboardData.getData("text/plain"));
    if (!topics.length) return;
    event.preventDefault();
    const next = fillTopics(schedule, index, topics);
    const more = next.length - schedule.length;
    apply(next, { message: `Filled in ${topics.length} topics${more ? `, ${more} of them in new rows at the end` : ""}.` });
  }

  function leaveRow(event: FocusEvent<HTMLElement>) {
    const row = event.currentTarget;
    if (row.contains(event.relatedTarget as Node | null)) return;
    const letGo = () => setTimeout(() => { if (!row.contains(document.activeElement)) setHeld(null); });
    // What is being clicked must not move away under the pointer.
    if (document.querySelector(":active")) window.addEventListener("pointerup", letGo, { once: true });
    else letGo();
  }

  function chooseKind(index: number, kind: CourseRowKind) {
    const row = schedule[index];
    apply(changeKind(schedule, index, kind));
    if (kind === "off" && row.kind === "class" && (row.topic || row.links.length)) setCalledOff(keys[index]);
  }

  function moveOn(index: number) {
    const next = postponeTopic(schedule, index);
    apply(next, { focus: { row: next[index], part: "topic" }, message: "Moved the topics on by one class." });
  }

  function remove(index: number) {
    const row = schedule[index];
    const neighbor = schedule[index + 1] ?? schedule[index - 1];
    apply(schedule.toSpliced(index, 1), {
      focus: neighbor ? { row: neighbor, part: "topic" } : { part: "add" },
      message: `Removed ${row.topic ? `“${row.topic}”` : courseDateText(row.date) || "the row"}.`,
    });
  }

  function addTerm(dates: string[]) {
    const next = addClasses(schedule, dates);
    const count = next.length - schedule.length;
    apply(next, {
      focus: { row: next.find((row) => !schedule.includes(row)), part: "topic" },
      message: `Added ${count} ${count === 1 ? "class" : "classes"}.`,
    });
    setAdding(false);
  }

  function nameWeek(starts: string, name: string) {
    const others = course.weeks.filter((week) => week.starts !== starts);
    onChange({ ...course, weeks: name ? [...others, { starts, name }] : others });
  }

  const showRow = (index: number) => {
    const row = schedule[index];
    const key = keys[index];
    const field = `course.schedule.${index}`;
    const day = courseDateText(row.date) || "No date yet";
    const problem = ["date", "topic", "time"].map((part) => problems.get(`${field}.${part}`)).find(Boolean);
    const common = (part: "date" | "topic" | "time") => ({
      className: shared.textField, "data-part": part, "data-document-field": `${field}.${part}`,
      "aria-invalid": problems.has(`${field}.${part}`), "aria-describedby": problems.has(`${field}.${part}`) ? `${key}-problem` : undefined,
    });
    return (
      <div key={key} className={styles.row} role="group" aria-label={day} data-row={index} data-kind={row.kind}
        onBlur={held?.key === key ? leaveRow : undefined}>
        <span className={styles.day} aria-hidden="true">{courseDayName(row.date)}</span>
        <input type="date" {...common("date")} aria-label="Date" max={LAST_DATE} value={row.date}
          onFocus={() => { if (held?.key !== key) setHeld({ key, date: row.date, order: keys }); }}
          onChange={(event) => apply(sortCourseRows(schedule.with(index, { ...row, date: event.target.value })))} />
        <select className={shared.textField} data-part="kind" aria-label="Kind" value={row.kind}
          onChange={(event) => chooseKind(index, event.target.value as CourseRowKind)}>
          {COURSE_ROW_KINDS.map((kind) => <option key={kind} value={kind}>{COURSE_ROW_NAMES[kind]}</option>)}
        </select>
        <span className={styles.topic}>
          <input type="text" {...common("topic")} aria-label={TOPIC_HINTS[row.kind]} placeholder={TOPIC_HINTS[row.kind]} value={row.topic}
            onChange={(event) => change(index, { topic: event.target.value })}
            onKeyDown={(event) => nextTopic(event, index)} onPaste={(event) => pasteTopics(event, index)} />
          {rowHasTime(row.kind) ? <input type="time" {...common("time")} aria-label="Time" value={row.time}
            onChange={(event) => change(index, { time: event.target.value })} /> : null}
        </span>
        <CourseLinks links={row.links} field={`${field}.links`} where={day} usualName={usualLinkName(schedule, index)}
          onChange={(links) => change(index, { links })} />
        <IconButton variant="ghost" className={styles.remove} label={`Remove ${day}${row.topic ? `, ${row.topic}` : ""}`} onClick={() => remove(index)}>×</IconButton>
        {calledOff === key ? (
          <p className={styles.question} role="status">
            Move {row.topic ? `“${row.topic}”` : "the links"} to the next class, and the topics after it on by one?
            <Button variant="subtle" size="sm" onClick={() => moveOn(index)}>Move them on</Button>
            <Button variant="ghost" size="sm" onClick={() => setCalledOff("")}>Leave them</Button>
          </p>
        ) : null}
        {problem ? <small id={`${key}-problem`} className={shared.visuallyHidden}>{problem}</small> : null}
      </div>
    );
  };

  const showWeek = ({ starts, ends, number, name, rows }: CourseListWeek) => {
    const dates = `${courseDateText(starts).slice(5)} to ${courseDateText(ends).slice(5)}`;
    const title = number ? `Week ${number}` : "No classes";
    return (
      <section key={starts} className={styles.week} aria-label={`${title}, ${dates}`}>
        <div className={styles.weekHeading}>
          <h4>{title}</h4>
          <span className={styles.dates}>{dates}</span>
          {starts <= today && today <= ends ? <span className={shared.statusPill} data-state="noop">This week</span> : null}
          <input className={styles.weekName} aria-label={`Name of the week, ${dates}`} placeholder="Name of the week" value={name}
            onChange={(event) => nameWeek(starts, event.target.value)} />
          <Button variant="ghost" size="sm" aria-label={`Add a deadline, ${dates}`} onClick={() => add(newDeadline(schedule, starts))}>+ Deadline</Button>
        </div>
        {rows.map((place) => showRow(shown[place].index))}
      </section>
    );
  };

  return (
    <section ref={root} className={styles.schedule} aria-label="Schedule" data-document-field="course.schedule">
      <div className={styles.heading}>
        <h3>Schedule</h3>
        {schedule.length ? <Button variant="subtle" size="sm" aria-expanded={adding} onClick={() => setAdding(!adding)}>Add the classes of a term</Button> : null}
      </div>
      {adding ? <AddClasses schedule={schedule} onAdd={addTerm} onClose={schedule.length ? () => setAdding(false) : undefined} /> : null}
      {schedule.length ? <p className={shared.editorHint}>Press Enter to go to the next topic. A list of topics can be pasted into the first of them, one topic on each line.</p> : null}
      {over ? (
        <details className={styles.over}>
          <summary>{over === 1 ? "1 week is over" : `${over} weeks are over`}</summary>
          {weeks.slice(0, over).map(showWeek)}
        </details>
      ) : null}
      {weeks.slice(over).map(showWeek)}
      {undated.length ? <section className={styles.week} aria-label="No date yet">
        <div className={styles.weekHeading}><h4>No date yet</h4></div>
        {undated.map((place) => showRow(shown[place].index))}
      </section> : null}
      <div className={styles.addRow}>
        <Button variant="subtle" size="sm" data-part="add" onClick={() => add(newCourseRow("class", nextClassDate(schedule)))}>+ Class</Button>
        <Button variant="subtle" size="sm" onClick={() => add({ ...newDeadline(schedule, today), date: "" })}>+ Deadline</Button>
        <Button variant="subtle" size="sm" onClick={() => add(newCourseRow("exam"))}>+ Exam</Button>
      </div>
      <div className={styles.undo} role="status">
        {undo ? <p>{undo.text} <Button variant="subtle" size="sm" onClick={() => apply(undo.schedule)}>Undo</Button></p> : null}
      </div>
    </section>
  );
}

function AddClasses({ schedule, onAdd, onClose }: { schedule: CourseRow[]; onAdd: (dates: string[]) => void; onClose?: () => void }) {
  const [days, setDays] = useState(() => classDays(schedule));
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const { dates, problem } = classDates(first, last, days);
  const free = freeClassDates(schedule, dates);
  const kept = dates.length - free.length;
  const range = dates.length ? `From ${courseDateText(dates[0])} to ${courseDateText(dates[dates.length - 1])}.` : "";
  return (
    <fieldset className={styles.addClasses}>
      <legend>Add the classes of a term</legend>
      <div className={styles.days} role="group" aria-label="Days with a class">
        {COURSE_DAYS.map((name, index) => (
          <label key={name}>
            <input type="checkbox" checked={days.includes(index + 1)}
              onChange={(event) => setDays(event.target.checked ? [...days, index + 1] : days.filter((day) => day !== index + 1))} />
            {name}
          </label>
        ))}
      </div>
      <div className={styles.period}>
        <label className={shared.fieldLabel}>First class
          <input type="date" className={shared.textField} max={LAST_DATE} value={first} onChange={(event) => setFirst(event.target.value)} />
        </label>
        <label className={shared.fieldLabel}>Last class
          <input type="date" className={shared.textField} min={isCourseDate(first) ? first : undefined} max={LAST_DATE} value={last} onChange={(event) => setLast(event.target.value)} />
        </label>
      </div>
      <p className={shared.editorHint} role="status">
        {problem || [range || "Choose the days, then the first and the last class.", kept ? `${kept} ${kept === 1 ? "day has" : "days have"} an entry already and will stay as they are.` : ""].filter(Boolean).join(" ")}
      </p>
      <div className={styles.addRow}>
        <Button tone="accent" size="sm" disabled={!free.length} onClick={() => onAdd(dates)}>{free.length ? `Add ${free.length} ${free.length === 1 ? "class" : "classes"}` : "Add classes"}</Button>
        {onClose ? <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button> : null}
      </div>
    </fieldset>
  );
}
