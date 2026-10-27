# task_195 — Base stable shelf has no working source: the gateway lists no Base stable pool, the reserve is unpaid, `/api/health` is `degraded` for hours

Origin: quality finding `qa-workspace/quality/findings/2026-10-23-base-stable-shelf-frozen-when-the-gateway-has-no-stable-pool.md` (S2).

## Symptom

- `/api/pools/8453` (Stable) answers 200 with one pool, USDC/USDT fee 5, but `updatedAt` = **2026-10-22T21:33:43Z**.
  Every other shelf (stable 1/130/42161, all volatile) refreshes every ~40 min.
- `/api/health` has been `degraded` since 2026-10-22 23:37Z: `failed: ["discovery:8453"]`, detail
  `1 pools via gateway, snapshot 594m old — stale beyond 2x TTL` (2026-10-23 07:31Z).
- External synthetic: one FAIL episode since 23:38:46Z, 95 consecutive FAILs (~8 h, still open at 07:29Z), every block
  only `discovery:8453`. 16 × 🔴 to Envelop-WatchDog, one every 30 min.

## Evidence (prod, read-only, 2026-10-23)

```bash
curl -sS https://unisafe.envelop.is/api/health | jq -c '{status,failed,version}'
# {"status":"degraded","failed":["discovery:8453"],"version":"1d14ac71"}
curl -sS https://unisafe.envelop.is/api/pools/8453 | jq -c '{source,tried,n:(.pools|length),updatedAt}'
# {"source":"gateway","tried":["explore"],"n":1,"updatedAt":1792704823750}   -> 2026-10-22T21:33:43Z
curl -sS "https://unisafe.envelop.is/api/pools/8453?stableOnly=false" | jq '[.pools[]|"\(.symbol0)/\(.symbol1)"]|index("USDC/USDT")'
# null   (37 pools, smallest TVL $196k; USDC/USDT $239k is no longer in the gateway's top list)
```

Container stdout `unisafe_prod` since 12:22Z: 324 × `{"evt":"cache.revalidate.failed","key":"stable-pools,8453",
"reason":"discovery returned no pools", …}` from 22:33:47Z, 36/hour; `tried`: explore `empty` (~3.4 s), topV4 `empty`,
subgraph `error … payment required`.

## Root cause

1. Since task_189 the stable shelf asks ExploreStats → `topV4Pools` → subgraph. The subgraph is unpaid (always
   `payment required`).
2. ExploreStats returns the chain's top pools across all protocol versions. On Base exactly one v4 stable pool
   (USDC/USDT fee 5, $239k) sat on the edge of that cut; overnight it fell below it. `topV4Pools(BASE)` returns `[]`
   by construction (task_189, lines 36–37; `src/lib/data/discover.ts:30`).
3. An empty result throws `EmptyDiscovery` (`src/app/api/pools/[chainId]/route.ts:94–104`). `unstable_cache` keeps
   serving the expired entry. `probeDiscovery` flags it stale and critical after 2 × TTL
   (`src/lib/server/health.ts:528–536`).

task_189 accepted "Base stable 8 → 1" as the owner's trade. It does not cover "1 → 0" with a permanently red
health. Its own check `/api/health → ok, failed: []` fails today.

## What to do

Recommended: **give the Base stable shelf a source that does not depend on the top of ExploreStats.**

1. A per-chain list of known stable v4 pools (PoolKeys) for chains where the gateway is known to be thin — Base
   first. Start with USDC/USDT fee 5 tickSpacing 1 hookless (`poolId 0x7681c005…044e`) and the pools the subgraph
   used to list (8 on 2026-10-21, see `qa-workspace` daily reports).
2. For those keys read `liquidity`/`slot0` from StateView (task_191 code). Value TVL from the token balances ×
   the gateway price map (`tokenPricesUsd`). APR: the gateway's `v4Pool` record per pool where it has one
   (`fetchGatewayPool`, task_189/190), else `aprPct` undefined.
3. Order in `discoverPools(stableOnly)`: ExploreStats → `topV4Pools` → known pools via StateView → subgraph reserve.
   Log the known-pools path like `discovery.reserve.served`.

Alternatives, and what they cost:
- **Owner decides "no Base Stable"**: hide Base on the stable side and make `probeDiscovery` treat an empty
  Base-stable shelf as expected (not stale). Cheap, and the product loses a chain.
- **Raise the stale threshold or make `discovery:8453` non-critical**: do not do this. It also hides a real outage.

## Tests

- `discover.test.ts`: explore empty + topV4 empty for 8453 stable → result comes from known pools, `source` names
  it, `pools.length ≥ 1`. StateView failure → falls through to the subgraph reserve as today.
- `health.test.ts`: a shelf served from the known-pools source is fresh, not stale.

## How to verify

- While the gateway still lists no Base stable pool:
  `curl -s https://unisafe.envelop.is/api/health | jq -c '{status,failed}'` → `{"status":"ok","failed":[]}`.
- `curl -s https://unisafe.envelop.is/api/pools/8453 | jq -c '{source,n:(.pools|length),updatedAt}'` → `n ≥ 1`,
  `updatedAt` younger than 2 h.
- Synthetic, 24 h: no FAIL block with `discovery:8453`; no 🔴 for it in `unisafe-synthetic.sendlog`.

## Done (2026-10-27, branch `task/195-base-stable-known-pools`)

Re-diagnosed on 2026-10-27. Alert at 09:07Z: `discovery:8453` stale, snapshot 6454 min old. The root cause is wider
than "USDC/USDT fell out of the top": the interface GraphQL now answers **`Forbidden`** to every query we send
(`topV4Pools` on any chain, `v4Pool` for any pool, including a mainnet pool). `fetchTopV4Pools` turns that into `[]`,
and `fetchGatewayPool` turns it into "not listed". So per-pool gateway records are gone on every chain, not only on
Base. ExploreStats (the REST surface) still answers. Probing other headers to get past the refusal was ruled out
deliberately; we do not work around the gateway's access control.

So the step-2 idea (TVL/APR from `v4Pool`) is not available. What shipped:

- `config/knownPools.ts`: known hookless stable pools per chain, Base only. Built from a StateView sweep of every pair
  of USDC, USDbC, USDT, DAI, USDe, USDS and USDz over the usual fee/spacing pairs. 18 were initialised; 8 hold more
  than dust (≈ $25+ of liquidity per tick at the peg) and are listed, deepest first.
- `discoverPools(stableOnly)`: ExploreStats → `topV4Pools` → **`onchain`** (each known key hashed to its poolId and
  read through StateView; kept when initialised with active liquidity) → subgraph reserve. An RPC failure is
  recorded as an `onchain` error and falls through to the reserve. Not used for the Volatile shelf.
- `source: "onchain"` on the wire and on each candidate. No TVL and no APR: a V4 pool has no balance of its own
  on-chain. The create modal already hides a missing TVL. `NoPoolsFound` names the new probe.
- The route logs `discovery.onchain.served` (hourly on Base), shaped like `discovery.reserve.served`.
- Tests: `discover.test.ts` covers serving from the list (the config hashes to the swept poolIds), dropping zero
  liquidity, RPC failure falling to the reserve, and Volatile not asking.

Local prod build with `BASE_RPC_URL` set to the public Base RPC and no Graph key: `/api/pools/8453` →
`source: onchain`, `tried: [explore, topV4, onchain]`, 8 pools.

Still open, and worth its own task: the per-pool gateway record (pool page TVL, 14-day bars) is down on every chain
for the same `Forbidden` reason.
