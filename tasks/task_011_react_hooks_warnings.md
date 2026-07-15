# task_011 — Clear the react-hooks v6 warnings, restore them to errors

**Priority:** Medium · **Effort:** M · **Source:** follow-up to task_010 (Next 16 upgrade)

## Problem
The Next 16 / `eslint-config-next` 16 upgrade (task_010) pulled in `eslint-plugin-react-hooks` v6,
whose React-Compiler-aware rules are new **errors**. To keep that framework bump
lint-behaviour-neutral, `eslint.config.mjs` currently downgrades five of them to `warn`:

```js
"react-hooks/set-state-in-effect": "warn",
"react-hooks/purity": "warn",
"react-hooks/immutability": "warn",
"react-hooks/preserve-manual-memoization": "warn",
"react-hooks/refs": "warn",
```

So `npm run lint` reports **21 warnings, 0 errors** (16 from these five rules + 5 pre-existing). The
warnings are real signal about hand-written effect/memo/ref patterns; this task fixes them and
removes the override so the rules are enforced as errors again.

## Inventory (16 new-rule violations)

**`react-hooks/set-state-in-effect` (10)** — `setState` called synchronously in an effect body.
Usually a URL/localStorage/prop read that should be lazy `useState` init, derived during render, or
gated so it doesn't cascade:
- `src/mode/ModeProvider.tsx:24`
- `src/app/create/page.tsx:77`
- `src/app/manager/[chainId]/[address]/allocate/page.tsx:51`
- `src/app/manager/[chainId]/[address]/deposit/page.tsx:39`
- `src/app/manager/[chainId]/[address]/withdraw/page.tsx:79`, `:83`
- `src/components/CreateManagerModal.tsx:63`
- `src/components/manager/AllocRow.tsx:57`
- `src/components/manager/ClaimFeesModal.tsx:40`
- `src/hooks/useWithdrawFlow.ts:86`

**`react-hooks/immutability` (3)** — mutating a value the compiler treats as immutable:
- `src/components/CreateManagerModal.tsx:74`
- `src/hooks/useAllocateFlow.ts:41`
- `src/hooks/useWithdrawFlow.ts:67`

**`react-hooks/purity` (1)** — impure read during render:
- `src/app/position/[chainId]/[manager]/[salt]/page.tsx:57`

**`react-hooks/preserve-manual-memoization` (1)** — `useMemo`/`useCallback` deps the compiler can't preserve:
- `src/components/CreateManagerModal.tsx:78`

**`react-hooks/refs` (1)** — ref accessed during render / invalid ref usage:
- `src/hooks/useOnConfirmed.ts:11`

> Line numbers are from the task_010 branch state — re-run `npm run lint` for the current list before starting.

## Do
- Fix each violation at its source — do **not** blanket-add `// eslint-disable`. Where a pattern is
  genuinely correct and the rule is a false positive, use a single-line disable **with a justifying
  comment** (mirror the existing convention).
- Work rule-by-rule (start with `set-state-in-effect`, the bulk) so each change set is reviewable.
- After each rule is clean, delete its line from the override block in `eslint.config.mjs`; when all
  five are gone, remove the whole override block (and its comment).
- Optionally also address the 5 pre-existing warnings (`react-hooks/exhaustive-deps` ×4,
  `import/no-anonymous-default-export` ×1) while here — or leave them if out of appetite.
- Re-run the full gate; keep `vitest` green (these are behavioural changes to effects/memoization).

## Acceptance
- The override block in `eslint.config.mjs` is gone; the five rules run at their default (error) severity.
- `npm run lint` passes with **0 errors** (ideally 0 warnings) on Node 20.
- `npm run typecheck` and `npm run test:run` (228 tests) stay green.
- No new blanket `eslint-disable` directives; any remaining disable is one-line and justified.
