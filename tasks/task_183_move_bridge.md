# task_183 — move between pools with no currency in common (v2.2 bridge) in the planner, MCP, insight and UI

## Symptom
Contracts v2.2.0 went live on 1/130/1301/8453/42161 on 2026-10-21 (task_181). Their Volatile managers have
a second `moveLiquidity` overload with a `BridgeSwap` (uniswap-smart-wallet task_058): a swap in another
configured pool between the pull and the add. With it, ETH/ARB → USDC/USDT is one transaction. Nothing on
our side used it:
- `propose_move` refused every such route with `move_no_shared_currency`, including on v2.2 managers.
- The Move modal did not list such destinations, and `useSupportsMove` could not tell v2.1 from v2.2.
- `insight/suggest_move` never suggested a pool that shares no currency with the position.
- The skill had no rows for task_060's `OperatorSwapExceedsHoldings` / `OperatorSwapRoundTrip`.

## Evidence
- `abi/VolatileLPManager.ts` (synced in task_181) has both overloads: `0xf959740c` (3 arguments, v2.1+)
  and `0x6b154b41` (4 arguments, v2.2).
- `cast code` on Arbitrum, 2026-10-21, searching for `PUSH4 <selector>` (`63…`):

  | Volatile impl | `f959740c` | `6b154b41` |
  |---|---|---|
  | `0xFdcB…03E3` (v2.2, current) | yes | yes |
  | `0x758A…CB8e` (v2.1) | yes | no |
  | `0xa373…995b` (before 2026-09-08) | no | no |

  A four-argument call to a v2.1 clone reverts with empty data, because the manager has no `fallback`.
- `useSupportsMove` probed `operatorCount()`. That getter shipped in the same release as the move, and
  v2.2 adds no getter, so the probe cannot see the bridge.

## Cause
task_181 shipped the v2.2 addresses and ABIs and left the bridge for this task ("Not here"). The planner had
only the shared-currency route, and nothing could say per manager whether the overload exists.

## Fix
- `src/lib/moveSupport.ts` (new, shared by the app, MCP and insight): selectors derived from the ABI. It
  follows the EIP-1167 proxy to the implementation and scans that code for `PUSH4 <selector>`, giving
  `{ move, bridge }`. This does not rot at the next deploy the way a list of supporting implementations
  would. `implFromProxyCode` moved here from `mcp/setup.ts`, which re-exports it.
- `src/lib/planner/move.ts`:
  - `planMove(…, { bridge: { pools } })` is given only for a manager with the overload. When the
    destination would receive nothing (no shared currency, or an out-of-range position that holds only
    the currency the destination lacks — task_132), it:
    - takes `bridgeRoutes` (single hop, the manager's own priced pools; dynamic-fee pools are skipped);
    - sizes each bridge at the shaded freed amount, cut to what the pool absorbs inside the price limit
      (`bridgeClamped`);
    - keeps the side worth more at the source price;
    - declares the bought side at `minOut`. Everything not carried is reported as `idle0/idle1`.
  - task_060 rules:
    - the bridge never sells more than the move frees;
    - the destination's balancing swap sells only what the bridge bought;
    - `roundTripCurrency` is checked on the finished chain. It is structurally unreachable, because the
      bridge sells a currency the destination does not trade.
  - New refusals:
    - `no-bridge-pool`: no shared currency and no connecting pool;
    - `round-trip`.
  - `moveCall(params)` returns the 3- or 4-argument tuple.
  - `moveDestinations(…, { bridge })` lists bridge-reachable pools.
- MCP `propose_move` / `execute_move` (`mcp/write.ts`, `mcp/reads.ts`):
  - `Reader.moveSupport`, read only when the move needs a bridge;
  - v2.1 managers keep `move_no_shared_currency`, now with the reason;
  - v2.2 managers bridge with the manager's pools and encode the four-argument form;
  - the plan carries `bridge` (`poolId`, `sell`, `buy`, `amountIn`, `minOut`, `clamped`);
  - for an operator, the bridge pool goes through `operatorContext`, so a missing or stale feed is refused
    before the simulation with "Bridge pool …". The bridge also gets an oracle-deviation warning;
  - the spend cap is unchanged: the source principal plus the destination's add.
- UI:
  - `useMoveSupport` replaces the `operatorCount` probe, and `useSupportsMove` wraps it;
  - the manager page passes `bridge` to `MoveModal`. The modal lists bridge-reachable pools, previews
    "Bridge swap", says what stays idle, and sends the four-argument form;
  - for an operator, it blocks on a missing or stale feed for the bridge pool and warns on oracle
    deviation.
- insight `suggestMove`: a pool with no shared currency is a candidate when `lens.moveSupport` says the
  manager can bridge and a connecting pool exists. The answer carries `move.bridge` and two more caveats.
  The hold reasons say why: no connecting pool, or a pre-v2.2 manager.
- Skill 4.4.0:
  - `errors.md` gains `OperatorSwapExceedsHoldings`, `OperatorSwapRoundTrip`, `move_no_bridge_pool`,
    `move_nothing_carried`, `move_swap_exceeds`, `move_round_trip`, `move_zero_liquidity` and
    `move_nothing_to_move`;
  - `tools.md` documents the bridge and `suggest_move.bridge`.
- Versions:
  - `@envelop/mcp-lp` 1.5.0: package, lockfile, `plugin.json`, `marketplace.json`, CHANGELOG;
  - insight 0.4.0: package, lockfile, `server.json`, which the registry job requires to match;
  - `public/skills/envelop-mcp-lp-4.4.0.zip.sha256`.

## Tests
- `src/lib/planner/move.test.ts`:
  - bridge E/A → U/T through E/U, checking `amountIn`, `minOut`, `priceLimit`, the add and idle;
  - 3- vs 4-argument encoding by selector;
  - `no-bridge-pool`, with no connecting pool and with an unpriced or dynamic-fee one;
  - choosing the side worth more, and only a side that is held;
  - clamping in a thin pool;
  - the task_132 case through the source pool;
  - a partial move;
  - a sweep over all routes of four tokens: never sells more than freed, never round-trips;
  - `roundTripCurrency`;
  - `moveDestinations` with a bridge.
- `src/lib/moveSupport.test.ts`: selectors `0xf959740c` and `0x6b154b41`, the proxy, and the three
  generations.
- `mcp/write.test.ts`:
  - v2.1 → `move_no_shared_currency` even with a connecting pool;
  - v2.2 → 4 arguments plus `plan.bridge`;
  - a shared-currency route stays at 3 arguments;
  - `move_no_bridge_pool`;
  - an operator with no feed for the bridge pool → `operator_no_oracle_feed` before the simulation;
  - the owner is not gated.
- `insight/service/strategy.test.ts`: suggests with a bridge, holds without a connecting pool, holds on
  an old manager.
- `MoveModal.test.tsx`: the destination is offered only with `bridge`, and the preview and sent plan
  carry the bridge.
- `writeGuards.test.tsx`: a bridged move is simulated and sent as the four-argument call.

## Fork check (anvil, Arbitrum block ~516 893 7xx, 2026-10-21)
I used a throwaway script (not committed) that runs through the real MCP `Reader`/`Writer`:
- It created a v2.2 Volatile manager through the factory: ETH/ARB 0.3 %, USDC/USDT 0.01 %, and
  ETH/USDC 0.05 % as the bridge.
- It funded the manager with 2 ETH and opened two one-sided 0.5 ETH positions in ETH/ARB.

Results:
- The `readMoveSupport` new manager returned `{move: true, bridge: true}`. On the bare impls: `0x758A…`
  returned `{true, false}` and `0xa373…` returned `{false, false}`.
- **Owner:** `propose_move` → USDC/USDT, `autoBalance`. Plan:
  - `bridge` 0.4925 ETH → USDC in ETH/USDC, `minOut` 1 202.87 USDC;
  - idle 0.0075 ETH (the shading margin).

  `execute_move` succeeded: selector `0x6b154b41`, gas 555 576, `LiquidityMoved`. The new USDC/USDT
  position holds ≈ 592 USDC + 592 USDT.
- **Operator** (`setOperator`, live Arbitrum oracle): the same move passed the bridge pool's oracle
  context, the simulation and `execute_move` (gas 620 975, `LiquidityMoved`). No
  `OperatorSwapExceedsHoldings` or `OperatorSwapRoundTrip`.

## Not here
- A bridge with two hops, or bridging both sides of the position. The contract has one `BridgeSwap`.
  The side not bridged stays idle, and the plan says so.
- Bridging when the destination shares a currency and the other side would go idle. That is possible
  (the bridge sells a currency the destination lacks, so it cannot round-trip). It was left out to keep
  current shared-currency moves unchanged.

## Verify after deploy
- On a v2.2 Volatile manager with three pools (A/B source, C/D destination, B/C bridge), call
  `propose_move` to C/D. The plan has `bridge`, and the simulation passes. Then `execute_move`; the
  receipt has `LiquidityMoved`, and the v4 `Swap` is in the bridge pool.
- The same call on a v2.1 manager → `move_no_shared_currency`.
- In the UI on that manager, Move lists C/D and the preview shows "Bridge swap".
