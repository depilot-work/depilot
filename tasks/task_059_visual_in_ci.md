# task_059 — The visual suite is green and nobody runs it

## Why

Filed as `2026-08-10-visual-suite-not-in-ci` on the quality board
(`qa-workspace/quality/findings/`).

task_045 repaired the suite — three dead routes removed, orphaned baselines deleted, all 44
remaining regenerated against a real `build:e2e` bundle, 44 passed. What it did not do is wire the
suite to a job. Nothing in `.gitlab-ci.yml` runs playwright:

```
$ grep -n "visual\|playwright" .gitlab-ci.yml
23:# … Playwright baseline snapshots (e2e/visual.spec.ts-snapshots/**),
34:  - "e2e/**/*.ts"        # visual.spec.ts is typechecked (NOT the *.png snapshots beside it)
```

Only comments. Stages were `test`, `mcp`, `deploy`.

That is not a hypothetical gap: it is how 30 of the 44 baselines went stale before the audit noticed
(tasks 035–040 left them behind, and the suite quietly stopped being able to tell a regression from
the backlog). A safety net nobody pulls on decays to decoration.

## What to build

1. **A `visual` job in its own stage** (`test` → `visual` → `mcp` → `deploy`). Own stage for the same
   reason `mcp-typecheck` has one: the shell runner shares `$CI_PROJECT_DIR`, and two jobs installing
   into one `node_modules` corrupt each other.
2. **Image pinned to the client version** — `mcr.microsoft.com/playwright:v1.61.1-noble` against
   `@playwright/test ^1.61.1`. Browsers and client must match; a floating tag re-baselines reality
   out from under the snapshots. Bump the two together, always.
3. **`-e CI=true`** — `docker run` inherits nothing, and `playwright.config.ts` keys
   `reuseExistingServer` off `CI`. Without it the suite attaches to whatever is on :3210 rather than
   building its own bundle: the stale-server trap the audit documented.
4. **`allow_failure: true`, on probation.** The suite has never run on this runner and its flake rate
   under docker is unknown; a first red job must not block merges. Flip to blocking after two weeks
   of pipelines that fail only when something really moved — and say so in that commit.
5. **Artifacts `when: always`**: `playwright-report/` and `test-results/`. A red visual job without
   the actual/expected/diff PNGs is unactionable.
6. **`.ci_paths`**: add `e2e/visual.spec.ts-snapshots/**`. Baselines are this job's expected output,
   so a re-baseline commit must run the job that judges it. Their exclusion made sense only while no
   such job existed.
7. **`playwright.config.ts`**: add the `html` reporter (`open: "never"`) so there is a report to
   publish, and raise the `webServer` timeout to 420 s — a cold `next build` inside the CI container
   is slower than a warm local one, and a tight budget fails the suite for reasons unrelated to
   pixels.

8. **Re-baseline the six snapshots that had already gone stale.** The first run on this branch came
   back `38 passed, 6 failed`: `landing` in both modes on both devices, and `charts` in both modes
   on mobile. None of it is a regression —

   * the landing changed twice after the baselines were regenerated on 2026-08-01 (`af06bf4`):
     `#53` (2026-08-05, Volatile section) and `#55` (2026-08-08, Volatile in the hero);
   * `#53` also added a `Stable & Volatile` link to the shared `Footer`. On the 390 px viewport the
     footer links wrap, which shifts the block and pushes the diff over the 1 % ratio; on desktop the
     row still fits, which is why only the mobile `charts` pair failed while every other route stayed
     under the threshold.

   That is the finding demonstrating itself: **nine days** after a full re-baseline, six baselines
   were stale, because nothing ran the suite. Wiring a job whose baselines are already red would ship
   a permanently ignored job, so the re-baseline is part of this task, not a separate one — but only
   after confirming, snapshot by snapshot, that each diff is explained by a landed change.

9. **Give the job the RPC credentials — the suite renders live data.** The first CI run failed **34
   of 44** tests, including routes nobody had touched:

   ```
   Expected an image 1280px by 996px, received 1280px by 995px. 176038 pixels (ratio 0.14) are different.
   ```

   The tempting reading is a rendering-environment difference — host font metrics against the
   container's. It is not. Re-capturing all 44 baselines **inside the pinned image** changed **zero
   files**: the image and the host render identically. What differs is data. The screens read live
   through `/api/rpc`; locally the URLs come from `.env`, and in CI there is no `.env`, so every
   screen renders its empty state.

   Confirmed by experiment rather than by argument: hiding `.env` from a local container run
   reproduced **10 passed / 34 failed**, the same split as CI.

   Fix: pass `MAINNET_RPC_URL`, `UNICHAIN_RPC_URL`, `UNICHAIN_SEPOLIA_RPC_URL`, `ARBITRUM_RPC_URL`,
   `BASE_RPC_URL`, `THEGRAPH_API_KEY` into the container **by name** (`-e VAR`, so no value ever
   lands in an expanded command line — these variables are still unmasked, see the hygiene queue).
   `e2e/run-in-image.mjs` + `npm run test:visual:ci` keep that reproduction one command away for the
   next person, and `e2e/README.md` records the diagnostic.

Out of scope: the 156 s of `waitForTimeout` the suite spends per run (audit 2.12).

## How to verify

```bash
CI=true npx playwright test          # 44 passed, playwright-report/ written
npm run lint && npm run typecheck    # config change is typechecked
```

Before the re-baseline: `38 passed, 6 failed`. After: 44 passed, and `git diff --stat` on the
snapshots touches exactly the six files named above — a seventh would mean something unexplained got
blessed.

On the branch: the `visual` job appears in the pipeline and is green. Then make a deliberate one-line
layout change on any screen and confirm it turns red with a usable diff in the artifacts.
