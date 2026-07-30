# Tool reference

Every amount is a **raw base-unit decimal string** (`"1000000"` = 1 USDC). Read `decimals` from
`get_manager_config` before sizing anything. Every result is JSON; bigints come back as decimal strings.

All chain-scoped tools take `chainId`. `execute_*` does **not** — the intent carries its own chain.
Except `get_pool_price`, every tool that takes a `manager` refuses one that isn't whitelisted for that
chain (`reason: "manager_not_whitelisted"`).

## Status

**`get_status`** — no params. Config path, `operator`, `walletSource`, `policy`, `intentTtlBlocks`,
`frontend`, and `chains: [{ chainId, name, execute, managers: [{ manager, label, type, authorized }],
balance: { wei, eth, symbol, gasPrice, estimatedOps } }]`.
Two traps: when the server is unconfigured it returns `{ configured: false, next: [...] }` and **only
three tools exist at all** (see [setup.md](setup.md)); when there is no wallet, `chains` degrades to a
bare array of chain-id numbers, so don't index into it blindly.

**`list_chains`** — no params → `[{ chainId, execute, rpcHost, rpcError?, managers }]`. Only the RPC
**host** is ever returned; the URL holds the human's provider key and stays server-side.

## Reads

| Tool | Params | Returns |
|---|---|---|
| `get_portfolio` | `chainId`, `manager` | Every open position with amounts, fees, ticks, `sqrtPriceX96` |
| `get_manager_config` | `chainId`, `manager` | `owner`, `protocolFeeBps`, `treasury`, `oracleType` (3000 = Stable, 3001 = Volatile), `priceOracle`, `name`, `managed: [{ currency, decimals, symbol, idle }]`, `pools` |
| `list_positions` | `chainId`, `manager` | Compact salt-keyed list — the salts are the inputs to recenter / claim / reinvest |
| `get_pool_price` | `chainId`, `currency0`, `currency1`, `fee`, `tickSpacing`, `hooks?` | `{ poolId, hasSource, sqrtPriceX96, tick, lpFee }`. `hasSource: false` means the chain has no `StateView` — allocate cannot size `minLiquidity` there |
| `oracle_status` | `chainId`, `manager` | `{ oracle, wired, maxDeviationBps }` — call this **before** any pre-swap |
| `list_operators` | `chainId`, `manager` | The manager's operator set, plus `operator` = this server's own address |

## Propose (build + simulate, never broadcasts)

All four return: `intentId`, `op`, `manager`, `managerType`, `functionName`, `estimatedGas`,
`createdBlock`, `ttlBlocks`, `executeEnabled`, a decoded `plan`, `spendByToken`, and a `next` line.
Show the human the `plan` before executing.

**`propose_allocate`** — `chainId`, `manager`, `legs[]` (1…`maxLegsPerCall`, default max 8),
`from?: { stable, amount }` (Stable only → `allocateFrom`; on Volatile it is refused with
`no_allocate_from`).

Each leg:

| Field | Required | Default |
|---|---|---|
| `currency0`, `currency1`, `fee`, `tickSpacing` | yes | — |
| `hooks` | no | zero address |
| `tickLower`, `tickUpper` | no | a band of ±`tickSpacing * 100` around the spacing-snapped live tick |
| `amount0Desired`, `amount1Desired` | yes | — (raw base units, strings) |
| `slippageBps` | no | `policy.defaultSlippageBps` (50) |
| `salt` | no | Volatile only — override the deterministic range salt to open a second position at the same range |
| `preSwap` | no | `{ zeroForOne, swapAmountIn }` — goes through the oracle guard |

**`propose_recenter`** (Volatile only) — `chainId`, `manager`, `salt`, `newTickLower?`, `newTickUpper?`,
`slippageBps?`, `autoBalance?`, `preSwap?`. Pass **both** ticks or neither: supplying just one silently
falls back to auto-centering on the live price at the current width.

**`propose_claim_fees`** — `chainId`, `manager`, `salt`. No swap, no oracle needed.

**`propose_reinvest`** (Stable only) — `chainId`, `manager`, `salt`, `slippageBps?`.

`spendByToken` and therefore `policy.maxAmountPerTx` only ever populate for **allocate** (LP deposit plus
any pre-swap input). Recenter, claim and reinvest report an empty map — the cap cannot bite there.

## Execute

`execute_allocate` / `execute_recenter` / `execute_claim_fees` / `execute_reinvest` — a single param,
`intentId`. Re-simulates at the current block, re-checks the manager whitelist, chain, amount caps and
rate limit, then broadcasts.

Returns `{ chainId, op, manager, txHash, status, blockNumber, gasUsed, events }`. `status: "reverted"`
means it landed and failed; `status: "pending"` means the receipt didn't arrive within 120 s — report the
`txHash` and check the explorer rather than re-broadcasting.

An intent dies on: execution, TTL expiry, `use_wallet`, or a server restart/reconnect. It is single-use
and process-local.

## Wallet

`get_wallet`, `list_wallets`, `generate_wallet`, `import_wallet`, `use_wallet` — see
[wallet.md](wallet.md). One trap worth knowing here: `get_wallet` accepts a `chainId` and ignores it; it
always reports every chain.

## Setup

`setup_from_manager_url`, `setup_write_config` — see [setup.md](setup.md).
