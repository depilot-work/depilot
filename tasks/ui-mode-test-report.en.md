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
