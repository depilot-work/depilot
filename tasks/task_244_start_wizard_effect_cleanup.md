# task_244 — the landing wizard crashed on the first answer ("Something went wrong")

Status: done (2026-11-10).

## Symptom
On unisafe.envelop.is, after #469, picking any option in the "Find a strategy" dialog took the
landing to the global error page. The client error sink logged 7 boundary records on route `/`,
build 1d441323: `TypeError: i is not a function` in React's `commitHookEffectListUnmount` (minified `iE`),
reached from passive-effect unmount (`uT`) and deps-change (`uC`).

## Cause
`StartWizard`'s `Feed` had `useEffect(() => end.current?.scrollIntoView(...), deps)`. The arrow
returns `scrollIntoView`'s value, which React stores as the effect's cleanup. Recent Chrome returns a
Promise from scroll methods, so on the next answer React called a Promise. Headless Chromium in
Playwright returns `undefined`, which is why the visual tests and a manual 81-combination run passed.

## Fix
- Block body in that effect; the same in `VolatilePoolTile` (an `onOpenShare?.()` result) for safety.
  `DeferredGtm` and `GlobalReporting` were rewritten with explicit `return` / statement.
- ESLint `no-restricted-syntax`: an effect callback may not have an expression body (except one that
  returns a function literal).
- `src/components/start/StartWizard.test.tsx`: scrollIntoView returning a Promise; walks all four
  questions and back. It fails on the old code with "destroy is not a function".
