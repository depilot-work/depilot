# task_182 — site notice for the v2.2.0 contracts deploy

## Why
2026-10-21 the v2.2.0 implementations and descriptor are deployed on 1/130/8453/42161 (uniswap-smart-wallet
master `7898d9c`). Until `sync-deployments` lands (task_181) some flows can fail or point at old addresses.
Users should be warned, calmly.

## What
- `src/components/SiteNotice.tsx`: a full-width strip above the header, not sticky, warn tint of `ui/Notice`
  (`.06` fill, `.18` hairline), `WarnIcon`, `role="status"`.
  - Desktop: "Contract upgrade today. Some operations may be temporarily unavailable. Existing managers and
    positions are unaffected." (managers are non-upgradeable clones, the deploy cannot touch them).
  - Mobile (< sm): "Contract upgrade today. Some actions may pause briefly." — 2 lines at 360 px.
  - Dismissible, remembered in localStorage under a key with the notice id.
  - Hides itself after `2026-10-22T12:00Z` even if the removal deploy is late.
- `e2e/visual.spec.ts`: dismisses the notice before load, so the baselines do not change.
- Design spec by the designer subagent (tokens only, no new colors; contrast tx2 on the strip ≈ 6.9:1).

## Checks
lint, typecheck, coverage (1704 passed), test:visual 44/44, build:e2e; screenshots 1440/1024/360,
dismiss + reload → hidden.

## Remove
After v2.2.0 is live and task_181 is merged: delete `<SiteNotice />` from `src/app/layout.tsx`, the
component, and the `addInitScript` line in `e2e/visual.spec.ts`.

## Noticed, not in scope
At 360 px the header already overflows on prod (network name wraps, "Connect" is cut off) — separate task.
