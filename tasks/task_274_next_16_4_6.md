# task_274 — Next.js 16.4.3 → 16.4.6 (security)

`next build` 16.4.3 stopped with `SecurityFatalError`: the installed version is affected by a known advisory
(npm bulk advisory API) and the CLI recommends upgrading. Our audit-gate did not flag it (not high/critical in
`npm audit`). Owner 2026-11-25: «версию next обновляй».

Done: `next`, `@next/third-parties`, `eslint-config-next` → 16.4.6 (patch line, 2026-11-09). Build passes on the
first run without the notice; lint, typecheck, 2677 tests, audit-gate green.
