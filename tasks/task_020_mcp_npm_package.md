# task_020 — ship the MCP operator server as an npm package (`@envelop/mcp-lp`, CLI `envelop-mcp-lp`)

Goal: make the server installable **outside this repository** (`npx -y @envelop/mcp-lp`), serving **all
configured chains from one process and one config**, with nothing user-specific baked into the artifact —
and publish it from GitLab CI into the project's npm Package Registry.

## Why

`task_018`/`task_019` shipped the server inside `stablelp-ui`, importing the frontend's planner live. That
is right for development and impossible for distribution: installing it meant cloning the repo and running
`npm ci` at the root — **1.4G** of node_modules (mostly Next/React) plus 38M in `mcp/`. Measured
alternatives decided the design:

| | artifact | what the user installs |
|---|---|---|
| bundle, deps external | 173 KB | ~85M (viem 53M + ox 12M + zod 6.4M + SDK 6M) |
| **bundle, everything inlined** | **1.9 MB, one file** | **nothing — zero dependencies** (1.2 MB tarball) |

So the planner stays where it is and esbuild compiles it in: **no separate core repo, no monorepo, no
frontend refactor**. A "thin server fetching calldata over HTTP from the Next.js app" was rejected — it
would not solve distribution while putting a remote service in the signing path (the swap guard tolerates
up to `maxDeviationBps`, 100 bps on the live Arbitrum oracle, and a local simulation proves "does not
revert", not "is a good trade"), breaking offline/fork runs and introducing silent version skew.

## What changed

| File | Purpose |
|---|---|
| `mcp/build.mjs` **(new)** | esbuild → `dist/server.mjs` (ESM, node20, shebang, sourcemap, `--legal-comments=external`, no minify) + a **secret scan** of the artifact that fails the build |
| `mcp/package.json` | `@envelop/mcp-lp` (version tracks the web app: **0.3.0**), `bin: envelop-mcp-lp`, `files` allowlist, exact-pinned devDeps, viem/ox as *optional peers* (built from the repo root, never installed twice) |
| `mcp/ci-publish.sh` **(new)** | tag↔version gate, typecheck+selftest+build, `.npmrc` from `CI_JOB_TOKEN`, `npm publish` |
| `.gitlab-ci.yml` | `mcp-typecheck` now also builds (artifact `mcp/dist/`); new `mcp-publish` on `mcp-v*` tags |
| `mcp/config.ts` | **multi-chain schema** (`chains: { <id>: { rpcUrl/rpcUrlEnv, execute, managers, addresses? } }`), config discovery (`$MCP_CONFIG` → `--config` → `./envelop-mcp-lp.json` → XDG), paths resolved against the config's dir, legacy flat config folded in |
| `mcp/runtime.ts` **(new)** | one `Runtime`: lazy per-chain `{clients, reader, writer, policy, authStatus}`, shared wallet, cross-chain hot swap, per-chain status |
| `mcp/addresses.ts` **(new)** | baked `deployments.json` (lens/stateView/impls/fromBlock) + optional per-chain override |
| `mcp/setup.ts` **(new)** | `parseManagerUrl` (chain + manager + app origin from one link), on-chain `probeManager` (type via `UniLens.managerConfig().oracleType`, EIP-1167 impl fallback), config merge/write, `redactRpcUrls` |
| `mcp/server.ts` | `chainId` on every chain tool, `list_chains`, aggregate `get_status`, `setup_*`, **unconfigured mode**, wallet tools that work before a wallet exists |
| `mcp/wallet.ts` | default dir `~/.foundry/keystores` (else XDG), keystores detected by CONTENT (Foundry files have no extension), `envelop-mcp-lp-` prefix ⇒ `managed: true`, state file inside the dir |
| `mcp/ticks.ts` **(new)** | 4-line `rangeAroundTick` copy so the bundle stops pulling the subgraph/discovery module |
| `mcp/reads.ts`, `write.ts`, `policy.ts`, `chain.ts`, `signer.ts` | per-chain config type, injected addresses, `nativeSymbol`, keystore→env fallback that explains itself |
| `mcp/README.md`, `mcp/skill/SKILL.md`, `mcp/envelop-mcp-lp.example.json`, `mcp/.env.example` | install/setup docs for a stranger; skill gains a "first run" section: **ask the human** for the manager link, the RPC URL and whether to allow `execute` |

## Design decisions

- **Baked vs asked.** ABIs, planner, chain metadata and `config/deployments.json` are baked (not secrets,
  and they save the user from typing lens/StateView addresses). RPC URLs, manager addresses, keystore and
  password come from the user only. `build.mjs` refuses to ship an artifact containing a provider key in a
  URL or an assigned secret; bare 32-byte hex is deliberately not flagged (secp256k1 constants).
- **One process, all chains.** Every chain tool takes `chainId`; `execute` and the rate limiter are
  per chain; the intent store is shared but `intentId` already binds a chain, so `execute_*` needs no
  `chainId`. Chain runtimes initialize lazily, so one bad RPC cannot block the others.
- **Unconfigured mode.** With no config the server exposes only `get_status` + `setup_*` instead of
  crash-looping, and `setup_from_manager_url` verifies on-chain before anything is written. RPC URLs are
  redacted in tool results (they land in transcripts) but written in full to the 0600 config.
- **Foundry keystore dir by default**, so `cast wallet ls` and this server share wallets — with a managed
  prefix so a stranger's `deployer` key is listed but never activated.

## Verification

- `npm run typecheck`, `npm run selftest` (6/6), `npm run build` (1.89 MB, secret scan clean, no
  `gateway.thegraph.com` left in the bundle); root `lint` + `typecheck` + `test:run` unaffected.
- **calldata parity** on a frozen anvil fork of Arbitrum: `propose_claim_fees` from source (tsx) and from
  `dist/server.mjs` returned the same `intentId` `0xbdc42ce3…4943`, block, gas and plan — identical
  calldata byte-for-byte.
- **clean install**: `npm pack` → 7 files, 1.2 MB, no `.env`/config/keystore inside; installed into an
  empty dir with only Node 20 (1 package, zero deps) and reproduced the same proposal.
- **fresh-machine bootstrap** (temp `$HOME`, no config): setup mode → `setup_from_manager_url` on the live
  Arbitrum manager → `type: volatile`, owner `0xB729…`, oracle wired, `detectedVia: lens.oracleType` →
  `setup_write_config` → restart → 23 tools, `configured: true`, clear `walletError` until a wallet exists.
- **multi-chain live**: one config with 42161 + 1 → both in `get_status`; Arbitrum `authorized: true`,
  balance/`estimatedOps` correct; an Arbitrum manager asked for on chain 1 is refused as not whitelisted.
- **legacy config** (flat `chainId`/`managers`) still boots and folds into `chains`.
