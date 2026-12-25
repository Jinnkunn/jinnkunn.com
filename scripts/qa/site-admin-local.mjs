// Checks the whole Site Admin on this computer: the main tasks from the first click
// to the publishing window, and every screen for words that are cut off.
//
//   npm run qa:site-admin:local                   1440 px wide
//   npm run qa:site-admin:local -- --width=390    the same on a phone
//   npm run qa:site-admin:local -- --dark         the same in dark mode
//
// More options: --skip-build uses the last build; --flows=post,course and
// --screens=settings,release choose what to check, and "none" leaves that half out.
// Screenshots go to output/site-admin-local/. See docs/runbooks/local-site-admin.md.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_ADMIN_ORIGIN, startLocalSiteAdmin } from "../_lib/local-site-admin.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const chosen = (name, all) => {
  const names = value(name)?.split(",") ?? all;
  for (const item of names) if (item !== "none" && !all.includes(item)) throw new Error(`--${name}: there is no "${item}". Choose from ${all.join(", ")}.`);
  return names.filter((item) => item !== "none");
};

const width = Number(value("width") ?? 1440);
const colorScheme = flag("dark") ? "dark" : "light";
const out = path.join("output/site-admin-local", `${width}${flag("dark") ? "-dark" : ""}`);
const area = "/site-admin?area=";
const COURSE = "teaching/demo1000/2027-winter";

const ready = async (page) => {
  await page.locator('main[data-workspace-ready="true"]').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
};
const button = (page, name) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const plain = (text) => text.replace(/\s+/g, " ").trim().slice(0, 400);
const focusName = (page) => page.evaluate(() => {
  const element = document.activeElement;
  return `${element.tagName.toLowerCase()} ${element.getAttribute("aria-label") ?? ""}`.trim();
});

/** Waits until the editor says that the change is saved. */
const saved = (page) => page.locator("main").getByRole("status").filter({ hasText: "not yet published" }).first().waitFor({ timeout: 15_000 });

/** Presses "Publish…" and waits until the window has compared the saved content with the site. */
async function publishWindow(page) {
  await button(page, "Publish…").last().click();
  const window = page.getByRole("dialog", { name: /^Publish/ });
  await window.waitFor({ timeout: 15_000 });
  await window.getByText("Comparing your saved content").waitFor({ state: "hidden", timeout: 15_000 });
  return window;
}

// The tasks done most, from the first click to the publishing window.
const flows = {
  /** A new post: its title, Enter, its first words, and after "Create" the writing goes on. */
  async post(page) {
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}content&view=posts`, { waitUntil: "commit" });
    await ready(page);
    await button(page, "New post").click();
    await page.waitForTimeout(400);
    await page.keyboard.type("A post from the local check");
    await page.keyboard.press("Enter");
    // The focus moves to the text with the next frame.
    await page.waitForTimeout(300);
    await page.keyboard.type("First line. ");
    await page.getByRole("dialog").getByRole("button", { name: /^Create/ }).last().click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.waitForTimeout(1200);
    await page.keyboard.type("Typed right after.");
    const text = plain(await page.locator(".ProseMirror").first().innerText());
    assert.match(text, /First line\.\s*Typed right after\./, `What is typed after "Create" should go on in the text. It holds: ${text}`);
    const window = await publishWindow(page);
    assert.match(await window.innerText(), /A post from the local check/, `The publishing window should name the new post. It says: ${plain(await window.innerText())}`);
    await window.getByRole("button", { name: "Make it visible" }).click();
    await window.getByText("Visible", { exact: true }).waitFor();
    assert.ok(await window.getByRole("button", { name: /^Publish( all changes)?$/ }).isEnabled(), "A visible post can be published.");
  },

  /** A line of news: one button, typing, and the publishing window names News. */
  async news(page) {
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}content&kind=components&id=news`, { waitUntil: "commit" });
    await ready(page);
    await button(page, "Add update").click();
    await page.waitForTimeout(700);
    await page.keyboard.type("A line of news from the local check.");
    await saved(page);
    const window = await publishWindow(page);
    assert.match(await window.innerText(), /News/, `The publishing window should name News. It says: ${plain(await window.innerText())}`);
  },

  /** A new course: after "Create" the next thing to fill in is its schedule, so it is shown and has the focus. */
  async course(page) {
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}content&view=pages`, { waitUntil: "commit" });
    await ready(page);
    await button(page, "New page").click();
    const window = page.getByRole("dialog");
    await window.getByRole("button", { name: /^Courses?/ }).first().click();
    await window.getByRole("textbox", { name: "Title", exact: true }).fill("A course from the local check");
    await window.getByLabel("Course code", { exact: true }).fill("DEMO 2000");
    await window.getByRole("combobox", { name: "Term" }).selectOption({ label: "Winter" });
    const years = await window.getByRole("combobox", { name: "Year" }).locator("option").evaluateAll((options) => options.map((option) => option.value).filter(Boolean));
    await window.getByRole("combobox", { name: "Year" }).selectOption(years.at(-1));
    await window.getByRole("button", { name: /^Create/ }).last().click();
    await window.waitFor({ state: "hidden" });
    await page.waitForTimeout(1500);
    const focus = await page.evaluate(() => {
      const box = document.activeElement.getBoundingClientRect();
      return { inSchedule: Boolean(document.activeElement.closest('[data-document-field="course.schedule"]')), top: Math.round(box.top), bottom: Math.round(box.bottom), height: innerHeight };
    });
    assert.ok(focus.inSchedule, `After "Create" the focus should be in the schedule. It was on: ${await focusName(page)}`);
    assert.ok(focus.top >= 0 && focus.bottom <= focus.height, `After "Create" the schedule should be in view. Its first control is at ${focus.top} px, and the window is ${focus.height} px high.`);
  },

  /** Settings are saved by hand, and the publishing window names them. */
  async settings(page) {
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}settings`, { waitUntil: "commit" });
    await ready(page);
    await page.getByRole("textbox", { name: "Site name", exact: true }).fill("A name from the local check");
    await button(page, "Save draft").click();
    await saved(page);
    const window = await publishWindow(page);
    assert.match(await window.innerText(), /Site settings/, `The publishing window should name the settings. It says: ${plain(await window.innerText())}`);
  },

  /** The Publish view says what is waiting and which code is running. */
  async release(page) {
    // Something has to be waiting, whatever ran before this.
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}content&view=pages&kind=pages&id=bio`, { waitUntil: "commit" });
    await ready(page);
    await typeInto((page) => page.getByRole("textbox", { name: "Title", exact: true }))(page);
    await saved(page);
    await page.goto(`${LOCAL_ADMIN_ORIGIN}${area}release`, { waitUntil: "commit" });
    await ready(page);
    assert.ok(await page.getByRole("list", { name: "Not yet published" }).getByRole("button").count(), "The Publish view should list what is waiting.");
    await page.getByText("Diagnostics and recovery").click();
    const facts = await page.locator("details", { hasText: "Diagnostics and recovery" }).locator("dl").first().innerText();
    assert.match(facts, /Code\s+[a-f0-9]{7,}/, `Diagnostics should name the running code. It says: ${plain(facts)}`);
    assert.match(facts, /Branch\s+main/, `Diagnostics should name the branch. It says: ${plain(facts)}`);
  },
};

/** Opens Navigation. A link's name and its address share a line, on the phone too. */
async function openNavigation(page) {
  await page.getByRole("button", { name: /^Navigation/ }).first().click();
  const name = await page.getByRole("textbox", { name: "Navigation label" }).first().boundingBox();
  const address = await page.getByRole("textbox", { name: "Navigation route" }).first().boundingBox();
  assert.ok(Math.abs(address.y - name.y) < 2, `a link's name and its address should share a line. The address starts ${Math.round(address.y - name.y)} px lower`);
}

const typeInto = (field) => async (page) => {
  await field(page).click();
  await field(page).press("End");
  await page.keyboard.type(" x");
};
const titled = (label) => (page) => page.getByLabel(label, { exact: true }).first();
// [name, address, a change that brings up what is shown while writing, how it is saved]
// Most editors save by themselves. Settings are saved by hand, and opening a section saves nothing.
const screens = [
  ["posts", `${area}content&view=posts`],
  ["pages", `${area}content&view=pages`],
  ["news", `${area}content&kind=components&id=news`],
  ["teaching", `${area}content&kind=components&id=teaching`],
  ["publications", `${area}content&kind=components&id=publications`],
  ["works", `${area}content&kind=components&id=works`],
  ["bio", `${area}content&view=pages&kind=pages&id=bio`, typeInto((page) => page.getByRole("textbox", { name: "Title", exact: true }))],
  ["course", `${area}content&view=pages&kind=pages&id=${COURSE}`, typeInto((page) => page.getByRole("textbox", { name: "Title", exact: true }))],
  ["home", `${area}home`, typeInto(titled("Title"))],
  ["now", `${area}now`, typeInto((page) => page.locator("main textarea").first())],
  ["announcements", `${area}announcements`, typeInto(titled("Title"))],
  ["settings", `${area}settings`, typeInto(titled("Site name")), "by hand"],
  ["navigation", `${area}settings`, openNavigation, "nothing"],
  ["media", `${area}media`],
  ["release", `${area}release`],
];

/** Words and controls that are cut off, or that stick out of the window. */
const cutOff = (page) => page.evaluate(() => {
  const found = [];
  const nameOf = (node) => `${node.tagName.toLowerCase()}.${String(node.className?.baseVal ?? node.className ?? "").split(" ")[0].replace(/^site-admin-|__\w+$/g, "").slice(0, 44)}`;
  const main = document.querySelector("main");
  for (const node of main.querySelectorAll("button, a, input, select, textarea, h1, h2, h3, strong, small, p, span, em, summary, label")) {
    const words = node.matches("input, select, textarea")
      ? node.value
      : [...node.childNodes].filter((child) => child.nodeType === 3).map((child) => child.textContent).join("").trim();
    if (!words && !node.matches("button, input, select, textarea")) continue;
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    if (box.width < 3 || box.height < 3 || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    if (box.right > innerWidth + 1 || box.left < -1) {
      let scrolls = false;
      for (let up = node.parentElement; up; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowX)) scrolls = true;
      if (!scrolls) found.push(`outside the window by ${Math.round(Math.max(box.right - innerWidth, -box.left))} px: ${nameOf(node)} "${words.slice(0, 40)}"`);
    }
    if (/hidden|clip/.test(style.overflowX) && style.textOverflow !== "ellipsis" && node.scrollWidth > node.clientWidth + 1 && !node.matches("input, textarea")) {
      found.push(`cuts its own words by ${node.scrollWidth - node.clientWidth} px: ${nameOf(node)} "${words.slice(0, 40)}"`);
    }
    for (let up = node.parentElement; up && up !== main; up = up.parentElement) {
      const rule = getComputedStyle(up);
      if (/auto|scroll/.test(rule.overflowX)) break;
      if (!/hidden|clip/.test(rule.overflowX)) continue;
      const frame = up.getBoundingClientRect();
      if (frame.width < 3 || (rule.textOverflow === "ellipsis" && style.display === "inline")) break;
      if (box.right > frame.right + 1 || box.left < frame.left - 1) {
        found.push(`cut by ${nameOf(up)}: ${nameOf(node)} "${words.slice(0, 40)}"`);
        break;
      }
    }
  }
  // The four tabs and the two buttons beside them are meant to fit without scrolling.
  const tabs = document.querySelector('nav[aria-label="Site Admin sections"]');
  if (tabs && tabs.scrollWidth > tabs.clientWidth + 1) found.push(`the tabs scroll: ${tabs.scrollWidth} px in ${tabs.clientWidth} px`);
  const wide = document.documentElement.scrollWidth - innerWidth;
  if (wide > 0) found.push(`the page is ${wide} px wider than the window`);
  return found;
});

async function main() {
  const flowNames = chosen("flows", Object.keys(flows));
  const screenNames = chosen("screens", screens.map(([name]) => name));
  fs.mkdirSync(out, { recursive: true });
  const admin = await startLocalSiteAdmin({ build: !flag("skip-build") });
  const size = { width, height: width < 700 ? 844 : 900, colorScheme };
  // What was found, and where. One fault of the header shows on every screen, so it is told once.
  const problems = new Map();
  const report = (where, found) => {
    for (const problem of found) problems.set(problem, [...(problems.get(problem) ?? []), where]);
    console.log(`  ${found.length ? "✖" : "✔"} ${where}`);
  };
  try {
    for (const name of flowNames) {
      const { page, context, errors } = await admin.open({ ...size, address: "" });
      const found = [];
      try {
        await flows[name](page);
      } catch (error) {
        found.push(String(error.message).split("\n")[0]);
      }
      await page.screenshot({ path: path.join(out, `flow-${name}.png`) }).catch(() => {});
      report(`task ${name}`, [...found, ...errors]);
      await context.close();
    }
    if (flowNames.includes("post")) {
      // The Worker keeps a record of who changed what, and a post was created just now.
      const stored = await admin.db.prepare("SELECT action FROM site_admin_audit_logs WHERE result = 'success'").all()
        .then((result) => result.results.map((row) => row.action), (error) => `it cannot be read: ${error.message}`);
      const missing = typeof stored === "string" ? stored
        : stored.some((action) => action.startsWith("posts.")) ? "" : `creating a post left no event. It holds: ${stored.join(", ") || "nothing"}`;
      report("audit log", missing ? [missing] : []);
    }

    const queue = screens.filter(([name]) => screenNames.includes(name));
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const [name, address, change, saving] = queue.shift();
        const { page, context, errors } = await admin.open({ ...size, address });
        const found = new Set();
        const look = async (when) => {
          for (const problem of await cutOff(page)) found.add(problem);
          await page.screenshot({ path: path.join(out, `${name}-${when}.png`) });
        };
        try {
          await ready(page);
          await look("open");
          if (change) {
            await change(page);
            await page.waitForTimeout(300);
            await look("changed");
          }
          if (change && saving !== "nothing") {
            if (saving === "by hand") await button(page, "Save draft").click();
            await saved(page);
            await page.waitForTimeout(400);
            await look("saved");
          }
        } catch (error) {
          found.add(String(error.message).split("\n")[0]);
          await page.screenshot({ path: path.join(out, `${name}-failed.png`) }).catch(() => {});
        }
        report(`screen ${name}`, [...found, ...errors]);
        await context.close();
      }
    }));
  } finally {
    await admin.stop();
  }
  const what = `Local Site Admin, ${width} px${flag("dark") ? ", dark" : ""}`;
  for (const [problem, places] of problems) console.log(`${problem}\n    on: ${places.join(", ")}`);
  console.log(`${what}: ${problems.size ? `${problems.size} to look at` : "passed"}. Screenshots are in ${out}.`);
  if (problems.size) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
