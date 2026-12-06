import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // eslint-plugin-react-hooks 7.1 (pulled in by eslint-config-next 16.5)
    // turned these React Compiler checks on as errors. Existing admin and
    // workspace components predate them, so they report as warnings until
    // those components are refactored; new violations still show in output.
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
    // Tauri workspace app — `dist/` is the Vite build output and
    // `src-tauri/target/**` is the Rust/Tauri build directory containing
    // minified generated JS that would otherwise flood ESLint output.
    "apps/workspace/dist/**",
    "apps/workspace/src-tauri/target/**",
    // Local Playwright CLI cache.
    ".playwright-cli/**",
    // Local release/build snapshots are generated artifacts, not source.
    ".cache/**",
  ]),
]);

export default eslintConfig;
