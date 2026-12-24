import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * The behavioural rules themselves are covered by
 * site-admin-console-model.test.mjs. These checks only assert that the console
 * is still wired to them, because each of these defects was a wiring mistake:
 * the rule existed, the call site ignored it.
 */

const CONSOLE = readFileSync(
  new URL("../../app/site-admin/site-admin-web-console.tsx", import.meta.url),
  "utf8",
);
const SOURCE_EDITOR = readFileSync(
  new URL("../../app/site-admin/site-admin-source-editor.tsx", import.meta.url),
  "utf8",
);

const SAVE_PATH = CONSOLE.slice(
  CONSOLE.indexOf("async function saveSelectedContent"),
  CONSOLE.indexOf("function reloadConflictVersion"),
);
const SELECT_PATH = CONSOLE.slice(
  CONSOLE.indexOf("async function selectContent"),
  CONSOLE.indexOf("async function saveSelectedContent"),
);

test("document fields capture values before a deferred state updater runs", () => {
  const session = readFileSync(new URL("../../app/site-admin/use-site-admin-document-session.ts", import.meta.url), "utf8");
  assert.match(session, /function updateContentField[\s\S]*\[key\]: value/);
  assert.match(CONSOLE, /updateContentField\("title", event.target.value\.replace\(/);
  for (const field of ["date", "updated", "description", "tags", "cover", "ogImage"]) {
    assert.ok(CONSOLE.includes(`updateContentField("${field}", event.target.value)`));
  }
  assert.ok(CONSOLE.includes('updateContentField("draft", !event.target.checked)'));
});

test("a save that outlives its document cannot write the response back", () => {
  assert.match(SAVE_PATH, /const token = selectionGateRef\.current\.current\(\);/);

  const tokenIndex = SAVE_PATH.indexOf("const token = selectionGateRef.current.current();");
  const patchIndex = SAVE_PATH.indexOf('"PATCH"');
  const staleIndex = SAVE_PATH.indexOf("if (selectionGateRef.current.isStale(token)) return;");
  const applyIndex = SAVE_PATH.indexOf("setSelected(");
  assert.ok(tokenIndex >= 0 && tokenIndex < patchIndex, "the token must be claimed before the PATCH");
  assert.ok(
    staleIndex > patchIndex && staleIndex < applyIndex,
    "the round-trip response must be discarded before it reaches the editor",
  );

  // The live `selected` may already point at another document by then.
  assert.doesNotMatch(SAVE_PATH, /endpointFor\(selected\.kind, selected\.id\)/);
  assert.match(SAVE_PATH, /endpointFor\(selectedAtStart\.kind, selectedAtStart\.id\)/);
  assert.match(SAVE_PATH, /setSelected\(selectedAtStart\.raw && newerLocalEdits \? \{ \.\.\.next, raw: true \} : next\)/);
});

test("opening a document claims the selection before its detail request", () => {
  const tokenIndex = SELECT_PATH.indexOf("const token = selectionGateRef.current.open();");
  const readIndex = SELECT_PATH.indexOf("await readJson<EditableDetailPayload>");
  const staleIndex = SELECT_PATH.indexOf("if (selectionGateRef.current.isStale(token)) return false;");
  const applyIndex = SELECT_PATH.indexOf("applySelectedDetail(nextKind, id, detail, token)");
  assert.ok(tokenIndex >= 0 && tokenIndex < readIndex, "the token must be claimed before the GET");
  assert.ok(staleIndex > readIndex && staleIndex < applyIndex);
  assert.ok(applyIndex >= 0, "the claimed token must be forwarded, not re-opened");

  // A second click on a *different* row must still win; only a repeat of the
  // same row is dropped.
  assert.match(SELECT_PATH, /if \(selectionLoadingRef\.current === requestKey\) return false;/);

  // Conflict-resolve and version-restore also apply a detail payload after an
  // await, so they must carry a token too instead of claiming a fresh one.
  assert.doesNotMatch(
    CONSOLE,
    /applySelectedDetail\(selected\.kind, selected\.id, detail\);/,
    "an untokened apply after an await can overwrite a document opened meanwhile",
  );
});

test("autosave stands down outside the document editor", () => {
  const persistence = readFileSync(new URL("../../app/site-admin/use-site-admin-draft-persistence.ts", import.meta.url), "utf8");
  assert.match(CONSOLE, /autosaveEnabled: area === "content" && contentMode !== "create"/);
  assert.match(CONSOLE, /!selected\?\.raw && !saving/);
  assert.match(persistence, /!id \|\| !dirty \|\| !autosaveEnabled/);
  assert.match(persistence, /failedSource.current === fingerprint/);
  assert.match(persistence, /callbacks.current.onSave\(\)/);
  assert.match(persistence, /}, 1600\)/);
  assert.match(persistence, /\[kind, id, dirty, snapshot, autosaveEnabled, fingerprint, retry\]/);
});

test("ordinary saves never queue a publication", () => {
  const savePath = CONSOLE.slice(
    CONSOLE.indexOf("async function saveSelectedContent"),
    CONSOLE.indexOf("function reloadConflictVersion"),
  );
  assert.match(savePath, /const effects = contentSaveEffects\(options\)/);
  assert.doesNotMatch(savePath, /queueSavedContentPublish/);
  for (const name of ["saveHome", "saveNow", "saveHistoryEdit", "deleteHistory", "createContent", "moveSelectedContent", "deleteSelectedContent"]) {
    const body = CONSOLE.slice(CONSOLE.indexOf(`async function ${name}(`));
    assert.doesNotMatch(body.slice(0, body.indexOf("\n  }")), /queueSavedContentPublish/, name);
  }
});

test("list reconciliation happens after the mutation try, so it cannot fail the save", () => {
  const savePath = CONSOLE.slice(
    CONSOLE.indexOf("async function saveSelectedContent"),
    CONSOLE.indexOf("function reloadConflictVersion"),
  );
  const finallyIndex = savePath.indexOf("setSaving(false)");
  const reconcileIndex = savePath.indexOf("effects.reconcileLists");
  assert.ok(finallyIndex >= 0 && reconcileIndex > finallyIndex);
  assert.match(CONSOLE, /Promise\.allSettled\(\[\s*readJson<PagesPayload>/);
});

test("autosave never locks a document editor", () => {
  assert.doesNotMatch(
    CONSOLE,
    /<SiteAdminMarkdownEditor[\s\S]{0,400}?disabled=\{saving\}/,
    "autosave sets `saving`; locking the editor with it swallows keystrokes",
  );
  assert.match(CONSOLE, /blocking=\{blockingMutation\}/);
});

test("the CodeMirror view is not rebuilt when props change while typing", () => {
  const createEffect = SOURCE_EDITOR.slice(
    SOURCE_EDITOR.indexOf("const view = new EditorView({"),
  );
  const depsMatch = createEffect.match(/view\.destroy\(\);[\s\S]*?\}, \[(.*?)\]\);/);
  assert.ok(depsMatch, "expected the create effect to end with a dependency array");
  assert.equal(depsMatch[1].trim(), "");
  assert.match(SOURCE_EDITOR, /editableCompartmentRef\.current\.reconfigure/);
});

test("collections return to their own index and restore the entry and filters", () => {
  const close = CONSOLE.slice(CONSOLE.indexOf("function closeSelectedContent"), CONSOLE.indexOf("function openCollectionIndex"));
  assert.match(close, /selected\?\.kind === "components" \? "collections"/);
  assert.match(close, /selectionGateRef\.current\.open\(\)/);
  assert.match(CONSOLE, /setComponentExpandedIds\(view\?\.expanded \|\| \[\]\)/);
  assert.match(CONSOLE, /scroll: window\.scrollY, expanded: componentExpandedIds/);
  assert.match(CONSOLE, /showCollectionIndex \? renderCollectionIndex\(\) : renderDocumentIndex\(\)/);
});

test("publication is confirmed and conflicts no longer publish implicitly", () => {
  const conflict = CONSOLE.slice(CONSOLE.indexOf("async function keepConflictEdits"), CONSOLE.indexOf("async function deleteSelectedContent"));
  assert.doesNotMatch(conflict, /queueSavedContentPublish/);
  assert.match(conflict, /recordSavedContent/);
  const dialog = readFileSync(new URL("../../app/site-admin/site-admin-publication-review-dialog.tsx", import.meta.url), "utf8");
  const reviewHook = readFileSync(new URL("../../app/site-admin/use-site-admin-publication-review.ts", import.meta.url), "utf8");
  assert.match(CONSOLE, /SiteAdminPublicationReviewDialog/);
  assert.match(dialog, /title=\{target \? `Publish to \$\{target\}` : "Publish"\}/);
  assert.match(dialog, /Other drafts stay saved/);
  assert.match(CONSOLE, /reviewBaselineSha: reviewed\.baselineSha/);
  assert.match(CONSOLE, /reviewScope: reviewed\.scope/);
  assert.match(CONSOLE, /refreshPublicationReview\(\)\.then/);
  assert.match(reviewHook, /onCountChange\(review\.changes\.length\)/);
  assert.match(dialog, /blockers\.length > 0/);
  assert.doesNotMatch(CONSOLE, /setPendingDocuments/);
});
