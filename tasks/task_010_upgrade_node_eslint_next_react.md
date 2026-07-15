# task_010 — Upgrade Node floor, ESLint 9, Next 16 + React 19

**Priority:** High · **Effort:** L · **Source:** stack-advisor audit (2026-07-15)

## Problem
The stack is architecturally sound (wagmi 2 + viem 2 + react-query 5, `mock()` connector for
E2E) but pinned to several **end-of-life** versions with no security patches, plus one framework
major that is now two releases behind.

- **`engines.node` says `>=18.18.0`** — Node 18 is EOL (30 Apr 2025). The Docker image and CI
  already run `node:20-alpine`, so the floor is simply *lying*: it permits an unsupported runtime
  and does not enforce the ≥20.9 floor that Next 16 needs. This is a one-line correction, not a
  runtime migration.
- **ESLint 8.57.1** — EOL (5 Oct 2024). Config is legacy `.eslintrc.json` (`next/core-web-vitals`).
  Next 16 also **removes `next lint`** (CI's `test` job runs `npm run lint`), so a move to
  ESLint 9 + flat config + the ESLint CLI is unavoidable regardless.
- **Next 14.2.35 / React 18.3.1** — stable but two majors behind. Next 16.2.x is current; it pulls
  React 19.2, makes `params`/`searchParams` async, and defaults to Turbopack. React 19 must land
  *together* with Next 16, not separately.

Blast-radius notes specific to this repo:
- `next.config.mjs` has a **custom `webpack()` block** (aliases `@react-native-async-storage`,
  `pino-pretty` → false; `ignoreWarnings` for `ox/tempo`). Turbopack-by-default in Next 16 will
  hard-fail on a webpack config unless it is ported to `turbopack` config or the build opts back
  into webpack. **This is the main migration risk — resolve it deliberately.**
- `output: "standalone"` and `eslint.ignoreDuringBuilds: true` are both fine under Next 16.
- Lint runs as a dedicated CI gate (`.gitlab-ci.yml` `test` job), not in `next build` — keep it that
  way; just swap `next lint` → ESLint CLI.

## Do

Land as **three ordered commits/PRs** — order matters (`Node → ESLint → Next+React`) to avoid
`EBADENGINE` and to keep the webpack→Turbopack change isolated.

### 1. Node floor (S)
- Bump `engines.node` from `>=18.18.0` to `>=20.9.0` (matches Next 16 requirement and the real
  Docker/CI runtime). Consider `>=22` if you want to move to the newer LTS — Docker base + CI image
  would bump to `node:22-alpine` in the same change.
- Sanity-check `Dockerfile` and `.gitlab-ci.yml` reference the chosen major consistently.

### 2. ESLint 8 → 9 flat config (M)
- Upgrade `eslint` to the **current supported major** — ⚠️ ESLint 9's own EOL is near (≈2026-08-06);
  verify whether ESLint 10 is out before pinning, and take the current supported line.
- Migrate `.eslintrc.json` → `eslint.config.mjs` flat config using `eslint-config-next`'s flat
  export (`defineConfig`, `globalIgnores`); port the existing `ignorePatterns`.
- Keep `npm run lint` non-interactive; it stays wired to the CI `test` job. (Prep for step 3, where
  `next lint` disappears — you may already point the script at the ESLint CLI here.)
- Re-check the ~25 `eslint-disable` comments still resolve under flat config.

### 3. Next 14 → 16 + React 18 → 19 (L, one wave)
- Run `npx @next/codemod@latest upgrade` (handles async `params`/`searchParams`, removed
  `next/image` props, `middleware`→`proxy` rename if present).
- Bump `react`/`react-dom` to 19.x and `@types/react*` accordingly.
- **Port the custom `webpack()` config**: either translate the three aliases + `ignoreWarnings` to
  Next 16's `turbopack` config, or explicitly opt the build back into webpack. Verify the
  `@metamask/sdk` / `pino-pretty` / `ox/tempo` warnings are still suppressed and the build is clean.
- Replace the `"lint": "next lint"` script with the ESLint CLI (`eslint .`) — `next lint` is gone
  in 16.
- Confirm `@testing-library/react` 16 (already React-19-compatible) and the vitest suite pass.

## Out of scope (separate tasks)
Tailwind 3→4, wagmi 2→3, Sentry, transactional Playwright flows — tracked in the audit but not part
of this upgrade.

## Acceptance
- `engines.node` matches the Docker/CI runtime and is ≥ 20.9; `npm ci` shows no `EBADENGINE`.
- `npm run lint` runs headless on ESLint 9 flat config in CI and passes (no `next lint`).
- `next build` succeeds on Next 16 with Turbopack, standalone output intact, no webpack/RN-storage
  warnings regressed.
- App boots on React 19; `vitest run` and `playwright test` (visual snapshots) pass — update
  snapshots only for intentional changes.
- Upgrade done as three ordered commits; each builds green on its own.
