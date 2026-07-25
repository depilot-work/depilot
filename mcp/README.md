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
cp mcp.config.example.json mcp.config.json    # set chainId + your manager addresses + policy limits
cp .env.example .env                          # set OPERATOR_PRIVATE_KEY + the chain's RPC URL
```

Leave `"execute": false` for first bring-up (propose/read only). Flip to `true` when ready to broadcast.

### 4. Connect to an MCP client

**Claude Code:**

```bash
claude mcp add lp-operator -- npx tsx /ABSOLUTE/PATH/repo/mcp/server.ts
```

**Codex / generic MCP config:**

```json
{
  "mcpServers": {
    "lp-operator": {
      "command": "npx",
      "args": ["tsx", "/ABSOLUTE/PATH/repo/mcp/server.ts"],
      "env": {
        "OPERATOR_PRIVATE_KEY": "0x...",
        "UNICHAIN_RPC_URL": "https://...",
        "MCP_CONFIG": "/ABSOLUTE/PATH/repo/mcp/mcp.config.json"
      }
    }
  }
}
```

Then just talk to the agent: *"Show my positions on Unichain and recenter the one that drifted out of
range."* The agent calls `get_portfolio` → `propose_recenter` (shows the simulated plan) → after you
confirm → `execute_recenter`.

## Tools

| Tool | Guard | What it does |
|---|---|---|
| `get_status` | read | Chain, operator address, execute flag, per-manager authorization |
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

- One chain per server instance (`chainId` in config); run several instances for several chains.
- Sizing needs a `StateView` address for the chain (see `config/deployments.json`); Unichain Sepolia
  (`1301`) currently has none, so use a chain where `stateView` is set.
- USD notional caps are not enforced yet — amount caps are per-token base units. Whitelist + rate limit
  + mandatory simulate are the active guards.
