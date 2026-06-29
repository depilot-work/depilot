# StableLP UI — Allocate & Withdraw mode test report (Unichain mainnet)

**Date:** 2026-06-28
**Network:** Unichain mainnet (chainId 130) · explorer [uniscan.xyz](https://uniscan.xyz)
**How:** every flow driven through the **real web app** (local dev build of branch `fix/withdraw-haircut`, now merged to master) in a headless Chromium, with an injected EIP-1193 wallet backed by the `deployer` keystore account. **All transactions are real on-chain.**

**Actors**
- Deployer / wallet: [`0x8dc2…dB6f`](https://uniscan.xyz/address/0x8dc2539a9d36Ba74856fD7EB2967ee5120f2dB6f)
- Manager (singleton NFT vault): [`0xB990…2332`](https://uniscan.xyz/address/0xB990e27ede83812a4F2D5Fd45D1aBFF44A622332) — created [`0x2313…709c`](https://uniscan.xyz/tx/0x2313c383c4218d900515cb1d18588566e640c6843f2b33a00b9d2bf7afe7709c)
- Tokens (6dp): USDC [`0x078D…7AD6`](https://uniscan.xyz/address/0x078D782b760474a361dDA0AF3839290b0EF57AD6) · USD₮0 [`0x9151…EcC5`](https://uniscan.xyz/address/0x9151434b16b9763660705744891fA906F660EcC5)
- Pools: **fee-100** (0.01%) and **fee-40** (0.004%) USDC/USD₮0

**Verdict:** every allocate and withdraw UI mode produced a correct on-chain result; both input-validation guards correctly blocked submission. Value preserved (~$4.68 throughout), manager left empty at the end.

---

## Allocate modes

| # | UI mode | What it does on-chain | Config | Result | Tx |
|---|---------|-----------------------|--------|--------|----|
| **A1** | **Deposit** (Deposit page) | Plain ERC-20 `transfer(manager, amount)` — no approval; funds become manager "idle" | USDC (max) + USD₮0 (3.0) → manager | ✅ wallet −0.674 USDC / −3.0 USD₮0; manager +same | USDC [`0x2ec6…50ea`](https://uniscan.xyz/tx/0x2ec678666f4e6e2a09bc5749a282fd34f183be67883cfc9219fbcd73541d50ea) · USD₮0 [`0xfd10…530f`](https://uniscan.xyz/tx/0xfd10058df37dcf3d43ff9750e0a2ec7d0a5715af72772913b06556495f16530f) |
| **A2** | **Allocate · All idle (auto) · open · multi-pool** | `manager.allocate([leg0,leg1])` — opens one position per pool from idle, both sides 50/50, in a single tx | $0.3 → fee-100, $0.3 → fee-40 | ✅ deployed 0.230 USDC + 0.291 USD₮0 into 2 new positions | [`0x8f25…e732`](https://uniscan.xyz/tx/0x8f2548a4b7e5fa119ea859d67119fc4295ca50920965749a0e659b983d65e732) |
| **A3** | **Allocate · All idle (auto) · top-up** | `manager.allocate([leg])` on a pool that already has a position → adds liquidity to it | +$0.2 → fee-40 | ✅ +0.077 USDC + 0.097 USD₮0 into existing fee-40 position | [`0xc71e…d3b3`](https://uniscan.xyz/tx/0xc71ed755fd8fbde91622b1f4f354080702d0ecce952af34caafcb35232bad3b3) |
| **A4** | **Allocate · single-source (`allocateFrom`) + in-pool swap** | `manager.allocateFrom(USD₮0, amount, [leg])` — spends only one stable; swaps ~half into the other side inside the pool, then LPs | $0.6 USD₮0 → fee-100 | ✅ spent 0.591 USD₮0; manager USDC rose +0.069 (swap output settled) | [`0x5c46…c602`](https://uniscan.xyz/tx/0x5c4675b22efaecd1c5d27ce524f1ce3016e198a24df60f0457846c3146b0c602) |
| **A5** | **Allocate · validation guard** | Per-token idle check; UI blocks submit when a leg consumes more than idle | enter $100 (≫ idle) | ✅ "Execute" disabled + "exceed idle" warning shown — **no tx** | — |

*Note:* the single-source "disabled pool row" case (source token not in a pool) is N/A here — both pools contain both tokens.

---

## Withdraw modes

Requested stable = USD₮0 unless noted. Recipient is the deployer (for wallet/custom) or the manager (for the Manager dest) — no funds sent to uncontrolled addresses.

| # | UI mode | What it does on-chain | Config | Result | Tx |
|---|---------|-----------------------|--------|--------|----|
| **W1** | **Retail · idle-only (escape hatch)** | Amount ≤ idle → `withdrawIdleBatch` only; direct transfer, no position touched, no swap | 0.3 USD₮0 → wallet | ✅ wallet +0.300 USD₮0; manager idle −0.300 | [`0x1b5d…489f`](https://uniscan.xyz/tx/0x1b5d918725d2e18727cd91f9e6915fd73aca5cf0e13c22e265e2818f480a489f) |
| **W2** | **Retail · positions-only** (idle-first off) | `withdrawTo` pulls liquidity, swaps the freed **USDC → USD₮0**, delivers requested | 0.4 USD₮0 → wallet | ✅ wallet +0.400 USD₮0 | [`0xaff4…4f23`](https://uniscan.xyz/tx/0xaff440856354daa4e9a3bf609ce46104c460863dd83b692292b63f0831b34f23) |
| **W3** | **Retail · positions-only · reverse swap** | Same path but requested = **USDC** → swaps freed **USD₮0 → USDC** | 0.2 USDC → wallet | ✅ wallet +0.200 USDC | [`0xf2ef…b705`](https://uniscan.xyz/tx/0xf2efeb8ed981c2ea3a109bb812d8aa10111cbeffc34d1acad4838deeebdb705b) |
| **W4** | **Retail · mixed (idle + positions)** (idle-first on, MAX) | Sequenced **2 transactions**: idle escape hatch first, then `withdrawTo` for the remainder | MAX → wallet | ✅✅ wallet +2.051 USD₮0 (idle tx + positions tx) | step1 [`0xa91a…5eb4`](https://uniscan.xyz/tx/0xa91a98c667010522734cf20367251f017226d2507b1bea0769fe54e8f0e5eb54) · step2 [`0xf757…c069`](https://uniscan.xyz/tx/0xf7576bd51ee206021824a80c20a06cb2d7eeaecf7cf8f94c38cf88e0e2c069c5) |
| **W5** | **Destination = Manager** | `withdrawTo(recipient = manager)` — delivered funds land back on the manager, not the wallet | 0.2 USD₮0 → manager | ✅ manager +0.200 USD₮0; wallet unchanged | [`0x85a4…1928`](https://uniscan.xyz/tx/0x85a4dbeaf98ab03d7a9b35f2b96580677f9bb3c1f7cf699b0debead2cf851928) |
| **W6** | **Destination = Custom address** | Recipient taken from the custom-address input | 0.2 USD₮0 → custom (= deployer) | ✅ wallet +0.200 USD₮0 | [`0x0a46…4db8`](https://uniscan.xyz/tx/0x0a46d6ac850b8eb7fdae8f9b7a3c9aba0df4483f3dbeb986fbb803c9e2824db8) |
| **W7** | **Advanced · idle deselected · positions MAX** | Advanced source picker with idle unchecked → positions-only `withdrawTo` for full position value | MAX → wallet | ✅ wallet +0.730 USD₮0 | [`0x559e…a877`](https://uniscan.xyz/tx/0x559e9a222e9f8b924f54939810864bf3f01d71969acd58c92cc397989fa4a877) |
| **W8** | **Advanced · per-position deselect** | Use only the selected position(s); deselected ones aren't pulled | kept the larger position (0.55) only; 0.3 USD₮0 → wallet | ✅ wallet +0.300 USD₮0 from the chosen position | [`0x27c9…ee85`](https://uniscan.xyz/tx/0x27c958dccd3209b1952cd7eb8725bd2466dc0249d9f6b2aadf55ced3086aee85) |
| **W9** | **Withdraw · validation guard** | UI blocks when amount > available | enter 999 | ✅ CTA disabled + "exceeds the available balance" notice — **no tx** | — |
| **W10** | **Advanced · Withdraw all** | `planCloseAll` then idle sweep — **2 transactions**: close every position (deliver requested side) + sweep all idle to recipient | → wallet | ✅✅ wallet +1.126 USDC / +0.967 USD₮0; manager emptied | closeAll [`0x2a55…3197`](https://uniscan.xyz/tx/0x2a553cb814e48a357683aeef1a79120338b55d57b1319054a5858900c8363197) · sweep [`0xa9c5…139a`](https://uniscan.xyz/tx/0xa9c534ecdf6d86ebf5fad812de23cf8120a11ae057adc8050f106678f5e7139a) |

---

## Summary

- **Allocate:** auto (all-idle), single-source (`allocateFrom` with in-pool swap), open vs top-up, multi-pool single-tx, and the over-idle guard — all correct.
- **Withdraw:** idle-only escape hatch, positions-only (both swap directions), mixed idle+positions (2-tx sequence), all three destinations (wallet / manager / custom), advanced idle-off and per-position deselect, the amount-exceeds guard, and Withdraw-all (closeAll + sweep) — all correct.
- **Coverage caveat:** W5/W6/W10 were re-run after a re-fund cycle (the first pass had drained positions, so the UI correctly disabled them); the linked txs are the funded re-runs.
- **Funds:** value preserved (~$4.68; swaps only shifted the USDC/USD₮0 ratio plus negligible fees). Gas across ~30 transactions cost ~0.00001 ETH total (Unichain L2).
- **End state:** manager [`0xB990…2332`](https://uniscan.xyz/address/0xB990e27ede83812a4F2D5Fd45D1aBFF44A622332) empty (0/0); all funds back in the deployer wallet.

> Context: this sweep followed the on-chain verification of the withdraw `AmountNotDelivered` fix (the swap haircut). Pre-fix the full-drain withdraw reverted with `AmountNotDelivered(got, want)` (selector `0x9b425bea`); post-fix it succeeds, as confirmed above.

---

# Claim Fee & Reinvest test (Unichain, chain 130)

**Date:** 2026-06-29 · driven through the real app (claim) + direct on-chain call (reinvest, see below). Managers: #1 (earner) [`0xB990…2332`](https://uniscan.xyz/address/0xB990e27ede83812a4F2D5Fd45D1aBFF44A622332), #2 (volume engine) [`0x3B5f…De62`](https://uniscan.xyz/address/0x3B5f77F998F3d58B0bE13d632da91D7CdA22De62).

## Key finding — `reinvest` is NOT wired into the UI
`reinvest(AllocLeg)` exists in the contract (`StableLPManager.reinvest`) and in the hook (`src/hooks/useFeeActions.ts` → `reinvest(leg)`), **but no component calls it** — `PositionCard.tsx` only renders the "Collect fees" button (`claimFees`). The only UI mentions of "reinvest" are marketing copy (HowItWorks) and the Operators page description. → **Gap: add a Reinvest/Compound button.** Because of this, reinvest was tested by a **direct on-chain call**, not a UI click.

## How fees accrue & the claim
UniLens computes fees live: `fees = L × (feeGrowthInside_now − feeGrowthInside_last) / 2¹²⁸`. The "Collect fees" button enables as soon as `fees0` or `fees1` ≥ 1 raw unit ($0.000001). `claimFees(salt)` pokes the position, skims the protocol cut, and settles the rest to manager idle.

- A **$30.65** position in the deep **fee-100** pool accrued **fees0 = 0.000003 USDC** from organic swaps within minutes (the Collect button enabled). The position detail page renders fees at 6 dp (visible); the card rounds to 4 dp (shows `$0.00`).
- **Claim:** gross 3 units → 1 unit protocol skim → **2 units (USDC) settled to manager idle** (`PoolManager → Manager 0.000002`), position fees reset 3 → 0. Screenshots captured at the claim step.

## Volume engine (speed up accrual) — 2nd manager, same pool
To accrue fees faster than waiting on organic volume, Manager #2 ran **`allocateFrom`(swap USD₮0→USDC) + `withdraw`(swap USDC→USD₮0) cycles through fee-100**. Those swaps generate fee growth credited to Manager #1's **untouched** position (so the lens keeps showing the growing live delta). Result: Manager #1 fees moved **fees0 9→11, fees1 0→1** (both sides > 0). Note: the pool is deep (L≈3.4×10¹², position share ≈0.09%), so each ~$4 swap adds only ~0.3 raw units — visible amounts need many cycles or hours.

## Reinvest (compound) — direct call
Built an `AllocLeg` for the fee-100 position and called `Manager#1.reinvest(leg)` (owner-authorized). Fees were imbalanced (11 USDC / 1 USD₮0), so the leg swapped **4 units USDC→USD₮0** to balance, then compounded.
- **BEFORE:** L 3 072 843 064 · fees0=11 · fees1=1
- **AFTER:** L 3 072 843 **596** (+532) · fees0=0 · fees1=0 — event `Reinvested(addedLiquidity=532)`. Fees folded back into the position.

## Transactions

| # | What | Tx |
|---|------|----|
| 1 | Deposit $40 USD₮0 → Manager #1 | [`0x5e11…4892`](https://uniscan.xyz/tx/0x5e118bf7fbbb092e645896fff38f2057f20b3394e21d06a50f032c49d9814892) |
| 2 | Allocate $36 → fee-100 (open earning position $30.65) | [`0x721f…58c8`](https://uniscan.xyz/tx/0x721f533cbac9224359bbdc5050cc11c9e15804c527fdfa0c271d1c5c362b58c8) |
| 3 | **`claimFees`** (Collect fees → manager idle) | [`0xdb87…9948`](https://uniscan.xyz/tx/0xdb87b3d594a82e4fe36b4145c8f2130d222b5cc5ea307b2429354b91bbc99948) |
| 4 | Create Manager #2 (volume engine) | [`0xc431…3ba4`](https://uniscan.xyz/tx/0xc4318f23cb17cea0d99107a2f0a07431d799e049bf74de5267f6ea025d923ba4) |
| 5 | Fund Manager #2 (7.66 USD₮0) | [`0x9a57…2ab5`](https://uniscan.xyz/tx/0x9a570d88116d61c27a466c32707d9fb6a36e6f5670d593fba3f3067d18ee2ab5) |
| 6 | Volume cycles `allocateFrom`↔`withdraw` (swaps through fee-100) | series (~3–4 cycles on Manager #2) |
| 7 | **`reinvest(AllocLeg)`** (compound, +532 L) — direct call (no UI button) | [`0xf90e…0dcb`](https://uniscan.xyz/tx/0xf90ecc235c05b26239099cdb7e041b94a152391ced326030c20bf918d4090dcb) |
| 8 | Cleanup — Manager #1 close position | [`0x5f3a…f776`](https://uniscan.xyz/tx/0x5f3a115d8917f3aa3a556fc61fbaca170032cc5896f7152a1aec8ef5f548f776) |
| 9 | Cleanup — Manager #1 sweep idle | [`0x97ff…f5ac`](https://uniscan.xyz/tx/0x97ffae9843a820bd59f2e16fa118e96c21bc0e888b214be4f82364dc73dbf5ac) |
| 10 | Cleanup — Manager #2 sweep idle (USD₮0) | [`0xd02f…6567`](https://uniscan.xyz/tx/0xd02fd877eccf12bf12a29c0a6e72595d1321ebb43667418a7e82436bf40e6567) |
| 11 | Cleanup — Manager #2 sweep idle (USDC) | [`0x82c1…58a8`](https://uniscan.xyz/tx/0x82c1dd7464396fa6185069ff842e4eef6721a5790c7bc0cfbc2b3a1d73c558a8) |

## Outcome
- **Claim Fee:** works end-to-end via the app (accrue → Collect → settle to idle → fees reset). Screenshots taken at the claim step.
- **Reinvest:** works on-chain (poke → skim → balancing swap → add liquidity → fees reset, `Reinvested` event), **but is not reachable in the UI** — needs a button.
- Amounts were tiny ($0.000003 claimed) because the fee-100 pool is deep and the position small during a low-volume window — exactly per the pre-test estimate; the volume engine confirms accrual can be driven, but a visible fee needs scale/time.
- Both managers emptied; funds (~$44.6) recovered to the wallet. Gas ~negligible (Unichain L2).
