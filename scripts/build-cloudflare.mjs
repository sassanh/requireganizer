import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";

import { build } from "esbuild";

/**
 * Build the Cloudflare deployment: the server build of the interface in
 * `dist/cf-assets/`, which the deployment's files serve, and the Worker with
 * its Durable Object in `dist/cf-worker.mjs`, which `wrangler.jsonc` names.
 *
 * The Worker is bundled here rather than by wrangler, which does not read the
 * tsconfig paths every module imports itself by. The bundle takes the packages
 * the Workers runtime resolves, and production's own checks are left out of it.
 */
const ASSETS = "dist/cf-assets";
const WORKER = "dist/cf-worker.mjs";

rmSync(ASSETS, { recursive: true, force: true });
rmSync(WORKER, { force: true });

const require = createRequire(import.meta.url);
const interfaceBuild = spawnSync(process.execPath, [require.resolve("next/dist/bin/next"), "build"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_PROJECT_HOST: "server", NEXT_INTERFACE_DIR: ASSETS },
});
if (interfaceBuild.status !== 0) process.exit(interfaceBuild.status ?? 1);

await build({
  entryPoints: ["cloudflare/worker.ts"],
  outfile: WORKER,
  bundle: true,
  platform: "neutral",
  format: "esm",
  target: "es2022",
  // The runtime resolves a package's `exports` by these conditions, then its `module` field before its `main`.
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["module", "main"],
  tsconfig: "tsconfig.json",
  // The page's packages check their own arguments unless they are built for production.
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
