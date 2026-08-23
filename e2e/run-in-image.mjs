#!/usr/bin/env node
// Run the visual suite inside the same container image CI uses, so a CI-only failure can be
// reproduced without pushing.
//
//   npm run test:visual:ci           # judge the committed baselines the way CI does
//   npm run test:visual:ci:update    # re-capture them (after an intended visual change)
//
// It earned its keep immediately: the `visual` job's first CI run failed 34 of 44 tests, and running
// the suite through this script showed the image renders *identically* to the host — a full
// re-capture inside the container changed zero files. The difference was data, not pixels: the
// screens read live through /api/rpc, the mounted `.env` supplies the URLs locally, and CI had none,
// so every screen rendered its empty state. Hiding `.env` from this script reproduced CI's exact
// 10-passed / 34-failed split, which is the diagnostic to reach for when "every screen is slightly
// the wrong height" tempts you into blaming the renderer.
//
// Note the `.env` in the working copy comes along through the volume mount — that is what makes a
// local run see live data, and what CI has to be given explicitly (six `-e` names in the job).
//
// WHAT THIS SCRIPT MUST KEEP IN STEP WITH `.gitlab-ci.yml`. The promise above — "reproduce a CI-only
// failure without pushing" — is only true while the two invocations match. They did not, and it cost
// six days: task_066 hardened the job with `rm -rf .next` and left this script alone, so a local run
// could reuse a stale `.next/cache/fetch-cache` and render the PREVIOUS shape of a page. That is
// exactly what happened to `pool · retail` on desktop — green here, red in CI on the same commit,
// and `allow_failure: true` kept the red out of sight. Change the job, change this line.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Pinned to @playwright/test in package.json: browsers and client must match, and the image tag is
// the same string .gitlab-ci.yml runs. Bump the three together — package.json, this file, CI.
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).devDependencies[
  "@playwright/test"
].replace(/^[^\d]*/, "");
const image = `mcr.microsoft.com/playwright:v${version}-noble`;

const uid = process.getuid?.() ?? 0;
const gid = process.getgid?.() ?? 0;
const cwd = process.cwd();
const passthrough = process.argv.slice(2).join(" ");

// `rm -rf .next` first, for the same reason CI does it: the Data Cache on disk outlives a code
// change, and `unstable_cache` will happily answer from a record written by the previous revision.
// `npm ci` inside the container, exactly like the job: the image ships a different Node major than
// the host, and reusing a host-built node_modules is the second way to make a run non-reproducible.
const script = `rm -rf .next && npm ci && npx playwright test ${passthrough}`.trim();

const args = [
  "run",
  "--rm",
  "-u",
  `${uid}:${gid}`,
  "-e",
  "HOME=/tmp",
  "-e",
  "npm_config_cache=/tmp/.npm",
  "-e",
  "CI=true",
  "-v",
  `${cwd}:/app`,
  "-w",
  "/app",
  image,
  "sh",
  "-c",
  script,
];

console.log(`> docker ${args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}\n`);
const res = spawnSync("docker", args, { stdio: "inherit" });
if (res.error) {
  console.error(`\nCould not run docker: ${res.error.message}`);
  console.error("This script needs a local docker daemon — it is the only way to reproduce CI pixels.");
  process.exit(127);
}
process.exit(res.status ?? 1);
