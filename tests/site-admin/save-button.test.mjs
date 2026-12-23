import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { importComponentModule } from "../helpers/component-hooks.mjs";

const { SaveButton } = await importComponentModule("components/site-admin/save-button.tsx");

test("a save button stands out only while there is something to save", () => {
  const look = (props) => {
    const html = renderToStaticMarkup(createElement(SaveButton, props, "Save"));
    return [/ds-button--variant-(\w+)/.exec(html)[1], /ds-button--tone-(\w+)/.exec(html)[1], / disabled=""/.test(html)];
  };
  assert.deepEqual(look({ pending: true }), ["solid", "accent", false]);
  assert.deepEqual(look({ pending: true, disabled: true }), ["solid", "accent", true], "while it is being saved");
  assert.deepEqual(look({ pending: false }), ["subtle", "neutral", true]);
});
