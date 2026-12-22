import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { registerNextModuleHooks } from "./next-module-hooks.mjs";
import { importServerModule } from "./server-module-hooks.mjs";

let registered = false;

/** Imports a `.tsx` module, so tests can look at what it renders. Node reads
 * TypeScript by itself, but neither JSX nor style sheets. */
export async function importComponentModule(relPath) {
  if (!registered) {
    registered = true;
    registerNextModuleHooks();
    registerHooks({
      resolve(specifier, context, nextResolve) {
        // Bundlers add the extension of `next/link` and the like.
        return nextResolve(/^next\/[\w-]+$/.test(specifier) ? `${specifier}.js` : specifier, context);
      },
      load(url, context, nextLoad) {
        if (url.startsWith("file:") && url.endsWith(".css")) {
          return { format: "module", source: "export default {};", shortCircuit: true };
        }
        if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
        const fileName = fileURLToPath(url);
        const { outputText } = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
          fileName,
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        });
        return { format: "module", source: outputText, shortCircuit: true };
      },
    });
  }
  return importServerModule(relPath);
}
