import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

async function read(relativePath) {
  return readFile(path.join(root, relativePath), "utf8");
}

test("site-admin web UI keeps the visual editor and mobile content navigation complete", async () => {
  const [visualEditor, contentNav, consoleSource, styles] = await Promise.all([
    read("app/site-admin/site-admin-visual-editor.tsx"),
    read("app/site-admin/site-admin-content-nav.tsx"),
    read("app/site-admin/site-admin-web-console.tsx"),
    read("app/site-admin/site-admin-dashboard.module.css"),
  ]);

  assert.match(visualEditor, /@milkdown\/crepe\/theme\/common\/style\.css/);
  assert.match(contentNav, /className=\{styles\.mobileContentPicker\}/);
  assert.match(consoleSource, /id="site-admin-editor-panel"/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.sidePanel \{[\s\S]*?position: static/);
  assert.match(styles, /\.sidePanel \.contentNav \{\s*display: none/);
  const editorChromeRule = /\.editorChrome \{([^}]+)\}/.exec(styles)?.[1] || "";
  assert.match(editorChromeRule, /position: static;/);
  assert.match(editorChromeRule, /box-shadow: none;/);
  assert.doesNotMatch(editorChromeRule, /position: sticky;/);
});

test("site-admin web UI exposes explicit draft and navigation controls", async () => {
  const [draftLine, settingsPanel, settingsForm, collectionEditor, announcementsPanel, homeEditor, nowEditor] = await Promise.all([
    read("app/site-admin/site-admin-draft-status.tsx"),
    read("app/site-admin/site-admin-settings-panel.tsx"),
    read("components/site-admin/config/settings-form.tsx"),
    read("app/site-admin/site-admin-structured-collection-editor.tsx"),
    read("app/site-admin/site-admin-announcements-panel.tsx"),
    read("app/site-admin/site-admin-home-editor.tsx"),
    read("app/site-admin/site-admin-now-editor.tsx"),
  ]);

  assert.match(settingsPanel, /Move .* up/);
  assert.match(settingsPanel, /Move .* down/);
  assert.doesNotMatch(settingsPanel, />\s*Save row\s*</);
  // One line above each of these editors saves and publishes, so none of them has buttons of its own for that.
  assert.match(draftLine, /<SaveButton/);
  assert.match(draftLine, /<SiteAdminPublishButton/);
  for (const editor of [settingsPanel, announcementsPanel, homeEditor, nowEditor]) {
    assert.match(editor, /<SiteAdminDraftStatus/);
    assert.doesNotMatch(editor, />Save draft<|<SiteAdminPublishButton/);
  }
  assert.doesNotMatch(settingsForm, /<SaveButton|Changes are ready to save/);
  assert.match(settingsForm, /Search preview/);
  assert.match(settingsPanel, /Appearance/);
  assert.match(settingsForm, /Monochrome appearance/);
  assert.match(announcementsPanel, /SiteAdminMarkdownEditor/);
  assert.match(announcementsPanel, /Single flexible flow/);
  assert.match(announcementsPanel, /Two columns/);
  assert.match(collectionEditor, /Save draft/);
  assert.match(collectionEditor, /SiteAdminPublishButton/);
  assert.doesNotMatch(collectionEditor, /Publish updates/);
  assert.match(collectionEditor, /collectionPanelStatus/);
  assert.match(collectionEditor, /aria-hidden="true"/);
});
