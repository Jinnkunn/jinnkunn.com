/**
 * Public pages are stored as finished HTML, so only the browser knows which week it is.
 * The page brings every week along, hidden, and this script shows the right one. It has to
 * stand directly after them to run before anything is painted, or the page would jump.
 *
 * It follows the same rule as `courseWeekAt`; tests/courses/week-script.test.mjs compares both.
 */
export const COURSE_WEEK_SCRIPT = `
(() => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Halifax", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const read = (type) => parts.find((part) => part.type === type).value;
  const today = [read("year"), read("month"), read("day")].join("-");
  const week = [...document.querySelectorAll("[data-week-ends]")].find((list) => list.dataset.weekEnds >= today);
  if (!week) return;
  const heading = document.getElementById("this-week");
  if (week.dataset.weekStarts > today) heading.textContent = "Coming up";
  heading.hidden = week.hidden = false;
})();
`.trim();
