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
| `get_portfolio` | `chainId`, `manager` | Every open position with amounts, **uncollected** fees, ticks, `sqrtPriceX96` |
| `get_manager_config` | `chainId`, `manager` | `owner`, `protocolFeeBps`, `treasury`, `oracleType` (3000 = Stable, 3001 = Volatile), `priceOracle`, `name`, `managed: [{ currency, decimals, symbol, idle }]`, `pools` |
| `list_positions` | `chainId`, `manager` | Compact salt-keyed list — the salts are the inputs to recenter / claim / reinvest |
| `get_position_history` | `chainId`, `manager`, `salt?` | `{ source, positions: [{ salt, poolId, openedAt, entryAmount0/1, lifetimeFees0/1, events }] }` — the opening basket, fees **earned to date**, and a timeline of `open` / `fees` / `reinvest` / `recenter` |
| `get_pool_price` | `chainId`, `currency0`, `currency1`, `fee`, `tickSpacing`, `hooks?` | `{ poolId, hasSource, sqrtPriceX96, tick, lpFee }`. `hasSource: false` means the chain has no `StateView` — allocate cannot size `minLiquidity` there |
| `oracle_status` | `chainId`, `manager` | `{ oracle, wired, maxDeviationBps }` — call this **before** any pre-swap |
| `list_operators` | `chainId`, `manager` | The manager's operator set, plus `operator` = this server's own address, and `truncated` + `warning` when the scan was incomplete. **The one expensive read** — see Cost below |

### `list_operators` can be wrong in one direction — check `truncated`

The set is folded from `OperatorSet` logs, last write wins, and the scanner skips a span it cannot read
rather than failing outright. A skipped span that held `OperatorSet(op, false)` leaves the earlier
`true` as the last word, so a **revoked operator is listed as active**. That happens exactly when a
provider is rate-limiting the scan — which, for this call, is common.

When `truncated: true` comes back: say so, do not act on the list, and retry later or with a lower
`RPC_BUDGET_RPS`. Never report "X is an operator" from a truncated read.

### Two fee numbers, and the one people actually ask about

`fees0`/`fees1` from `get_portfolio` and `list_positions` are **uncollected** fees: what the position
holds right now, claimable. Every `claim_fees`, `reinvest` and `recenter` resets them to zero.

`lifetimeFees0`/`lifetimeFees1` from `get_position_history` are what the position has **earned since it
opened**, across every collection.

So "how much has this position made?" is `get_position_history`, always. Answering from `fees0` is wrong
by everything ever collected — on a manager that compounds weekly that is almost the entire number. The
same applies to any APR: `openedAt` plus `lifetimeFees*` is the honest input.

`get_position_history` also gives what the position was opened with (`entryAmount0/1`), which nothing
on-chain exposes either. **Absent `entryAmount0/1` means unknown, not zero** — do not compute a return
against a missing basket.

Read `source` in the reply. `"oracle"` is the index, and one request covers the whole manager. `"chain"`
means the index could not answer and the server fell back to a log scan: that path needs a `salt`,
carries `fallbackReason`, and may set `truncated: true` — which means history is missing and the numbers
are floors, not totals.

### Cost

Every read above is one or two contract calls, with two exceptions:

* `list_operators` walks `OperatorSet` logs from the factory's deployment block — measured at **102
  requests, 35 of them answered HTTP 429**. For "is my wallet authorized", use `get_status`, which
  reports `authorized` per manager from a single call. Reach for `list_operators` only when the human
  asks who the operators are.
* `get_position_history` on the `"chain"` fallback is the same kind of scan. On the `"oracle"` path it
  is a single HTTP request.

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
