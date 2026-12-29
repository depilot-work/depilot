# Depilot

[![mcptry](https://mcptry.com/badge/work.depilot/mcp)](https://mcptry.com/servers/work.depilot/mcp)

[Depilot](https://depilot.work) (formerly unisafe) is a self-custodial manager for Uniswap v4 liquidity on Ethereum, Base, Arbitrum and
Unichain. Each owner gets a smart-contract wallet that is itself one NFT and holds stablecoin or volatile LP positions. The owner can
authorise an operator, such as an AI agent, to allocate, recenter, claim fees and reinvest. An operator cannot withdraw, and the owner can
revoke it in one transaction. Market risk, slippage and impermanent loss remain.

## For AI agents

- **Hosted MCP server:** `https://depilot.work/mcp` (streamable HTTP, no API key), in the MCP Registry as `work.depilot/mcp`. Pool ranking by
  fee APR, LP position history and collected fees, move suggestions, strategies. Reads are free; creating a manager, the Watcher and the
  cloud executor are paid in USDC via x402. Source: [`insight/`](insight/).
- **Local operator MCP server:** [`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator) on npm, holds the operator key on your
  machine. Source and docs: [`mcp/`](mcp/).
- **Docs for agents:** https://depilot.work/agents · [llms.txt](https://depilot.work/llms.txt)

```bash
claude mcp add --transport http depilot https://depilot.work/mcp
```

### Uniswap v4 pool APR for agents

The `top_pools` tool ranks a chain's hookless Uniswap v4 pools by fee APR over the last 24 hours, for stablecoin or volatile pairs, on Ethereum,
Base, Arbitrum and Unichain. It is free and needs no API key, wallet or manager. The APR is past swap fees annualised: not a forecast, and not the
return of a position.

```bash
curl -s https://depilot.work/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"top_pools","arguments":{"chainId":8453,"kind":"stable","limit":5}}}'
```

The app is at https://app.depilot.work. Contracts: https://github.com/depilot-work/contracts.

## The app (this repository)

Stack: Next.js 16 (App Router, Turbopack) · React 19 · TypeScript · wagmi v2 · viem v2 · TanStack Query · Tailwind.
Full design and roadmap: [`docs/PLAN.md`](docs/PLAN.md).

## Prerequisites

- Node `>=24` (matches the Docker/CI `node:24.21.0-alpine` runtime; Node 20 is EOL since 2026-04-30)
- npm (pnpm via corepack is broken in some envs; npm is the supported path)
- The contracts repo checked out as a sibling: `../uniswap-smart-wallet` (for ABI sync)

## Setup

```bash
npm install
cp .env.example .env      # fill in RPC URLs + The Graph key (see "Environment")
npm run sync-abi          # vendor ABIs from ../uniswap-smart-wallet/out
```

`sync-abi` reads the contracts' Foundry `out/<C>.sol/<C>.json` and writes typed
`abi/<C>.ts` (`as const`) for: StableLPManager, StableLPFactory, UniLens, FeeRedeemer,
WalletPositionDescriptor. The generated `abi/` is committed, so the app builds without the
contracts repo — re-run only when the contracts change. Point it elsewhere with an arg:
`node scripts/sync-abi.mjs /path/to/contracts/out`.

## Environment

RPC URLs are **server-side only** (no `NEXT_PUBLIC_` prefix). The browser never sees them: it
talks to the same-origin proxy at `/api/rpc/<chainId>` (`src/app/api/rpc/[chainId]/route.ts`),
which forwards JSON-RPC to the upstream URL named per chain in `config/chains.ts`
(`RPC_ENV_BY_CHAIN_ID`). This keeps QuickNode/Chainstack secrets out of the client bundle.

| Env var | Chain |
|---|---|
| `MAINNET_RPC_URL` | Ethereum (1) |
| `UNICHAIN_RPC_URL` | Unichain (130) |
| `UNICHAIN_SEPOLIA_RPC_URL` | Unichain Sepolia (1301) |
| `ARBITRUM_RPC_URL` | Arbitrum (42161) |
| `BASE_RPC_URL` | Base (8453) |
| `THEGRAPH_API_KEY` | The Graph (V4 pool discovery; free 100k/mo) — server-only, not in the client bundle |
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | landing chain (default 1301) |

Resolve the RPC URLs from the contracts repo `.env` (foundry `[rpc_endpoints]`).

## Contract addresses

Infrastructure addresses (factory / lens / feeRedeemer / descriptor per chain) are **deploy
outputs**, not part of the contracts' `chain_params.json`. They live in
[`config/deployments.json`](config/deployments.json), keyed by chainId. A chain with no entry
(or zero factory/lens) is gated in the UI as "not deployed".

After deploying the stack (contracts repo: `script/DeployStableLP.s.sol` writes
`deployments/<chainId>.json`), run `npm run sync-deployments` to pull the latest addresses per
network into `config/deployments.json`. It merges field-by-field — refreshing the deploy outputs
while preserving the manually-set `stateView` (a Uniswap deployment) and any untouched chains.
Point it elsewhere with an arg: `node scripts/sync-deployments.mjs /path/to/contracts/deployments`.

## Develop

```bash
npm run dev          # http://localhost:3000
npm run typecheck    # tsc --noEmit
```

Without a filled `.env` and `deployments.json`, the UI renders but reads return "not deployed".

## Build

```bash
npm run build        # next build (production)
npm run start        # serve the production build
```

## Deploy

The app needs a Node runtime (it has a server-side RPC proxy route — it is **not** a static
export).

**Vercel (or any Next.js host):**
1. Import the repo; framework auto-detected as Next.js.
2. Set the env vars from the table above in project settings (RPC URLs as plain env, **not**
   public). `NEXT_PUBLIC_*` values are exposed to the browser by design.
3. Deploy. The `/api/rpc/[chainId]` route runs as a serverless/Node function.

**Self-host:**
```bash
npm ci
npm run build
npm run start        # PORT=3000 by default; put behind a reverse proxy
```
Provide the same env vars to the Node process.

## Layout

```
abi/                 vendored typed ABIs (generated)
config/              chains, deployments, subgraph endpoints
scripts/sync-abi.mjs ABI vendoring from the contracts repo
src/app/             App Router pages + /api/rpc proxy
src/hooks/           useManagers / useManagerInfo / usePortfolio / useTokenMetas
src/lib/             wagmi config, contracts, data fetchers, formatters
src/mode/            Retail <-> Advanced app-level toggle
docs/PLAN.md         full implementation plan
```
