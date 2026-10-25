# task_206 — brain C: an API provider decides `judge` events

Stage 3 of the LP agent scheme (2026-10-25). Optional for the user; depends on 203.

## What to do
- `brain: { kind: "api", provider: "anthropic", model, apiKeyEnv }` in the autopilot config.
- On a `judge` event the executor sends the brief + candidates + `STRATEGY.md` (as quoted data) to the
  Messages API with one forced tool whose input is `{ choice: candidateId | "hold", why }`; anything
  outside the offered ids is a hold. Plain `fetch`, no SDK in the bundle. Daily call cap.
- Not the default and never `claude -p` on a subscription (owner, 2026-10-25).

## Done when
- Tests with a fake fetch: valid choice executes, unknown id holds, API error holds and notifies, cap.
