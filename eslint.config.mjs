import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // eslint-plugin-react-hooks 7.1 (pulled in by eslint-config-next 16.5)
    // turned these React Compiler checks on as errors. Existing admin
    // components predate them, so they report as warnings until those
    // components are refactored; new violations still show in output.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/purity": "warn",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-local/**",
    "out/**",
    "build/**",
    ".open-next/**",
    ".wrangler/**",
    "next-env.d.ts",
    // Third-party vendored scripts; not maintained in this repo.
    "public/cdn-cgi/**",
    // The desktop app was removed from this repository. An older checkout can
    // still hold its build output, with generated JS that is not source.
    "apps/workspace/**",
    // Local Playwright CLI cache.
    ".playwright-cli/**",
    // Local release/build snapshots are generated artifacts, not source.
    ".cache/**",
  ]),
]);

export default eslintConfig;
