# task_044 — Idle native coin on the manager card

## Why

Reported against [manager 0x467A…fa41 on Arbitrum](https://unisafe.envelop.is/manager/42161/0x467A9803a6DB51EfBEf9CDA3837750264D86fa41):
the idle balance of the native coin is not shown.

On chain that manager holds:

| | |
|---|---|
| native (ETH) idle | `8412684918770929` wei = 0.008412684918770929 ETH |
| USDT idle | `50750000` = 50.75 |
| `managedStables` | `[address(0), USDT]` — native **is** managed |
| pool 0 | `currency0 = address(0)` / USDT, fee 3000, tickSpacing 60 |

The data is correct the whole way in. `UniLens.managerConfig` returns
`managed[0] = {currency: 0x0, decimals: 18, symbol: "ETH", idle: 8412684918770929}` (checked with a raw
`cast call`), `useManagerInfo` maps it, `idleView` unions it, `useTokenMetas` already resolves
`address(0)` to ETH/18. It breaks at the very last step — rendering — and in four places around it.

### 1. `fmtAmount` printed `"0"` for a non-zero amount

The headline bug. `fmtAmount(8412684918770929n, 18, 2)`: `formatUnits` gives `"0.008412684918770929"`,
`frac.slice(0, 2)` is `"00"`, the trailing-zero trim empties it, and the function falls back to
`int` — **`"0"`**. USDT renders fine only because it is greater than 1. The 2dp clamp fits stables and
fits nothing with 18 or 8 decimals. `fmtAmount` has 39 call sites, so the same `"0"` was surfacing in
`Available:`, in unclaimed and lifetime fees, in position composition, and in the allocate preview.

### 2. The idle panel valued every token at $1 per whole coin

`IdleSummary` called `calcIdleUsd(stables, idleBalances, get)` without the fourth `price` argument, so
`valuation.amountUsd` used the legacy $1-par model and priced 0.0084 ETH at $0.0084. The panel read
**$50.76** where it should read ~**$66.90**. The hero "Total value managed" tile on the same page does
pass `priceGet` (`useManagerView.ts`), so header and panel disagreed with each other.

### 3. Native had no logo

`TokenIcon` built the DefiLlama CDN url from the raw address; `0x0` always 404s, falling back to an
"ET" letter badge. Next to the `0` from defect 1 it read as "there is nothing here".

### 4. The withdraw deep-link on a native chip would have reverted

A funded chip links to Withdraw pre-filled. `useWithdrawIdle` always encoded an ERC-20 `transfer`, so
for native it produced `targets = [0x0]` with transfer calldata — a call to the zero address. Nobody hit
it while the chip showed `0`; making the chip visible would have turned it into a trap.
`BaseLPManager.executeEncodedTxBatch` already has the right path: an empty `datas[i]` means
`Address.sendValue(targets[i], values[i])`.

### 5. Stray native was invisible entirely

`extraTokens` was `stablecoinsFor(chainId)` — ERC-20 stables only. The lens only reports `extra[]` for
addresses the caller names, so on a manager with **no** native pool, ETH sent to it (gas refunds, a
mistaken transfer, the factory's creation funding) appeared in neither `managed` nor `extra`. The
reported manager is not affected — native is managed there — but it is the same bug in another shape.

## What changed

**`src/lib/format.ts`** — `fmtAmount` still truncates at `maxFrac`; when that erases a sub-1 amount
entirely it now extends the fraction to the first **two significant digits**, capped at
`MIN_VISIBLE_FRAC = 8`. Below 1e-8 it still prints `"0"`, which is honest for dust and keeps the longest
possible output at `"0.00000001"`.

Two significant digits is the least that distinguishes 0.0084 from 0.0089 and from 0.00084. Truncation
(never rounding) is preserved — these strings sit next to MAX buttons, and rounding 0.00999 up to `0.01`
would offer more than the balance holds. The `int === 0` guard is what stops the rule from adding noise
to a value that already reads fine: `1234.00004` at 2dp stays `"1234"`. Output remains a plain ASCII
decimal, so anything that parses it back with `Number()` still works.

Knock-on, and intended: sub-cent stable dust is now visible too (`0.001 USDT` at 2dp was `"0"`).

**`src/components/manager/IdleSummary.tsx`** — new optional `price` prop, forwarded to `calcIdleUsd`.
Also an exact-amount `title` on **every** chip, including the non-link ones that had no tooltip at all;
that is where the precision `fmtAmount` truncates has to stay recoverable. `maxFrac=2` is unchanged — it
is the right value now that small amounts rescue themselves.

`price` is optional on purpose. Passed from the Portfolio tab (`manager/[chainId]/[address]/page.tsx`)
and from `VolatileAllocate`, both of which already hold `priceGet`. **Not** passed from the stable
Allocate tab: that screen is built on the $1-par model throughout (`stableToUsd`), and `amountUsd` with
a price lookup zeroes a token the gateway does not know — a regression on a stable manager.

**`src/components/TokenIcon.tsx`** — native aliases to the chain's wrapped-native for the icon lookup.
`WETH_BY_CHAIN` covers exactly the five ids in `SUPPORTED_CHAINS`; the `?? address` fallback keeps
today's letter badge for anything it ever misses. Fixes the logo everywhere at once, since
`TokenGlyphStack`, the pool tiles, `TokenSearchSelect` and the deposit picker all route through here.

**`src/lib/withdrawIdle.ts`** (new) — `encodeIdleWithdrawBatch` builds the three
`executeEncodedTxBatch` arrays: an ERC-20 leg is a `transfer` on the token with zero value; a native leg
targets the **recipient**, carries the amount in `values`, and has empty calldata. Pure, because getting
the native shape wrong costs a reverted transaction. `src/hooks/useWithdrawIdle.ts` now just calls it —
`useWithdrawFlow` is the only consumer, so this covers the whole withdraw path.

**`src/hooks/useManagerInfo.ts`** — `NATIVE_ADDRESS` leads `extraTokens`. The lens drops a candidate
that is already managed or has a zero balance, so nothing double-counts. The direct-read fallback needed
two matching fixes or the first change would have broken it: native is filtered out of `erc20Idle` (an
`erc20Abi.balanceOf` against `address(0)` cannot succeed), and `hasNative` now also looks at `extras`, or
`useBalance` would stay disabled in exactly the case the change was made for.

**`src/components/manager/VolatileAllocRow.tsx`** — the per-row deploy ceiling used
`Number(fmtAmount(idle0, dec0, 6)) * price0`, the only place a display formatter fed arithmetic. Its 6dp
clamp silently zeroed a small 8-decimal idle and disabled MAX with funds on the manager. Now uses
`valueUsd` from `src/lib/pricing/usd.ts`, which `lib/valuation.ts` already uses for this. After this,
`Number(fmtAmount(...))` has no call sites left — the formatter is strictly for display.

## Tests

- **`src/lib/format.test.ts`** — new `describe` with 14 cases plus a parseability check. The existing
  block is untouched: it is the regression contract (truncation, trailing-zero trim, dp clamp). Covers
  the reported wei value at 2/4/6dp, two-significant-digit extension at several magnitudes, truncation
  *inside* the extension (0.00899 must not become 0.009), the 1e-8 floor from both sides, the
  visible-integer guard, stable dust, and the `-0` that `formatUnits` emits for a small negative.
- **`src/lib/withdrawIdle.test.ts`** (new) — the ERC-20 shape is byte-identical to what the hook encoded
  before; the native shape is target/value/`"0x"`; a mixed sweep keeps order without crossing the two;
  zero-amount legs are dropped.

`npm run lint`, `npm run typecheck` clean. `npm run test:run`: **625 passed** (was 606, +19 here).
`npm run coverage` **88.4%**, `format.ts` branches 100%, `withdrawIdle.ts` 100%.

Verified on the reported manager with a local `npm run shot`: the ETH chip reads **0.0084** with the ETH
mark, idle reads **$66.90**, and the Withdraw tab reads `idle 0.0084 · in positions 0.01`.

### Visual snapshots — not re-baselined, and not by choice of this task

`npm run test:visual` fails **30 of the 44 committed baselines on master, before any change here**. The
same 30 fail on this branch. (A first run on this branch also *created* 12 baselines that were never
committed — `create-volatile`, `manager-oracle`, `manager-recenter` — which is what made a subsequent
master run read 42; those 12 files were deleted again, not committed.) The re-baseline is a pre-existing
chore carried over from tasks 035–040 and does not belong in this commit.

## Not this task

- `deposit/page.tsx` — MAX on a native token offers the whole wallet balance, leaving nothing for gas.
  Pre-existing, unrelated to formatting, needs a gas-buffer decision of its own.
- `fmtUsd` floors sub-cent values at `"$0.00"` with no `<$0.01` form, unlike `fmtPoolSharePct`. Same
  class of bug one layer up, but not on the failing path here — the aggregate is $66.90.
