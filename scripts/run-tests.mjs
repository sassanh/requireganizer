import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { build } from "esbuild";

const require = createRequire(import.meta.url);
const outputDirectory = resolve(".test-dist");

// The tests are checked as the app is: module resolution of a bundler, no emit.
const checker = spawnSync(process.execPath, [require.resolve("typescript/bin/tsc"), "--project", "tsconfig.test.json"], { stdio: "inherit" });
if (checker.status !== 0) {
  process.exit(checker.status ?? 1);
}

const testFiles = readdirSync("tests")
  .filter((file) => file.endsWith(".test.ts"))
  .sort()
  .map((file) => resolve("tests", file));

if (testFiles.length === 0) {
  throw new Error("There are no test files in tests/.");
}

// Each test file is bundled as the app is, its path aliases resolved from
// tsconfig.json, with every package left to node_modules so that each loads
// once. Chunks keep a dynamic import lazy, so a test loads what it imports
// that way, such as react-dom, only once it has set up what that needs.
rmSync(outputDirectory, { force: true, recursive: true });
await build({
  entryPoints: testFiles,
  outdir: outputDirectory,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  // The icons are bundled, as the page's build bundles them, so a test loads
  // only the icons it uses: their index imports every icon there is, which
  // takes a minute to load. What the icons import stays in node_modules.
  alias: { "@mui/icons-material": "./node_modules/@mui/icons-material/index.mjs", "next/navigation": "next/navigation.js" },
  tsconfig: "tsconfig.json",
  sourcemap: "inline",
  logLevel: "warning",
  // The page's "use client" marks mean nothing outside Next.
  logOverride: { "module-level-directive": "silent" },
});

const builtFiles = testFiles.map((file) => resolve(outputDirectory, file.slice(resolve("tests").length + 1).replace(/\.ts$/, ".mjs")));

const tests = spawnSync(process.execPath, ["--enable-source-maps", "--test", "--test-force-exit", ...builtFiles], { stdio: "inherit" });

process.exit(tests.status ?? 1);
