# task_001 — Configure ESLint + run it in CI

**Priority:** High · **Effort:** S · **Audit:** C1 (`docs/audit-nextjs.md`)

## Problem
`next lint` is wired in `package.json` but there is **no ESLint config** (`.eslintrc*` absent,
`eslint-config-next` not a dependency, no `eslint.ignoreDuringBuilds` in `next.config.mjs`).
`npm run lint` drops into the interactive setup prompt and never runs in CI, so the ~25 `eslint-disable`
comments across the codebase suppress rules that don't execute — the quality gate is a no-op.

## Do
- Add `eslint-config-next` (+ `eslint`) to devDependencies.
- Add an ESLint config extending `next/core-web-vitals` (and TypeScript rules).
- Ensure `npm run lint` runs non-interactively; add a `lint` step to `.gitlab-ci.yml`.
- Re-evaluate each existing `eslint-disable` — remove ones that are now unnecessary; keep + justify the rest.

## Acceptance
- `npm run lint` runs headless and passes (or fails on real issues) in CI.
- `next build` shows no "No ESLint configuration detected" notice.
- Disable-comment count is a tracked baseline for task_003.
