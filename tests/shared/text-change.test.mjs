import test from "node:test";
import assert from "node:assert/strict";
import { markdownText } from "../../lib/shared/markdown-text.ts";
import { textChange } from "../../lib/shared/text-change.ts";

const pages = (...paragraphs) => paragraphs.join("\n\n");
const change = (before, after) => { const result = textChange(before, after); return result && [result.before, result.after, result.part ?? false]; };

test("only the paragraphs that changed are shown", () => {
  const before = pages("One.", "Two.", "Three.", "Four.");
  assert.deepEqual(change(before, pages("One.", "Two, changed.", "Three.", "Four.")), ["Two.", "Two, changed.", true]);
  assert.deepEqual(change(before, pages("One.", "Two, changed.", "Three.", "Four, too.")), ["Two.\n…\nFour.", "Two, changed.\n…\nFour, too.", true]);
  assert.deepEqual(change(before, pages("One.", "New two.", "New three.", "Four.")), ["Two.\nThree.", "New two.\nNew three.", true], "Neighbours stay together");
  assert.deepEqual(change(before, pages(before, "Five.")), ["", "Five.", true]);
  assert.deepEqual(change(before, pages("One.", "Three.", "Four.")), ["Two.", "", true]);
});

test("a whole new text, and one whose paragraphs only moved, are shown whole", () => {
  assert.deepEqual(change("Old text.", "New text."), ["Old text.", "New text.", false]);
  assert.deepEqual(change("", pages("One.", "Two.")), ["", "One.\n\nTwo.", false]);
  assert.deepEqual(change(pages("One.", "Two."), ""), ["One.\n\nTwo.", "", false]);
  assert.deepEqual(change(pages("One.", "Two.", "Three."), pages("Two.", "Three.", "One.")), ["One.\n\nTwo.\n\nThree.", "Two.\n\nThree.\n\nOne.", false]);
});

test("a new address of a link can be seen", () => {
  assert.deepEqual(change(pages("Top.", "See [the paper](/a)."), pages("Top.", "See [the paper](/b).")), ["See the paper (/a).", "See the paper (/b).", true]);
  const link = (url) => pages("<p>Top.</p>", `  <p>At <a className="x" href="${url}">Dal</a> now.</p>`);
  assert.deepEqual(change(link("https://a.example/"), link("https://b.example/")), ["At Dal (https://a.example/) now.", "At Dal (https://b.example/) now.", true]);
});

test("where only the marks changed, the marks are shown", () => {
  assert.deepEqual(change(pages("## Title", "Text."), pages("### Title", "Text.")), ["## Title", "### Title", true]);
  assert.deepEqual(change(pages("Text.", "<CalendarBlock />"), pages("Text.", "<NewsBlock />")), ["<CalendarBlock />", "<NewsBlock />", true]);
  assert.deepEqual(change("Text.", pages("Text.", "<NewsBlock />")), ["", "<NewsBlock />", true]);
  assert.deepEqual(change("<NewsBlock />", ""), ["<NewsBlock />", "", false]);
});

test("characters saved as codes are shown as they are read", () => {
  assert.deepEqual(change(pages("Top.", "A note"), pages("Top.", "A self&#45;made note &#40;new&#41;&#33;")), ["A note", "A self-made note (new)!", true]);
  assert.deepEqual(change("", "R&amp;D &lt;b&gt; &#x4e2d;&nbsp;&#9999999;"), ["", "R&D <b> 中 &#9999999;", false]);
  assert.equal(markdownText("**New** #1: [R&amp;D](/lab) &#40;beta&#41;"), "New 1: R&D (beta)");
  assert.equal(markdownText("5 &#42; 3 &#x20;"), "5 * 3");
});

test("other spacing is no change", () => {
  assert.equal(change("One.  \n\n\nTwo.", "One.\nTwo.\n"), null);
  assert.equal(change("", "\n"), null);
});

test("two very long texts are compared in no time", () => {
  const text = (word) => Array.from({ length: 4000 }, (_, index) => index % 5 ? `Line ${index}` : `${word} ${index}`).join("\n");
  const started = performance.now();
  const result = textChange(text("Old"), text("New"));
  assert.ok(result.part && result.before.startsWith("Old 0") && result.after.includes("New 3995"));
  assert.ok(performance.now() - started < 500);
});
