# task_281 — deps: `ws` 8.23.1 / 7.5.14 against GHSA-37g9-w4hg-h9qr, otherwise audit-gate is red

## Symptom

2026-12-05: `node scripts/audit-gate.mjs` blocks 20 entries in `.` and `insight` on one new advisory,
**GHSA-37g9-w4hg-h9qr** (high): "ws: Memory exhaustion DoS via unbounded automatic pong responses",
`ws >=8.0.0 <8.23.0` and `>=7.0.0 <7.5.14`. Every package above `ws` (viem, wagmi connectors, appkit,
walletconnect, metamask sdk, socket.io/engine.io) is reported as well. The next pipeline would fail in
`test` and stop every deploy, the healer's included (see task_278).

## Cause

`ws` 8.21.0 is pinned **exactly** by `viem` (2.57.11 here) and as `~8.21.0` by `engine.io-client` 6.6.8 (latest).
`npm update` cannot move it. The only viem that pins a fixed `ws` is 2.58.10, published 2026-12-04; a fresh
minor of viem across the whole app is a bigger change than this advisory calls for.
`@walletconnect/jsonrpc-ws-connection` has `ws ^7.5.1` nested at 7.5.11.

## Done

- `package.json` overrides: `viem` → `{ ".": "$viem", "ws": "8.23.1" }`, `engine.io-client` → `{ "ws": "8.23.1" }`.
  Scoped, not a global `ws`, so the walletconnect 7.x branch keeps its major.
- `npm update ws` at the root: the nested 7.x copy 7.5.11 → **7.5.14** inside `^7.5.1`.
- `insight/` and `mcp/`: `overrides: { "ws": "8.23.1" }` (only `ws` 8 there).
- Lockfiles: `node_modules/ws` 8.21.0 → 8.23.1 in all three, plus the nested 7.5.14.
- `ACCEPTED` not touched. `audit-gate` → `непринятых high/critical нет в ., insight, mcp`, exit 0.

## Removing the overrides

When `viem` ≥ 2.58.10 and an `engine.io-client` that allows `ws` ≥ 8.23 are in the lockfile, drop the
`ws` entries from the overrides (keep `"viem": "$viem"`).
