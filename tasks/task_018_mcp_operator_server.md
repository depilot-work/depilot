# task_018 — Local MCP operator server for LP positions (`lp-operator-mcp`)

Goal: let a local LLM agent (Claude Code / Codex / any MCP client) act as the **operator** of the user's
`StableLPManager` / `VolatileLPManager` positions — read the portfolio and propose/execute
`allocate` · `recenter` · `claimFees` · `reinvest` through named MCP tools, autonomously signing with a
dedicated operator key.

## Why "малой кровью" (low effort, high leverage)

The foundation already existed; only the server process was missing:

- **Trust boundary is the contract, not the server.** `setOperator(addr,true)` grants only
  allocate/recenter/claim/reinvest — no withdraw, no oracle/operator changes. Operator swaps fail-closed
  behind `ChainlinkPriceOracle`. Revoke = one tx `setOperator(addr,false)`.
- **Calldata + liquidity math already ported to TS/viem** in `src/lib/planner/*` — pure functions whose
  only runtime import is `viem` (the `@/lib/types` imports are `import type`, erased at load), so they run
  headless unchanged.
- ABIs, addresses, portfolio/oracle/operator reads, and custom-error decoding already existed.

So this task adds a headless **stdio MCP server (TS/viem)** that imports the frontend's planner/ABIs/reads
live and exposes them as tools — no logic duplicated.

## What was added — `mcp/` (new top-level dir)

| File | Purpose |
|---|---|
| `mcp/server.ts` | MCP bootstrap (`@modelcontextprotocol/sdk`, stdio). Registers all tools with zod schemas; startup operator-auth check to stderr. |
| `mcp/config.ts` | Load + zod-validate `mcp.config.json`; resolve real RPC (env `RPC_ENV_BY_CHAIN_ID`, not the browser `/api/rpc` proxy). |
| `mcp/signer.ts` | Operator key from `OPERATOR_PRIVATE_KEY` (in-memory, `nonceManager`); `operators(addr)` auth pre-check. |
| `mcp/chain.ts` | viem public+wallet clients; reuse `CHAIN_BY_ID` but override RPC. |
| `mcp/reads.ts` | `Reader`: portfolio / managerConfig / listPositions / poolPrice / oracleStatus / operators (plain viem, mirrors the hooks). |
| `mcp/write.ts` | `Writer`: propose_* build args via imported planner → simulate (decode custom errors) → store intent; execute re-simulates + broadcasts + decodes events. |
| `mcp/policy.ts` | Default-deny guard: manager whitelist, per-token base-unit caps, ops/hour rate limit, execute switch. |
| `mcp/intents.ts` | Intent store + `intentId = keccak256(abi.encode(chainId, manager, calldata, block))` with TTL. |
| `mcp/json.ts` | bigint-safe JSON + MCP `ok`/`fail` envelopes. |
| `mcp/mcp.config.example.json`, `mcp/.env.example`, `mcp/README.md`, `mcp/package.json`, `mcp/tsconfig.json` | Config templates, docs, project files. |

## Reused (imported, not copied)

`src/lib/planner/{allocate,volatileAllocate,recenter}.ts` (calldata/sizing), `abi/index.ts`,
`config/{deployments.json,chains.ts,stablecoins.ts}`, `src/lib/contracts.ts`, `src/lib/data/operators.ts`
(`fetchOperators`, structural client), `src/lib/data/pools.ts` (`rangeAroundTick`), `src/lib/errors.ts`
(`friendlyError`), `src/lib/abi/stateView.ts`.

## Tools

Reads (no guard): `get_status`, `get_portfolio`, `get_manager_config`, `list_positions`,
`get_pool_price`, `oracle_status`, `list_operators`.
Writes: `propose_allocate` / `propose_recenter` (volatile) / `propose_claim_fees` /
`propose_reinvest` (stable) → each simulates and returns a decoded plan + `intentId`;
`execute_<op>(intentId)` re-simulates at the current block, enforces policy, and broadcasts.

## Key decisions

- **Autonomous signing** — server holds a dedicated low-value operator key (contract bounds the role, so
  no keystore/HITL needed for v1). Keystore requires an interactive password, impossible over stdio.
- **Nested `mcp/` dir**, not a workspace (repo is a flat Next app). Deps installed at repo ROOT so the
  planner (resolving `viem` upward from `src/`) and the server share one resolution root. tsconfig path
  aliases (`@/`, `@abi/`, `@config/`) resolved by tsx at runtime.
- **Raw base-unit amounts** (string) in tool args — decimals come from `get_manager_config`.
- **execute defaults off** (`"execute": false`) for safe bring-up.

## Verification

- Module graph loads under tsx with aliases resolved; config zod-validation rejects bad input.
- Anvil-fork of a StateView-enabled chain (Base/Unichain): `get_portfolio` → `propose_allocate`
  (plan+intentId) → `execute_allocate` → position appears; same for recenter (volatile) / claim_fees.
- Guard negatives: no oracle ⇒ pre-swap propose returns `OperatorSwapGuardRequired`; amount over cap ⇒
  structured `amount_exceeds_cap` (pre-gas); wrong-type op (recenter on stable) ⇒ `recenter_volatile_only`.
- Existing planner vitest suites stay green (`npm run test:run`) — they are imported, not modified.

Files: `mcp/*` (new); `.gitignore` (+ `mcp/.env`, `mcp/mcp.config.json`).
