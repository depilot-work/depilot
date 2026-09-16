# task_021 — pool discovery: recover the real PoolKey fee, stop caching empty snapshots, park Presets

Goal: the create-manager wizard's step 2 must offer a usable pool list on **every** production chain, for
**both** manager products — and when it genuinely cannot, say so instead of rendering a silent zero.

## Why

Regression sweep over all five supported chains × {Stable, Volatile}, measured against the live prod API
(`/api/pools/<chainId>?stableOnly=<bool>`) and both Uniswap upstreams on 2026-07-28:

| chain | Stable | Volatile |
|---|---|---|
| 1 Ethereum | 1 | 12 |
| 130 Unichain | 6 | 45 |
| 42161 Arbitrum | **0** | 13 (all < $140k TVL) |
| 8453 Base | **0** | 26 from cache — upstream serving 0 at probe time |
| 1301 Unichain Sepolia | 0 | 0 (no source by design) |

Three independent causes:

1. **`resolveTickSpacing` dropped ~80% of pools.** ExploreStats on chains 1 / 42161 / 8453 reports an
   *effective* fee (625, 3499, 125, 10990, 20980…), not the static `fee` from the PoolKey, so
   `keccak256(currency0, currency1, fee, tickSpacing, 0)` never matched and the pool was discarded. On
   Unichain the gateway reports true fees, which is why only that chain looked healthy. Probing the
   static tiers recovers the key exactly — `625→500/10`, `3499→3000/60`, `125→100/1`,
   `20980→20000/400` — and a keccak match is a preimage proof, so there are no false positives.
2. **An empty result was pinned for an hour.** `unstable_cache(..., { revalidate: 3600 })` stored
   `pools: []` just as happily as a good snapshot, so one bad upstream moment blanked a chain for 60
   minutes. The upstream really does flap: ExploreStats(8453) returned 94 V4 pools and then 0 within the
   same hour, and `topV4Pools(chain: BASE)` currently answers `{"data":{"topV4Pools":null}}`.
3. **The Presets tab had no loading / error / empty state.** Fetch in flight, a 502, and an honest zero all
   rendered the same three `0 pools · — APR` rows with Review greyed out and no explanation.

## What changed

| File | Purpose |
|---|---|
| `src/lib/data/exploreGateway.ts` | `resolveTickSpacing` → `resolvePoolKeyParams`, returning `{fee, tickSpacing}`. Two probes: the static-tier × common-spacing grid (~180 hashes), then the gateway's own fee swept across the spacing range (which is what resolves Unichain's genuinely non-standard fees — 18/20/25/29/40). Applied in both `fetchGatewayPools` and `fetchTopV4Pools`. The candidate carries the **recovered** fee (the PoolKey must be exact) while the fee APR keeps using the gateway's effective fee, which is the better estimate of fees actually earned. |
| `src/app/api/pools/[chainId]/route.ts` | An empty discovery throws inside the cached function, so `unstable_cache` never stores it; a module-level last-good snapshot is served instead, flagged `stale`, with a 60 s `cache-control`. With no last-good, the route answers `200 { source: "empty", pools: [] }` rather than 502. |
| `src/hooks/usePoolDiscovery.ts` | Carries `stale` / `source` through to the UI. |
| `src/components/CreateManagerModal.tsx` | Presets are parked: the three cards render inert with a **Coming soon** badge and select nothing; the wizard opens on **Select pools** where a source exists. A stale notice appears above the list when the served snapshot is a fallback. |
| `src/lib/data/exploreGateway.test.ts` **(new)** | Offline fixtures of real ExploreStats rows pinning the recovery: effective-fee pools resolve to their canonical key, an already-correct gateway fee is preserved, a hooked pool resolves to `null`. |
| `scripts/check-pools.mjs` **(new)**, `package.json` | `npm run check:pools` walks 5 chains × 2 products, prints the matrix and exits non-zero when a chain expected to be populated comes back empty. Deliberately not wired into CI — the upstream flaps. |

## Result (measured, `npm run check:pools`)

| chain | Stable before → after | Volatile before → after |
|---|---|---|
| 1 Ethereum | 1 → 2 | 12 → 50 (capped by `first`) |
| 130 Unichain | 6 → 6 | 45 → 45 |
| 42161 Arbitrum | 0 → **4** | 13 → 50 (capped) |
| 8453 Base | 0 → 0 | upstream-dependent (39 when served) |
| 1301 Unichain Sepolia | 0 → 0 | 0 → 0 (no source) |

Arbitrum Volatile is now headed by ETH/USDC and WBTC/USDC (~$3.9M each) instead of USDAI dust;
Ethereum Volatile gains ETH/USDC ($34M), ETH/USDT ($23.8M), ETH/LINK ($21.7M).

Search cost was measured, not assumed. Against every hookless V4 pool the gateway lists on all four
chains, the shipped probe resolves **234/234** — identical to an exhaustive tier × spacing sweep — in
**4.1 s versus 104 s**. Cold discovery for a chain is ~1 s; an earlier, wider variant of this fix cost
23.5 s on mainnet and was rejected for it.

~~Still legitimately unavailable: the large hooked stable pools (PYUSD/USDS $100M, USDT/USDS $50M,
USDC/USDT $10M). The product operates hookless pools only, so no fee search can surface them — Base Stable
stays empty for that reason, and the UI now says so.~~

**Corrected 2026-09-16 (task_105):** those pools are not hooked. Their PoolKey fees are simply
non-standard and *below* the effective fee the gateway reports (USDT/USDS 6 → 5/1, PYUSD/USDS
6 → 5/1, USDC/USDT 9 → 7/1); the search above never tried a fee under the reported one, and a
miss was read as "hooked". A third probe (descending fee band) recovers all eight mainnet stable
pools the gateway lists.
