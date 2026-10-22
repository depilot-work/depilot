# task_191 — pool page reads price, tick and liquidity from the chain (v4 StateView)

Stacked on task_189 (The Graph in reserve, the Uniswap gateway first).

## Symptom
After task_189 the pool page `/pool/[chainId]/[poolId]` is built from the gateway's per-pool record.
That record has no **Price**, **Current tick** or **Liquidity**. Before, those three came from The
Graph, which has answered "payment required" since 2026-10-22. So the gateway card showed none of
them, and the reserve card showed them only when the subgraph answered, which it no longer does.

On Unichain Sepolia (1301) the page knew nothing at all: no gateway, no subgraph. It said
"Pool not found." about pools that exist.

## Evidence
- `src/lib/abi/stateView.ts` (`getSlot0`, `getLiquidity`) is already read in the browser by
  `hooks/usePoolsLiquidity.ts` for allocate. StateView addresses are in `config/deployments.json` for
  1, 130, 8453 and 42161.
- 1301 had `stateView: 0x000…0`. The Uniswap v4 StateView on Unichain Sepolia is
  `0xc199f1072a74d4e905aba1a84d9a45e2546b6222`. Checked 2026-10-22:
  - its code contains `PUSH4 c815641c` (`getSlot0`), `fa6793d5` (`getLiquidity`) and `dc4c90d3`;
  - `poolManager()` returns `0x00b036b58a818b1bc34d502d3fe730db729e62ac`, the PoolManager already in
    our 1301 entry;
  - ETH/USDC 500/10 (`0x8ebf…c565`) answers tick −193369.
- The gateway's `v4Pool` record has `txCount` and `createdAtTimestamp` (task_189). Tx count and Created
  therefore stay on the page; no field had to be dropped for lack of a source.

## Fix
- `src/lib/data/poolState.ts` (new, client-safe):
  - `readPoolState(reader, stateView, poolId)` → `{ sqrtPriceX96, tick, lpFee, liquidity }`. Returns
    null for an uninitialised pool (StateView answers zeroes) or a non-V4 id. Throws on an RPC failure;
  - `priceFromSqrt(sqrt, d0, d1)`: token1 per token0, decimal-adjusted. Undefined without decimals;
  - `fmtPrice`;
  - `toWireState` / `fromWireState`: `unstable_cache` cannot store a bigint (task_074).
- `src/lib/server/poolStateRpc.ts` (new): `loadPoolStateRpc` uses a viem client on the server's RPC env
  (4 s, like `managerMeta.ts`). `canReadPoolState` = a StateView and an RPC URL exist.
- `config/deployments.json`: 1301 `stateView` filled in. `sync-deployments` keeps manual `stateView`
  values. This also turns on `usePoolsLiquidity` on 1301.
- `src/lib/data/poolView.ts`:
  - optional dep `loadPoolState`, started first and awaited last, so it runs alongside the gateway;
  - the view carries `state` / `stateError`;
  - `chainOnlyCopy(...)` is the text under a card that only the chain could fill.
- Pool page:
  - the gateway card gains **Price** (`2,413.45 USDC/ETH`, from slot0 with the gateway's decimals),
    **Current tick** and **Liquidity** (active liquidity, `getLiquidity`);
  - TVL, Fee APR · 24h, Volume 24h and Fees 24h stay from the gateway;
  - the reserve card prefers the chain's price, tick and liquidity over the index's, which can be
    behind (task_121);
  - new `ChainOnlyPoolCard`, for a pool that no analytics source knows but the chain does (1301). It
    shows current tick, liquidity, LP fee and the raw price, labelled "token1/token0, base units". The
    tokens cannot be read back from a poolId, so a decimal-adjusted price cannot be computed. Under it:
    "Uniswap's pool analytics does not cover this network, and the backup index (The Graph) is off, so
    its pair, TVL, APR and daily history are not known here. The figures above are read from the
    chain.";
  - "Pool not found." became "No pool with this id is initialised on <chain>." This shows only when
    the chain was actually asked and answered null, so the statement is a fact.
  - Cached 30 s per pool (`pool-state` key, the same `pool-<chain>-<id>` tag).
- `components/ui/DataRow.tsx` `Field`: values wrap (`overflow-wrap:anywhere`). An 18-digit liquidity
  pushed the detail grid past a 360 px screen.
- `e2e/fixtures/pool-page.json` carries the pool's live `state` (Arbitrum USDC/USDT 500, tick 9), and
  `e2ePoolPage.ts` revives it.

## Not here
- The pair, TVL and APR on 1301. No source has them: the gateway does not serve testnets and The
  Graph serves no testnet subgraph. Reading the pair would need the PoolManager `Initialize` log. The
  Sepolia RPC limits `eth_getLogs` to 10 000 blocks, so that is a scan, not a read.
- The site header overflowing at 360 px (the Connect button is clipped). This predates the task and is
  seen on every page.

## Tests
- `src/lib/data/poolState.test.ts`:
  - both calls go to the StateView with the lowercased id;
  - null for an uninitialised pool and for a non-V4 id (no request);
  - an RPC failure throws;
  - parity price and an 18/6 decimal gap;
  - no price without decimals;
  - `fmtPrice` at three magnitudes;
  - the wire round-trip through JSON;
  - `loadPoolStateRpc` with an injected reader;
  - `canReadPoolState` without an RPC, and on 1301.
- `poolView.test.ts`: `state` beside the gateway facts, `stateError` on an RPC failure, neither on an
  uninitialised pool, and `chainOnlyCopy`.

## Real data (local `next start`, 2026-10-22)
- `/pool/42161/0x864a…03a8` (ETH/USDC 0.05 %), from the gateway: TVL $6.96M, APR 12.01 % · 24h,
  Volume 24h, Fees 24h, tx count, created, and 14 day rows. From StateView: price 2,413 USDC/ETH,
  tick −198433, liquidity.
- `/pool/1301/0x8ebf…c565` → the chain-only card, tick −193369.
- `/pool/1301/0xabab…` → "No pool with this id is initialised on Unichain Sepolia."

## Verify after deploy
- `/pool/42161/<a manager's poolId>` shows Price, Current tick and Liquidity. The tick matches
  `cast call <StateView> "getSlot0(bytes32)" <poolId>` within a few blocks.
- `/pool/1301/<poolId of a 1301 manager>` shows the chain-only card, not "Pool not found."
