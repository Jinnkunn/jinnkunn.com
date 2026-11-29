#!/usr/bin/env node

import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { chromium } from "playwright-core";

import { parseArgs } from "../_lib/cli.mjs";
import { loadProjectEnv } from "../_lib/load-project-env.mjs";
import { gotoWithFallback } from "../_lib/playwright.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";
import { chooseEditorMode, editorOptions } from "../_lib/site-admin-editor-options.mjs";

function log(message) {
  console.log(`[site-admin-editor-interaction] ${message}`);
}

function cookiePairs(cookieHeader) {
  return String(cookieHeader || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const separator = part.indexOf("=");
      return { name: part.slice(0, separator), value: part.slice(separator + 1) };
    })
    .filter((cookie) => cookie.name && cookie.value);
}

function normalizeEditorText(value) {
  return String(value || "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

async function codeMirrorText(page) {
  return page.locator(".cm-content").evaluate((element) =>
    Array.from(element.querySelectorAll(".cm-line"))
      .map((line) => line.textContent || "")
      .join("\n"),
  );
}

async function main() {
  loadProjectEnv({ override: false });
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = String(
    args.baseUrl || process.env.SITE_ADMIN_BASE_URL || "http://127.0.0.1:3000",
  ).replace(/\/+$/, "");
  const desktopScreenshot = String(
    args.desktopScreenshot || "/tmp/site-admin-editor-interaction.png",
  );
  const compactScreenshot = String(
    args.compactScreenshot || "/tmp/site-admin-editor-interaction-compact.png",
  );
  const auth = await createNextAuthSessionCookie({
    maxAge: 60 * 15,
    subjectPrefix: "editor-interaction",
  });
  assert.equal(auth.ok, true, auth.reason || "Unable to create Site Admin session");

  const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  log("launching browser");
  const browser = await chromium.launch({
    headless: true,
    ...(existsSync(systemChrome) ? { executablePath: systemChrome } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const localHttp = baseUrl.startsWith("http://");
  await context.addCookies(
    cookiePairs(auth.cookie)
      .filter((cookie) => !(localHttp && cookie.name.startsWith("__Secure-")))
      .map((cookie) => ({ ...cookie, url: baseUrl })),
  );
  log("browser session ready");
  const page = await context.newPage();
  let writeAttempts = 0;
  await page.route("**/api/site-admin/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const isContentMutation =
      request.method() !== "GET" &&
      /^\/api\/site-admin\/(components|pages|posts)\//.test(pathname) &&
      !pathname.endsWith("/preview");
    if (!isContentMutation) {
      await route.continue();
      return;
    }
    writeAttempts += 1;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "QA write intentionally blocked" }),
    });
  });

  try {
    log(`opening ${baseUrl}/site-admin`);
    await gotoWithFallback(page, `${baseUrl}/site-admin`);
    log(
      `site admin loaded; url=${page.url()}; text=${(await page.locator("body").innerText()).slice(0, 180).replace(/\s+/g, " ")}`,
    );
    await page
      .getByRole("heading", { name: "Content", exact: true })
      .first()
      .waitFor({ timeout: 20_000 });

    const bioResponse = await page.request.get(`${baseUrl}/api/site-admin/pages/bio`, {
      headers: { accept: "application/json" },
    });
    assert.equal(bioResponse.ok(), true, "BIO source should load for round-trip QA");
    const bioPayload = await bioResponse.json();
    const bioBody = String(bioPayload?.data?.body || bioPayload?.body || "");
    assert.ok(bioBody.trim(), "BIO source should include an editable body");

    await page.getByRole("button", { name: /^Pages\s+\d+ items?$/ }).click();
    await page.getByRole("button", { name: /^BIO\b/ }).last().click();
    const writer = page.locator('[contenteditable="true"][aria-label="BIO body"], [contenteditable="plaintext-only"][aria-label^="Bio "]').first();
    await writer.waitFor({ timeout: 20_000 });
    await chooseEditorMode(page, "Source");
    await page.locator(".cm-content").waitFor();
    assert.equal(
      normalizeEditorText(await codeMirrorText(page)),
      normalizeEditorText(bioBody),
      "opening Write mode must not change compatible MDX",
    );
    await chooseEditorMode(page, "Write");
    await writer.waitFor({ timeout: 20_000 });
    await chooseEditorMode(page, "Source");
    await page.locator(".cm-content").waitFor();
    assert.equal(
      normalizeEditorText(await codeMirrorText(page)),
      normalizeEditorText(bioBody),
      "Write → Source → Write → Source must preserve compatible MDX",
    );

    await page.getByRole("button", { name: /^Posts\s+\d+ items?$/ }).click();
    await page
      .getByRole("button", { name: /^Key Challenges in Current LLM Memory Systems\b/ })
      .last()
      .click();
    const options = await editorOptions(page);
    assert.equal(await options.getByRole("tab", { name: "Write" }).isDisabled(), true, "paired MDX should disable Write mode");
    await page.getByText(/This page uses advanced layout blocks/).waitFor();

    await page.getByRole("button", { name: /^News\b/ }).last().click();
    await page.getByRole("heading", { name: "News entries" }).waitFor();

    await page.getByRole("button", { name: "Add update" }).click();
    const form = page.locator("[data-structured-entry-form]").first();
    await form.waitFor();
    const body = form.locator('[contenteditable="true"][aria-label="Body"]');
    await body.fill("");
    await page.getByRole("button", { name: /Review 1/ }).click();
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest("[data-component-field]")?.getAttribute("data-component-field")),
      "body",
    );

    await body.fill("Interaction smoke update. This value is never saved.");
    await body.press("ControlOrMeta+Enter");
    await page.waitForTimeout(50);
    assert.equal(await form.isVisible(), true, "A failed save must leave the entry editor open");
    assert.equal(await page.getByRole("region", { name: /^Edit / }).count(), 1, "Only one side editor should be open");

    const editor = page.getByRole("region", { name: /^Edit / });
    await page.screenshot({ path: desktopScreenshot, fullPage: false });
    const beforeDuplicate = await page.locator("article[data-invalid]").count();
    await editor.getByText("Entry actions", { exact: true }).click();
    await editor.getByRole("button", { name: "Duplicate" }).click();
    assert.equal(
      await page.locator("article[data-invalid]").count(),
      beforeDuplicate + 1,
      "Duplicate should add one entry",
    );

    page.once("dialog", (dialog) => dialog.accept());
    if (!await editor.getByRole("button", { name: "Delete", exact: true }).isVisible()) await editor.getByText("Entry actions", { exact: true }).click();
    await editor.getByRole("button", { name: "Delete", exact: true }).click();
    assert.equal(
      await page.locator("article[data-invalid]").count(),
      beforeDuplicate,
      "Delete should remove the duplicate",
    );

    await page.setViewportSize({ width: 720, height: 900 });
    await page.waitForTimeout(100);
    const overflowsViewport = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    assert.equal(overflowsViewport, false, "Compact editor should not overflow horizontally");
    await page.screenshot({ path: compactScreenshot, fullPage: false });

    log(
      `passed against ${baseUrl}; blocked backend writes=${writeAttempts}; screenshots=${desktopScreenshot},${compactScreenshot}`,
    );
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(
    `[site-admin-editor-interaction] FAIL: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exitCode = 1;
});
