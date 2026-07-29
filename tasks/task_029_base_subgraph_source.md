# task_029 — give Base a working pool source again

Goal: creating a manager on Base should offer pools instead of an empty list.

## Why

Base had lost **both** of its discovery surfaces at once:

- `ExploreStats(8453)` returns 183 pools of which **0 are V4** — Base's V4 pools sit below its
  cross-version top-N cutoff. This is longstanding and is the reason the second surface exists.
- `topV4Pools(chain: BASE)` — the V4-native fallback added for exactly that case — started answering
  **`null`** (HTTP 200, no errors), while the same query for `ARBITRUM` returned 100 pools.

`config/subgraphs.ts` recorded that Base's V4 subgraph was not served on The Graph either ("no
allocations"), so the chain had no source at all. Stable discovery on Base was empty even when
volatile briefly recovered.

## What changed

One line of config: Base now has a V4 subgraph, and `discoverPools` already prefers a subgraph over
the gateway.

```
8453: "Gqm2b5J85n1bhCyDMpGbtbVn4935EvvdyHdHrx3dibyj"   // uniswap-v4-base-3
```

The earlier note was simply stale. Re-probed on 2026-07-29 by searching The Graph's own network
subgraph for published Uniswap subgraphs on Base, then testing the candidates with the exact query
`fetchHooklessPools` issues:

| candidate | result |
|---|---|
| `Gqm2b5J8…dibyj` "uniswap-v4-base-3" | healthy — chosen (most curation signal of the two) |
| `EGtoDJNn…eDUh` "uniswap-v4-base-3" | healthy, identical data — the runner-up |
| `EyVpCKTC…Cizn` "data-nexus-uniswap-v4-base" | `bad indexers: … indexer not available` |

The chosen one was checked past "it responds":

- **synced to within seconds** of the chain head, `hasIndexingErrors: false`;
- **full analytics schema** — `feeTier`, `tickSpacing`, `hooks`, `totalValueLockedUSD`, token
  symbols/decimals and `poolDayData` (the fee-APR input). This is what disqualified the old mainnet
  id, which was Initialize-only;
- **its keys are real**: for 6 of 6 pools, `keccak256(currency0, currency1, feeTier, tickSpacing,
  hooks)` reproduces the poolId exactly. Worth checking because Base is full of unusual tiers
  (fee 625/ts 10, fee 7/ts 1, fee 900000/ts 18000) that look like the *effective* fees the gateway
  reports — they are not, they are genuine pool keys, so the data is usable as-is with no recovery.

## Result

| chain | before | after |
|---|---|---|
| 8453 stable | 0 pools | **13** via `subgraph` |
| 8453 volatile | 0–37, upstream-dependent | **50** via `subgraph` |

Nothing else moved — Ethereum and Arbitrum still answer from `explore`, Unichain Sepolia still has no
source, and Unichain still falls through to the gateway because its own subgraph is stale.

That last one is the useful live proof: `tried: ["subgraph", "explore"]` on Unichain shows the
subgraph being attempted, failing, and the chain still returning 6 stable pools. **A subgraph is a
preference, not a dependency** — if this Base indexer goes stale, discovery degrades to the gateway
rather than breaking, which is exactly the behaviour the two new tests pin.

## Verification

1. `npm run test:run` (364) and `npm run coverage` above the gate; lint and typecheck clean.
2. Against a local dev server, all five chains:
   - 8453 → `source: subgraph`, `tried: ["subgraph"]`, 13 stable / 50 volatile;
   - 130 → `tried: ["subgraph", "explore"]`, 6 / 45 — the fallthrough;
   - 1 and 42161 → `tried: ["explore"]`, unchanged;
   - 1301 → `source: empty`, `tried: []`.
3. **After deploy, confirm `THEGRAPH_API_KEY` is set on the host.** `v4SubgraphUrl` returns null
   without it, and Base would silently drop back to the gateway — i.e. back to being empty. The
   quickest check is the `tried` field: `/api/pools/8453?stableOnly=true` should report
   `["subgraph"]`, not `["explore", "topV4"]`.
