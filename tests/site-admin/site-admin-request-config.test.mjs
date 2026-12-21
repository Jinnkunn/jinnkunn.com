import assert from "node:assert/strict";
import test from "node:test";

import { importServerModule } from "../helpers/server-module-hooks.mjs";

const { parseSiteAdminConfigCommand } = await importServerModule("lib/server/site-admin-request.ts");

const settings = (patch) => parseSiteAdminConfigCommand({
  kind: "settings", rowId: "a".repeat(32), patch, expectedSiteConfigSha: "site-sha",
});

test("the CV setting accepts an uploaded PDF or nothing", () => {
  const cvUrl = `https://cdn.jinkunchen.com/uploads/2026/12/${"a".repeat(64)}.pdf`;
  assert.deepEqual(settings({ cvUrl }).value.patch, { cvUrl });
  assert.deepEqual(settings({ cvUrl: "" }).value.patch, { cvUrl: "" });
  // Older clients do not send the field, so saving from them keeps the CV.
  assert.deepEqual(settings({ siteName: "Site" }).value.patch, { siteName: "Site" });

  for (const other of ["https://elsewhere.example/cv.pdf", "/uploads/2026/12/photo.png", "javascript:alert(1)"]) {
    const refused = settings({ cvUrl: other });
    assert.equal(refused.ok, false, other);
    assert.equal(refused.status, 400, other);
    assert.match(refused.error, /PDF uploaded in Media/, other);
  }
});
