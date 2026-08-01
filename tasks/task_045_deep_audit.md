# task_045 — Deep code audit: duplication, stack benchmarks, deprecations

## Why

Commissioned as a full-repository audit along three axes: **duplication**, **benchmarks against the
stack**, **warnings & deprecations**. The findings are in [`docs/audit-2026-08.md`](../docs/audit-2026-08.md)
with `file:line` for every one; this file tracks what gets done about them.

Two things the audit turned up that reframe the rest:

**Stable and Volatile grew as copies of each other, and the copies have started to diverge.** Nine files
carry a comment saying the code was copied and asking the reader to keep the pair in sync. Four of those
contracts are already broken — in every case because the *original* later gained a guard that the copy
never got. `fmtPrice` lost its `isFinite` check, `feeAprPct` lost its `isFinite` check, the operators log
scanner never got the retry that fixed an empty manager list on Base, and `mcp/ticks.ts` never got the
`usableSpacing` guard that stops `BigInt(NaN)` from throwing inside viem — while being fed a tickSpacing
that comes straight from an LLM. A fifth divergence is in the create flow, where one of the three copies
waits for live pool ticks before letting you submit and another does not.

**The safety net has holes in the places nobody looks.** `npx eslint --print-config` resolves 66 rules
and **none** of them are TypeScript rules — `eslint-config-next/typescript` is a separate export and was
never imported, so unused variables, dead imports and `any` are unpoliced. CI never runs `next build`, so
a build-breaking commit merges green and fails at deploy. The Playwright suite is wired to no CI job at
all, and 12 of its 52 tests screenshot routes that were deleted when recenter and oracle became modals.

## Scope

Work happens directly on `master` (no branch), one commit per phase, pushed as each phase verifies.

### Phase 0 — audit ✅

`docs/audit-2026-08.md` written. `docs/audit-nextjs.md` marked **superseded** rather than deleted: it was
titled "Next.js 14 App Router" and both its headline findings ("ESLint is not configured", "No
error.tsx/loading.tsx") were long fixed by tasks 001 and 002 — so it read as current guidance and was
not. But tasks 001–009 cite its section ids as their source, so deleting it would orphan eight task
files. A banner at the top solves the misreading without breaking the history.

### Phase 1 — the drifted copies (correctness)

1. `VolatileAllocRow.tsx:192` — drop the private `fmtPrice`, import the shared one.
2. `valuation.ts:55` — one `feeAprPct`, with the `Number.isFinite` guard.
3. `operators.ts:36` — extract the hardened scanner from `managers.ts:92` into `src/lib/data/logScan.ts`;
   move all three callers onto it.
4. `mcp/ticks.ts:5` — restore the `usableSpacing` guard; validate agent-supplied `tickSpacing` at the
   `mcp/write.ts` boundary.
5. `create/page.tsx:103` — gate submit on the live-tick read, as `CreateManagerModal.tsx:383` already does.

### Phase 2 — warnings & deprecations

Add `eslint-config-next/typescript`, un-ignore `e2e/` and `analytics/`, fix the fallout. Migrate the 21
`server.tool()` calls to `registerTool` with `readOnlyHint`/`destructiveHint`. `z.string().url()` →
`z.url()`. Remove the three dead e2e routes and make `snap()` fail on a 404 instead of screenshotting it.
Delete `src/app/fonts/*` (250 KB, referenced nowhere), `filterToManagers` (imported by nobody), the inert
`revalidate` export, and 11 redundant `runtime = "nodejs"`. `tsconfig` target → ES2022.

### Phase 3 — stack benchmarks

`QueryClient` `defaultOptions` (the one-line change with the largest RPC reduction). `Promise.all` and a
seeded lower bound in `positionHistory`. The per-card fan-out and 30 s poll on `/app`. `useAvgApr`'s
`useMemo` that can never memoize. The per-row `usePoolSlot0` the parent already batched. `ModeProvider`'s
context value. A decision on React Compiler. CI: add `next build`, drop the duplicated test run, wire the
visual suite.

### Phase 4 — deduplication

Water-fill algorithm, `allocatePlan`/`volatileAllocPlan`, the 13-copy write-hook skeleton, manager-page
boilerplate, the API-route skeleton, `AllocRow`/`VolatileAllocRow`, `AllocResult`/`WithdrawResult`, the
small helpers (`priceAt`, `trimDec`, `valueUsd`, `Row`/`Section`/`Field`, `ZERO`), test fixtures, and the
create flow last because its diff is the widest.

### Phase 5 — verification

Full gate plus a visual re-baseline. Note the starting state: **30 of 44 committed baselines already fail
on clean `master`**, carried over from tasks 035–040, so the visual suite cannot serve as a regression
criterion until it is re-baselined.

## Not this task

Node 20 → 22 (past LTS since 2026-04-30, but the upgrade touches Docker and deploy), Tailwind 3 → 4
(silently changes the default `border-*` colour across 157 class strings), wagmi 2 → 3, TypeScript 5 → 7.
Widening the coverage `include` to `src/hooks` and `src/components` — of 81 client components 5 have
tests, so the reported percentage would drop below the gate until those are written.

Also flagged and not touched: `src/app/api/rpc/[chainId]/route.ts` forwards any JSON-RPC method verbatim
with no allowlist, no upstream timeout and no rate limiting. It is the hot path for every read in the app.
Deserves its own task.

## Outcome

Filled in per phase.

| Phase | Status |
|---|---|
| 0 — audit report | done |
| 1 — drifted copies | done — 5 fixed, +16 tests (641 pass), coverage 88.81% |
| 2 — deprecations | done — ESLint now runs 112 rules (was 66, 0 of them TS); 21 tools migrated |
| 3 — benchmarks | done — query defaults, RPC round-trips, React Compiler on, CI builds |
| 4 — deduplication | done — 4 commits: planner math, write hooks, page/route boilerplate, create flow |
| 5 — verification | done — full gate green, visual snapshots re-baselined |

## Result

Six phases, ten commits, all on `master` and each independently green.

**Fixed:** five latent bugs from drifted copies (each with a regression test), ~900 lines of
duplication across sixteen clusters, the linter's missing TypeScript half (66 rules → 112, and the 16
findings it immediately surfaced), 21 deprecated MCP tool registrations, three Playwright routes that
had been screenshotting `not-found.tsx`, the unbounded query defaults, three serialized RPC loops, and
a CI pipeline that never built the app.

**Enabled:** the React Compiler, whose design constraints three components were already paying for.

**Deferred, each with a reason recorded in the audit:** Node 20 → 22, Tailwind 3 → 4, wagmi 2 → 3,
TypeScript 5 → 7, widening the coverage measurement to `src/hooks` and `src/components`, a server shell
for the manager page, the `"use cache"` migration, and hardening `/api/rpc`.

Final gate: lint clean, typecheck clean, 650 tests (was 625), coverage 89.19%, `next build` succeeds,
and the `mcp/` package typechecks, selftests, skill-checks and builds.
