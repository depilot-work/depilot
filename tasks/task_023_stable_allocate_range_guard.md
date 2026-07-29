# task_023 — Allocate falsely blocks every stable pool: the guard compares against a range the UI invented

Goal: stop the Allocate tab telling owners of perfectly healthy stable managers to "recreate the
pool", stop shipping a slippage floor of zero while doing it, and stop discarding a pool price the
lens already hands us.

## Symptom

A freshly created stable manager on Unichain, funded with 9 USDT, shows on every pool row of the
Allocate tab:

> ⚠ Price is outside this pool's configured range — a two-sided deposit isn't possible. Recreate the
> pool with a decimal-aware range.

(Quoted verbatim — the wording itself is wrong, see *Naming* below.) Rows are disabled, so no leg is
built and Allocate cannot be submitted at all. Reported against
`https://unisafe.envelop.is/manager/130/0x9f7E19B7A3fe5e767C515203446eb9A99A104970/`.

## Naming: a pool has no range

Worth stating up front, because the current code and copy both get it wrong and the confusion is
half the bug. In Uniswap v4 a **pool** is `(currency0, currency1, fee, tickSpacing, hooks)` plus its
state — price, total liquidity, fee growth. It has no range. A **range belongs to a position**, whose
key is `(owner, tickLower, tickUpper, salt)`.

What `StableLPManager` stores in `mapping(PoolId => Range) internal _range` is a **product policy**,
not a property of the pool: for each configured pool this manager holds exactly one position, always
at one range, fixed at `initialize` (`salt == poolId`). That is precisely what separates Stable from
Volatile, which picks a range per allocate call.

So the thing this task is about is **the range a manager opens its position at for a given pool** —
never "the pool's range".

## The manager is healthy — the UI is wrong

Read from a Unichain node (ticks via `StateView.getSlot0` at
`0x86e8631a016f9068c3f085faf484ee3f5fdee8f2`; the manager's configured ranges read straight out of
its storage, since nothing exposes them — see below):

| pool | poolId | live tick | manager's position range | inside? |
|---|---|---|---|---|
| USDC/USD₮0 fee=100 ts=1 | `0x77ea9d2b…` | **11** | `[-89, 111]` | yes |
| USDC/USD₮0 fee=18 ts=1 | `0xaf58ab3e…` | **10** | `[-90, 110]` | yes |

Both are exactly what the create wizard is supposed to produce —
`rangeAroundTick(tickSpacing=1, live tick)`, ±100 ticks around the price at creation. Nothing about
this manager needs recreating.

## Root cause

Three facts, each verified:

1. **The configured range is not exposed by anything.**
   `mapping(PoolId => Range) internal _range` (`uniswap-smart-wallet/src/StableLPManager.sol:56`) has
   no getter. `StableLPManager.pools(uint256)` returns the `PoolKey` alone — a raw `eth_call` comes
   back as exactly 5 words (160 bytes), no ticks. `UniLens.PoolInfo` is
   `{key, sqrtPriceX96, liquidity}` (`uniswap-smart-wallet/src/UniLens.sol:61-65`).

2. **So the frontend substitutes zeros.** Both assembly paths hard-code them:
   `src/hooks/useManagerInfo.ts:94` — `pools: config.pools.map((p) => ({ key: p.key, tickLower: 0, tickUpper: 0 }))`,
   and identically `src/lib/managerView.ts:22-23`. Note what else that line throws away: the lens
   already delivered `sqrtPriceX96` and `liquidity` per pool, and both are dropped on the floor.

3. **The guard compares the live tick against those zeros.**
   `src/app/manager/[chainId]/[address]/allocate/page.tsx:78-85`:
   ```ts
   if (t !== undefined && (t < pc.tickLower || t > pc.tickUpper)) set.add(poolIdOf(pc.key));
   ```
   With the zeros substituted this is `11 < 0 || 11 > 0` → `true`.

The condition therefore degenerates to **"live tick ≠ 0"**. Only a pool sitting exactly on tick 0
passes; a stable pair 0.1% off par (tick 10–11, entirely normal) and every cross-decimal pair are
flagged. The row is then blanked and disabled (`src/components/manager/AllocRow.tsx:146-158`),
contributes no leg (`AllocRow.tsx:106-121`), and submission is blocked (`allocate/page.tsx:99`).

## The latent defect this is hiding

`minLiquidity` is derived from the same two numbers. `estimateLiquidity`
(`src/lib/planner/allocate.ts:126-130`) takes `getSqrtRatioAtTick(0)` for both bounds, so
`sqrtA === sqrtB`, and `getLiquidityForAmount0/1` (`:74-85`) both return `0n` on equal bounds →
`minLiquidity = 0` (`:145-148`).

So **the on-chain slippage floor for allocate is currently zero**. It goes unnoticed only because the
broken guard lets nothing through except a pool at tick 0. Fix the guard without addressing this and
every allocate starts submitting with no floor at all.

Also minor: the comparison should be half-open, `t >= lower && t < upper`, matching
`src/lib/format.ts:75-78` and `VolatileAllocRow.tsx:62`. Here `>` treats `tickUpper` as in range.

## Fix design

1. **Stop inventing 0/0.** Make the range optional (`tickLower?`/`tickUpper?`, or a
   `range?: { lower, upper }`) on `PoolConfig`/`ManagerView`, and have `useManagerInfo.ts:94` and
   `managerView.ts:22-23` leave it undefined instead of fabricating a value.

2. **Keep the pool price the lens already gives us.** Carry `sqrtPriceX96` (and `liquidity`) from
   `UniLens.PoolInfo` through into `ManagerView.pools` instead of discarding them, and use that price
   as the fallback whenever StateView is unavailable, still loading, or reverted. The tick comes from
   the existing `tickFromSqrtPriceX96` (`src/lib/format.ts:67-73`). This also covers chains with no
   StateView at all — on 1301 it is `0x0…0`, so today there is neither price nor tick there.
   Consumers to route through the fallback: `usePoolSlot0` in `AllocRow.tsx:43` (leg sizing) and
   `usePoolsLiquidity` at `allocate/page.tsx:74`.

3. **Only warn when the position's range is genuinely known.** For a pool with an open position the
   ticks come from `UniLens.positions` / `positionOf(salt)` (`salt == poolId` for stable), and the
   Allocate page already loads positions (`allocate/page.tsx:66-70`) — the same source `PositionCard`
   uses for its own in/out-of-range badge (`PositionCard.tsx:64-68`). Limit: `positionOf` returns an
   empty struct when `s.liquidity == 0` (`BaseLPManager.sol:479`), so a pool never allocated into
   (this report's case) or fully withdrawn stays unknown — and for those there must be **no warning
   at all**. Compare half-open.

4. **`minLiquidity` when the range is unknown: an explicit `0`**, documented in the code, with a note
   in the Advanced block that the slippage floor is not applied because the range cannot be read
   on-chain. Today the same zero arrives silently as a side effect of degenerate arithmetic; the
   point is to make it a stated decision rather than an accident.

5. **Rewrite the warning copy.** It is wrong twice over, and that is part of the bug: "this **pool's**
   configured range" (a pool has no range) and "**Recreate the pool** with a decimal-aware range" (a
   Uniswap pool cannot be recreated at all; the range is fixed at the manager's `initialize`, so what
   you would have to recreate is the *manager*). The replacement should talk about the range this
   manager holds its position at, and offer an action that exists. Files:
   `src/components/manager/AllocRow.tsx:166-171` and
   `src/app/manager/[chainId]/[address]/allocate/page.tsx:254-261`.

6. **Add tests.** There is no test of the `outOfRange` computation at all — only `defaultTickRange` /
   `rangeAroundTick` are covered (`src/lib/data/pools.test.ts`), which is why the 0/0 substitution
   survived. Cover: known range containing the tick, known range not containing it, unknown range
   (must not warn), and the half-open boundary.

## Why we are not fixing this on the contract side

Adding a `rangeOf(PoolId)` getter to `StableLPManager` was considered and **rejected**. The
interface's job here is simply to stop inventing a value it does not have; the pool price it needs
for everything else is already in hand via the lens (step 2). And a getter would not help
retroactively in any case: managers are EIP-1167 clones bound to a fixed implementation address, so
an implementation change reaches only managers created after it ships — never this one.

For the record on why the lens alone could not have solved it either: the EVM has no opcode for
reading another contract's storage, which is exactly why v4's own `PoolManager` exposes an
`extsload` *function* for `StateLibrary` to call. The manager would have had to hand the range out
deliberately; it does not, and we are choosing not to make it.

## Verification

1. Open `https://unisafe.envelop.is/manager/130/0x9f7E19B7A3fe5e767C515203446eb9A99A104970/` →
   Allocate: today both pools warn and the inputs are dead; after the fix both accept a deposit.
2. Cross-check against the table above — live ticks 11 and 10 against `[-89, 111]` and `[-90, 110]`.
3. Confirm the lens price fallback: with StateView unreachable (or on a chain that has none), the
   rows still size a deposit instead of going blank.
4. `npm run test:run` including the new guard tests, plus `npm run lint` / `npm run typecheck`.
