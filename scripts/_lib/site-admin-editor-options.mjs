export async function editorOptions(scope) {
  const options = scope.locator("details:has(> summary[aria-label$=' editor options'])").filter({ visible: true });
  if (!await options.evaluate(el => el.open)) await options.locator("summary").click();
  return options;
}

export async function chooseEditorMode(scope, name) {
  await (await editorOptions(scope)).getByRole("tab", { name, exact: true }).click();
}
