import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import matter from "gray-matter";
import { chooseEditorMode } from "./site-admin-editor-options.mjs";

const lineEnd = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

async function checkDarkSourceContrast(page) {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator('html[data-theme="dark"]').waitFor();
  await page.evaluate(axeSource);
  const { passes, violations } = await page.evaluate(() => globalThis.axe.run(".cm-content", { runOnly: ["color-contrast"] }));
  const messages = results => results.flatMap(({ nodes }) => nodes.map(({ any: [check] }) => check.message));
  assert.deepEqual(messages(violations), [], "Source code stays readable on the dark theme");
  assert.ok(messages(passes).length, "The contrast check should measure the source code");
  await page.emulateMedia({ colorScheme: null });
}

export async function checkParagraphSpacing(root) {
  const gap = await root.evaluate(container => {
    const [first, second] = container.querySelectorAll(":scope > p");
    return second.getBoundingClientRect().top - first.getBoundingClientRect().bottom
      + parseFloat(getComputedStyle(first).paddingBottom) + parseFloat(getComputedStyle(second).paddingTop);
  });
  assert.equal(gap, 12, "Document paragraphs should have one 12px gap including editor padding");
}

/** How the draft stands, and the way to publish it, can be seen from the end of a long text too. */
export async function checkPublishStaysInView(page) {
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width, height: 420 });
  const atTheEnd = await page.getByRole("button", { name: "Publish…", exact: true }).evaluate(async (button) => {
    scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { x, y, width: w, height: h } = button.getBoundingClientRect();
    return { scrolled: scrollY > 200, onTop: button.contains(document.elementFromPoint(x + w / 2, y + h / 2)) };
  });
  assert.deepEqual(atTheEnd, { scrolled: true, onTop: true });
  await page.setViewportSize({ width, height });
}

/** On a phone, the words that tell how the draft stands are not cut off at the side. */
export async function checkDraftStateFits(page, line) {
  const { width, height } = page.viewportSize(), state = line.getByRole("status");
  // The words move to a line of their own on the narrowest one, so each width can go wrong alone.
  for (const phone of [360, 390, 430]) {
    await page.setViewportSize({ width: phone, height });
    const hidden = await state.evaluate(pill => {
      const words = pill.getBoundingClientRect(), room = pill.parentElement.getBoundingClientRect();
      return Math.max(0, Math.ceil(words.right - room.right), Math.ceil(room.left - words.left));
    });
    assert.equal(hidden, 0, `"${await state.innerText()}" is cut off by ${hidden}px in a window ${phone}px wide`);
  }
  await page.setViewportSize({ width, height });
}

export async function checkWriteBlockStability(page, { holdLiveReview } = {}) {
  const editor = page.locator('[data-document-field="body"] .ProseMirror[contenteditable="true"]');
  const status = page.locator('#site-admin-editor-panel [role="status"]').filter({ hasText: /matches the published site/ });
  await status.first().waitFor();
  await editor.locator(":scope > p").nth(1).waitFor();
  await checkParagraphSpacing(editor);
  const original = await editor.evaluate(async root => {
    await document.fonts.ready;
    const p = root.querySelectorAll(":scope > p")[1];
    p.scrollIntoView({ block: "center", behavior: "instant" });
    root.focus({ preventScroll: true });
    getSelection().collapse(p.firstChild, 2);
    return p.textContent;
  });
  const points = () => editor.evaluate(async root => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return [...root.querySelectorAll(":scope > p")].slice(0, 2).map(p => {
      const { x, y } = p.getBoundingClientRect();
      return [x + scrollX, y + scrollY];
    });
  });
  const before = await points();
  const assertStable = async step => {
    const after = await points();
    assert.equal(after.length, before.length);
    after.forEach((point, i) => point.forEach((value, axis) => {
      assert.ok(Math.abs(value - before[i][axis]) <= 1, `${step}: block ${i} ${axis ? "y" : "x"} moved from ${before[i][axis]} to ${value}`);
    }));
  };
  const resumeLiveReview = holdLiveReview?.();
  try {
    await page.keyboard.press("Shift+ArrowRight");
    assert.equal(await editor.evaluate(() => getSelection().toString()), original[2]);
    await assertStable("Selecting a character");
    await page.keyboard.insertText("\u5b57");
    await assertStable("Replacing the selection");
    await page.keyboard.press("Enter");
    await editor.locator(":scope > p").nth(2).waitFor();
    await assertStable("Splitting a paragraph");
    await page.keyboard.press("Backspace");
    if (resumeLiveReview) {
      await page.getByRole("status").filter({ hasText: /^Checking live status$/ }).first().waitFor();
      assert.ok(await page.getByRole("button", { name: "View live", exact: true }).isDisabled());
      await assertStable("Refreshing the published version");
    }
  } finally {
    resumeLiveReview?.();
  }
  await page.locator('#site-admin-editor-panel [role="status"]').filter({ hasText: "Draft saved · not yet published" }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Publish…", exact: true }).isEnabled(), true);
  await page.getByRole("link", { name: "View live", exact: true }).waitFor();
  await assertStable("Autosave with a publication action");
  const expected = original.slice(0, 2) + "\u5b57" + original.slice(3);
  assert.deepEqual(await editor.evaluate(root => {
    const p = root.querySelectorAll(":scope > p")[1], selection = getSelection();
    return [document.activeElement === root, selection.isCollapsed && p.contains(selection.anchorNode), selection.anchorOffset, p.textContent];
  }), [true, true, 3, expected], "Saving keeps the caret inside the edited paragraph");
  return expected;
}

export async function checkDocumentAuthoring({ page, writes, docs, eventually }) {
  const library = kind => page.getByRole("button", { name: new RegExp("^" + kind + "\\s+\\d+ items?$") }).click();
  await library("Pages");
  await page.getByRole("button", { name: "New page", exact: true }).click();
  const composer = page.getByRole("dialog", { name: /^New (page|post)$/ });
  const body = composer.locator(".ProseMirror");
  await composer.getByText("0 words", { exact: true }).waitFor();
  assert.ok(await composer.getByRole("button", { name: "Create page" }).isDisabled());
  assert.equal(await composer.getByRole("textbox", { name: "Title" }).evaluate(node => node === document.activeElement), true, "A new document starts with the cursor in its title");
  await composer.getByRole("textbox", { name: "Title" }).fill("编辑体验");
  await body.fill("第一段");
  await body.press("Enter");
  await page.keyboard.insertText("第二段");
  await composer.getByRole("button", { name: "Posts", exact: true }).click();
  assert.match(await body.innerText(), /第一段[\s\S]*第二段/);
  await page.mouse.click(2, 2);
  await composer.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Resume new draft" }).click();
  assert.equal(await composer.getByRole("textbox", { name: "Title" }).inputValue(), "编辑体验");
  await body.locator("p").last().click();
  await body.press(lineEnd);
  await page.keyboard.insertText("。");
  await composer.getByRole("button", { name: "Close dialog" }).click();
  await composer.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Resume new draft" }).click();
  await composer.getByRole("textbox", { name: "Title" }).press("Escape");
  await composer.waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("button", { name: "Resume new draft" }).click();
  await composer.getByText("第二段。", { exact: true }).waitFor();
  await composer.getByText("Publication settings", { exact: true }).click();
  const slug = await composer.getByLabel("Slug").getAttribute("placeholder");
  assert.match(slug, /^post-[a-z0-9]+$/);
  assert.equal(writes.length, 0, "Opening, editing, changing type, closing and reloading only write the local recovery copy");
  await composer.getByRole("button", { name: "Create post" }).click();
  await eventually(() => assert.match(docs.get("posts/" + slug + ".mdx") || "", /第一段[\s\S]*第二段。/), "Create persists exactly the recovered text");
  assert.equal(writes.length, 1);
  assert.equal(await page.getByRole("link", { name: "View live", exact: true }).count(), 0, "A new, unpublished document has no live URL");
  await page.getByText("编辑体验 created as a draft. Make it visible and publish to show it on the site.", { exact: true }).waitFor();
  const editor = page.locator('#site-admin-editor-panel .ProseMirror');
  await eventually(async () => assert.ok(await editor.evaluate(node => node.contains(document.activeElement))), "Writing goes on in the editor");
  await page.keyboard.insertText("继续");
  await page.getByRole("button", { name: "Publish…", exact: true }).click();
  const publishing = page.getByRole("dialog", { name: "Publish to the test site", exact: true });
  await publishing.getByRole("definition").filter({ hasText: "第二段。继续" }).waitFor();
  assert.match(docs.get("posts/" + slug + ".mdx"), /第二段。继续/, "The caret was behind the last word, and publishing saves it first");
  assert.equal(await publishing.getByText("Not set", { exact: true }).count(), 0, "A new document has nothing to be compared with");
  await publishing.getByRole("button", { name: "Make it visible", exact: true }).click();
  await publishing.getByRole("definition").filter({ hasText: /^Visible$/ }).waitFor();
  assert.equal(matter(docs.get("posts/" + slug + ".mdx"), {}).data.draft, false);
  assert.equal(await publishing.getByRole("button", { name: "Make it visible", exact: true }).count(), 0);
  await publishing.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.match(await editor.innerText(), /第二段。继续/);
  await page.getByRole("button", { name: "Back to posts", exact: true }).click();
  await page.getByRole("button", { name: "New post", exact: true }).waitFor();
  await library("Pages");

  await page.getByRole("button", { name: "BIO", exact: true }).click();
  const original = docs.get("pages/bio.mdx");
  const bio = page.getByRole("textbox", { name: /^Bio paragraph / }).filter({ hasText: "Original introduction" });
  await bio.fill("Revised biography");
  const editable = page.getByRole("textbox", { name: /^Bio paragraph / }).filter({ hasText: "Revised biography" });
  await editable.press(lineEnd);
  await page.keyboard.insertText("!");
  await page.getByRole("button", { name: "Preview draft", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Page preview" });
  await preview.frameLocator("iframe").getByText("Revised biography!", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await eventually(async () => assert.ok(await editable.evaluate(el => document.activeElement === el && getSelection().isCollapsed && getSelection().anchorOffset === el.textContent.length)), "Preview returns to the original Bio caret");
  const editLink = page.getByRole("button", { name: "Edit link", exact: true });
  await editLink.click();
  const address = page.getByRole("textbox", { name: "URL: Paper" });
  assert.equal(await address.evaluate(node => node === document.activeElement), true, "The address can be typed at once");
  await address.fill("/papers");
  await address.press("Enter");
  await address.waitFor({ state: "detached" });
  assert.equal(await editLink.evaluate(node => node === document.activeElement), true);
  await eventually(() => assert.equal(docs.get("pages/bio.mdx"), original.replace("Original introduction", "Revised biography&#33;").replace('href="/paper"', 'href="/papers"')), "Bio saves only the text and link ranges, preserving unknown JSX");
  await checkPublishStaysInView(page);
  await page.getByRole("button", { name: "Publish…", exact: true }).click();
  // A long page shows only what changed, and a link shows where it leads.
  await publishing.getByText("only what changed").waitFor();
  assert.deepEqual(await publishing.getByRole("definition").first().locator("p").allInnerTexts(),
    ["Original introduction\nPaper (/paper)", "Revised biography!\nPaper (/papers)"]);
  await publishing.getByRole("button", { name: "Cancel", exact: true }).click();
  await chooseEditorMode(page, "Source");
  assert.match(await page.locator(".cm-content").innerText(), /<BioExperienceBlock/);
  await checkDarkSourceContrast(page);
  await page.getByRole("button", { name: "Back to pages", exact: true }).click();
  await page.getByRole("button", { name: "News", exact: true }).click();
  await page.getByRole("button", { name: "Add update", exact: true }).waitFor();
  await page.getByRole("button", { name: "Page settings", exact: true }).click();
  await page.getByLabel("Slug", { exact: true }).waitFor();
  await page.locator("[data-inspector-close]").click();
  await page.getByRole("button", { name: /^Entries ·/ }).click();
  await page.getByRole("button", { name: "Add update", exact: true }).waitFor();
  await library("Posts");
}

/** A teacher makes a course, types its schedule, looks at the draft and finds the course again in Teaching. */
export async function checkCourseAuthoring({ page, docs, eventually }) {
  const year = String(new Date().getFullYear());
  const path = `pages/teaching/demo1234/${year}-winter.mdx`;
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Courses", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "New course", exact: true });
  await composer.getByLabel("Title", { exact: true }).fill("Sample course");
  await composer.getByLabel("Course code", { exact: true }).fill("DEMO 1234");
  await composer.getByRole("combobox", { name: "Term" }).selectOption("Winter");
  await composer.getByRole("combobox", { name: "Year" }).selectOption(year);
  await composer.getByRole("button", { name: "Create course", exact: true }).click();
  const schedule = page.getByRole("region", { name: "Schedule", exact: true });
  await schedule.getByLabel("Tue", { exact: true }).check();
  await schedule.getByLabel("First class", { exact: true }).fill(`${year}-01-04`);
  await schedule.getByLabel("Last class", { exact: true }).fill(`${year}-01-17`);
  await schedule.getByRole("button", { name: "Add 2 classes", exact: true }).click();
  // The cursor is in the first topic now. Enter goes to the next one, and does not add a class after the last.
  for (const topic of ["First topic", "Second topic"]) {
    await page.keyboard.type(topic);
    await page.keyboard.press("Enter");
  }
  await schedule.getByRole("button", { name: /^Add a deadline/ }).last().click();
  await page.keyboard.type("Assignment 1");
  const rows = () => matter(docs.get(path), {}).data.course.schedule.map(({ kind = "class", topic }) => `${kind}: ${topic}`);
  await eventually(() => assert.deepEqual(rows(), ["class: First topic", "class: Second topic", "deadline: Assignment 1"]), "The schedule is saved while typing");
  await page.evaluate(axeSource);
  const { violations } = await page.evaluate(() => globalThis.axe.run('[aria-label="Schedule"]'));
  assert.deepEqual(violations.map(({ id, nodes }) => [id, nodes[0].html]), []);

  await page.getByRole("button", { name: "Preview draft", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Page preview", exact: true });
  await preview.getByRole("status").filter({ hasText: "Draft in the public page shell" }).waitFor();
  const shown = preview.frameLocator("iframe").locator("#schedule ~ .course-rows");
  for (const text of ["First topic", "Second topic", "Assignment 1"]) await shown.getByText(text).waitFor();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Show on the public site" }).click();
  await eventually(() => assert.equal(matter(docs.get(path), {}).data.draft, false), "The page is visible");
  await page.getByRole("button", { name: /^Teaching/ }).click();
  await page.getByText(`The page of DEMO 1234, Winter ${year} is not in this list.`).waitFor();
  docs.delete(path);
}
