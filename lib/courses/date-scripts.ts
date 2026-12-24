/**
 * Public pages are stored as finished HTML, so only the browser knows which day it is.
 * These scripts stand directly after what they change, to run before anything is painted,
 * or the page would jump.
 */

/** `today` as a date in Halifax, such as "2027-01-05". */
const TODAY = `
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Halifax", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const read = (type) => parts.find((part) => part.type === type).value;
  const today = [read("year"), read("month"), read("day")].join("-");
`.trimEnd();

/**
 * A course page brings every week along, hidden, and this shows the right one.
 * It follows the same rule as `courseWeekAt`; tests/courses/date-scripts.test.mjs compares both.
 */
export const COURSE_WEEK_SCRIPT = `
(() => {${TODAY}
  const week = [...document.querySelectorAll("[data-week-ends]")].find((list) => list.dataset.weekEnds >= today);
  if (!week) return;
  const heading = document.getElementById("this-week");
  if (week.dataset.weekStarts > today) heading.textContent = "Coming up";
  heading.hidden = week.hidden = false;
})();
`.trim();

/**
 * The Teaching page starts with the terms that were not over when it was published. This
 * says which of them is taught now. One that is over by now keeps its name and goes below
 * the others, the newest first.
 * It follows the same rule as `teachingHeading`; the same test compares both.
 */
export const TEACHING_NOW_SCRIPT = `
(() => {${TODAY}
  const month = today.slice(0, 7);
  let above, place = 99;
  for (const term of document.querySelectorAll("[data-teaching-ends]")) {
    const { teachingStarts, teachingEnds } = term.dataset;
    if (teachingEnds < month) { term.style.order = place--; continue; }
    const heading = term.querySelector("h2");
    heading.textContent = teachingStarts > month ? "Coming up" : "Teaching now";
    heading.hidden = heading.textContent === above;
    above = heading.textContent;
  }
})();
`.trim();
