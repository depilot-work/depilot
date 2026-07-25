# lp-operator-mcp

A local **MCP (Model Context Protocol) server** that lets an LLM agent (Claude Code, Codex, or any MCP
client) act as the **operator** of your Uniswap v4 LP managers (`StableLPManager` / `VolatileLPManager`).
The agent reads your portfolio and proposes/executes `allocate` · `recenter` · `claimFees` · `reinvest`
through named tools — it never sees your private key.

## Why this is safe

The trust boundary is the **contract**, not this server:

- An operator (`setOperator(addr,true)`) can only `allocate` / `allocateFrom` / `reinvest` / `claimFees` /
  `recenter`. It **cannot** withdraw funds, change the price oracle, or add/remove operators.
- Operator swaps **fail-closed** behind the `ChainlinkPriceOracle` guard (`OperatorSwapGuardRequired`
  if no oracle is wired, `PriceOutOfBounds` outside `maxDeviationBps`).
- Revoke everything with one owner transaction: `setOperator(addr,false)`.

On top of that, the server adds a **default-deny policy guard** (manager whitelist, per-token amount caps,
a rolling ops/hour rate limit) and **requires an on-chain simulation** before every broadcast.

## How it fits together

```
LLM agent  ──stdio(MCP)──►  lp-operator-mcp  ──viem──►  RPC ──►  StableLPManager / VolatileLPManager
  (chat)                    (holds operator key,
                             reuses ../src planner + ABIs)
```

The server reuses the frontend's own code — `src/lib/planner/*` (calldata + liquidity math), `abi/*`,
`config/deployments.json`, `src/lib/contracts.ts`, `src/lib/data/operators.ts`, `src/lib/errors.ts` — so
the transactions it builds are identical to what the UI sends via wagmi. No logic is duplicated.

## Setup

### 1. One-time on-chain (via the stablelp-ui app → manager → Operators / Oracle)

- `setOperator(<operator address>, true)` — authorize this server's wallet.
- `setPriceOracle(<oracle>)` — wire the operator-swap guard (the oracle address per chain is in
  `config/deployments.json`).

### 2. Install dependencies (at the repo ROOT)

The reused planner modules resolve `viem` from the repo-root `node_modules`, so install there:

```bash
# from the repo root
npm install                                   # frontend deps incl. viem
npm install --no-save @modelcontextprotocol/sdk@^1.29 zod@^4 tsx@^4   # server-only deps
```

### 3. Configure

```bash
cd mcp
cp mcp.config.example.json mcp.config.json    # chainId + manager addresses + policy limits + wallet
cp .env.example .env                          # keystore password (or legacy key) + the chain's RPC URL
chmod 600 mcp.config.json .env
```

Leave `"execute": false` for first bring-up (propose/read only). Flip to `true` when ready to broadcast.

Node **20+ is required** (`tsx` uses `Array.toReversed`; on Node 18 the server dies at startup).

### 4. Create the operator wallet

The server signs with an **encrypted keystore** (Web3 Secret Storage v3) in `mcp/keystore/`, unlocked
with the password from `wallet` in the config. Nothing in the repo, and nothing in the agent's context,
ever contains the private key.

```jsonc
// mcp.config.json
"wallet": {
  "dir": "./keystore",          // gitignored; relative paths resolve against mcp/
  "active": "op-0xabc….json",   // optional — only needed when the dir holds several keystores
  "password": "…",              // or OPERATOR_KEYSTORE_PASSWORD / "passwordFile": "/abs/path"
  "scrypt": { "n": 262144 }     // geth-standard cost; 8192 is faster but weaker
}
```

Password precedence: **`OPERATOR_KEYSTORE_PASSWORD` → `wallet.passwordFile` → `wallet.password`.**
The inline form is convenient and the server accepts it, but the password then lives on disk next to
the keystore — the server prints a warning and you should `chmod 600` both files. An **empty** env var
counts as unset, so a stray `OPERATOR_KEYSTORE_PASSWORD=` cannot lock you out of a real keystore.

`"password": ""` is supported and means **no passphrase**: still a valid v3 file (`cast --password ""`
opens it), but the key is recoverable by anyone who can read it, so the file mode (0600, enforced on
write) is the entire defence — the same exposure as a plaintext key, minus the accidental shoulder-surf.
The server warns about it at every startup.

With the wallet section in place, start the server once and ask the agent to create a wallet:

| Goal | Tool call |
|---|---|
| brand-new operator wallet | `generate_wallet({ label: "arb-ops", activate: true })` |
| adopt an existing keystore (e.g. from `cast wallet import`) | `import_wallet({ keystorePath: "/abs/UTC--…", password: "<its own password>", activate: true })` |
| migrate off a legacy plaintext `OPERATOR_PRIVATE_KEY` | `import_wallet({ fromEnv: true, activate: true })` |

Then, from the **owner** wallet (stablelp-ui → manager → Operators):

1. `setOperator(<new address>, true)`
2. send the address some native token for gas (`get_wallet` reports `estimatedOps` — how many ~400k-gas
   operations the balance covers)

`use_wallet({ address })` switches wallets later **without a restart**: the signer is rebuilt, pending
intents are dropped (they were simulated from the old operator), authorization is re-checked, and the
choice is remembered in `<wallet.dir>/active.state`. To rotate a key: `generate_wallet` →
`setOperator(new,true)` → fund → `use_wallet` → verify one operation → `setOperator(old,false)`.

Resolution order at startup: `<wallet.dir>/active.state` → `wallet.active` → the only keystore in `dir` →
`OPERATOR_PRIVATE_KEY` (legacy env fallback, still fully supported) → a startup error.

Sanity-check the keystore layer any time with `npm run selftest` (official spec vectors + a
generate/unlock round-trip). Files are geth-compatible:
`cast wallet address --keystore mcp/keystore/op-0x….json` prints the same address.

### 5. Connect to an MCP client — one server per chain

A process serves exactly **one chain**, so run one instance per chain: a config file each, one launcher
that takes the chain as an argument, and one registration each. Tool names are identical across
instances; the client namespaces them (`mcp__lp-operator-arb__get_status`), so name servers after chains.

**Where the RPC comes from:** `rpcUrl` in the config if present, otherwise the chain's env var from
`config/chains.ts` — 1 `MAINNET_RPC_URL`, 130 `UNICHAIN_RPC_URL`, 1301 `UNICHAIN_SEPOLIA_RPC_URL`,
8453 `BASE_RPC_URL`, 42161 `ARBITRUM_RPC_URL`. The launcher below exports all of them from
`stablelp-ui/.env`; each server takes the one matching its `chainId`. (The UI's `/api/rpc/<id>` proxy is
browser-only and useless here.)

```bash
# ~/.claude/lp-operator-launch.sh <chain>     (chmod 700)
#!/usr/bin/env bash
set -euo pipefail
chain="${1:?usage: lp-operator-launch.sh <chain>}"
export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"   # Node 20+ for tsx
cd /ABSOLUTE/PATH/repo/mcp
export MCP_CONFIG="$PWD/mcp.config.$chain.json"
set -a; . <(grep -E '^[A-Z0-9_]+_RPC_URL=' ../.env); set +a
exec ./node_modules/.bin/tsx --tsconfig ./tsconfig.json server.ts
```

No key and no password in the launcher: the keystore + `wallet` config cover both.

**Claude Code** — note that servers are registered **per project scope**, so run this from the directory
you actually work in, or the server won't show up there:

```bash
claude mcp add lp-operator-arb -- bash ~/.claude/lp-operator-launch.sh arbitrum
claude mcp add lp-operator-eth -- bash ~/.claude/lp-operator-launch.sh mainnet
claude mcp list                      # ✔ Connected for each
```

In-session, `/mcp` lists the servers and reconnects one after you edit the code or a config (no client
restart). Startup diagnostics go to stderr — chain, operator, key source, per-manager
`authorized=true|false`.

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.lp-operator-arb]
command = "bash"
args = ["/ABSOLUTE/PATH/lp-operator-launch.sh", "arbitrum"]

[mcp_servers.lp-operator-eth]
command = "bash"
args = ["/ABSOLUTE/PATH/lp-operator-launch.sh", "mainnet"]
```

**Any other MCP client** (generic JSON form):

```json
{
  "mcpServers": {
    "lp-operator-arb": {
      "command": "bash",
      "args": ["/ABSOLUTE/PATH/lp-operator-launch.sh", "arbitrum"]
    }
  }
}
```

**Across chains:** the operator is the same EOA everywhere, so sharing `wallet.dir` is intended — but
each chain needs its own `setOperator(op,true)`, its own gas, and its own oracle + feeds.
`<wallet.dir>/active.state` is shared, so a `use_wallet` in one instance changes which keystore the
others load on their next start (running signers are untouched); give each config its own `dir` if you
want per-chain wallets. `policy`, the rate limiter, the intent store and `execute` are per process —
independent budgets, and an `intentId` from one server means nothing to another.

Then just talk to the agent: *"Show my positions on Unichain and recenter the one that drifted out of
range."* The agent calls `get_portfolio` → `propose_recenter` (shows the simulated plan) → after you
confirm → `execute_recenter`.

### 6. Install the agent skill (recommended)

`mcp/skill/SKILL.md` is the operating manual for the agent itself: read-before-write order, raw base
units, intent TTL, oracle-failure diagnosis, and the wallet rules (never accept a private key in chat,
never switch wallets unasked). It is versioned with the server, so install it by symlink:

```bash
mkdir -p ~/.claude/skills ~/.codex/skills
ln -sfn /ABSOLUTE/PATH/repo/mcp/skill ~/.claude/skills/lp-operator
ln -sfn /ABSOLUTE/PATH/repo/mcp/skill ~/.codex/skills/lp-operator
```

## Tools

| Tool | Guard | What it does |
|---|---|---|
| `get_status` | read | Chain, operator address + key source, gas balance, execute flag, per-manager authorization |
| `get_wallet` | read | Active wallet: address, source, native balance, gas price, affordable ops |
| `list_wallets` | read | Keystores in `wallet.dir` (addresses read from the files, nothing decrypted) |
| `generate_wallet` | wallet | New encrypted keystore; returns the **address only**, never the key |
| `import_wallet` | wallet | Adopt a v3 keystore (path/JSON) or migrate `OPERATOR_PRIVATE_KEY` (`fromEnv`) |
| `use_wallet` | wallet | Hot-swap the signer: rebuild, drop pending intents, re-check authorization |
| `get_portfolio` | read | All open positions (UniLens.positions) |
| `get_manager_config` | read | Owner/fee/treasury, managed stables (decimals+idle), pools+prices |
| `list_positions` | read | Compact salt-keyed list (inputs for recenter/claim/reinvest) |
| `get_pool_price` | read | Live sqrtPriceX96 + tick (StateView.getSlot0) |
| `oracle_status` | read | Wired oracle + maxDeviationBps (pre-swap pre-check) |
| `list_operators` | read | Current operator set |
| `propose_allocate` | build+sim | Size legs, simulate `allocate`/`allocateFrom`, return plan + intentId |
| `propose_recenter` | build+sim | Volatile-only; simulate `recenter`, return plan + intentId |
| `propose_claim_fees` | build+sim | Simulate `claimFees(salt)` |
| `propose_reinvest` | build+sim | Stable-only; simulate `reinvest(leg)` |
| `execute_<op>(intentId)` | policy+resim | Re-simulate at current block, enforce limits, broadcast |

**Amounts are raw base units** (string integers) — read decimals from `get_manager_config`.
A proposed intent expires after `intentTtlBlocks` blocks; execute re-simulates before broadcasting.

## Notes / limits (v1)

- **Keystore crypto** lives in `wallet.ts` and uses `ox/Keystore` (ox ships inside viem — zero new
  dependencies, one copy of the `@noble/*` primitives). Only the **synchronous** API is used:
  `toKeyAsync`/`scryptAsync` in ox 0.14.x ignore the keystore's `r`/`p` and reject geth-standard files
  as "corrupt keystore". Generated keystores always use `r=8, p=1`; unlocking costs ~1.5 s of CPU at
  `n=262144` (boot and explicit wallet tools only, never a hot path).
- One chain per server instance (`chainId` in config); run several instances for several chains.
- Sizing needs a `StateView` address for the chain (see `config/deployments.json`); Unichain Sepolia
  (`1301`) currently has none, so use a chain where `stateView` is set.
- USD notional caps are not enforced yet — amount caps are per-token base units. Whitelist + rate limit
  + mandatory simulate are the active guards.
