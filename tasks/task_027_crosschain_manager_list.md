# task_027 — cross-chain manager list on the purpose-built oracle endpoint

Goal: list every manager the wallet owns, on every chain, from one request — and say something useful
when the manager you open is not on the chain your wallet is.

## Why

task_025 put discovery on `GET /wnft/721/user/{chain_id}/{user_address}`, which answers "every wNFT-721
this wallet holds" for **one** chain. Envelop has since exposed
`GET /v2/managers/{user_address}` — "EnvelopV2: manager proxies owned by an EOA (public)" — which is
built for exactly this question and is better on every axis that matters:

| | `/wnft/721/user/{chain}/{addr}` | `/v2/managers/{addr}` |
|---|---|---|
| auth | required a key until recently | public |
| returns | every wNFT the wallet holds (a superset) | EnvelopV2 proxies only |
| product | absent — needed an on-chain `ORACLE_TYPE()` per candidate | `oracle_type` in the payload, and a `?oracle_type=` filter |
| chains | one per request | all indexed chains at once |
| Unichain | `500 {"detail":"Unsupported chain"}` | works |
| extras | — | `implementation`, `created_block`, `create_tx`, `manager_type` |

On the test wallet, 13 of 17 records are older v2 smart wallets (`oracle_type 2002`) — so the product
tag is a filter we depend on, not a nicety.

Verified against the chain before switching: the endpoint reports 4 LP managers for that wallet, and
for **every one** the on-chain `ownerOf(1)` and `ORACLE_TYPE()` match what it claims. It also agrees
with both log scans previously run (Arbitrum: the same 2; Unichain: the same 1).

## What changed

| File | Purpose |
|---|---|
| `src/lib/data/envelopOracle.ts` | Rewritten for the v2 endpoint: one `fetchOwnedManagers(owner)` plus a defensive `toOracleManagers` mapping. `indexedChains()` and the paginated wNFT walk are gone. |
| `src/app/api/managers/route.ts` **(new)**, `[chainId]/route.ts` **(deleted)** | The route is now a collection: `GET /api/managers?owner=0x…` for all chains. |
| `src/hooks/useManagers.ts` | Returns `{ chainId, manager, product }[]`. Oracle first; the log scan stays the fallback but is explicitly single-chain. |
| `src/components/ManagersHub.tsx` | Lists managers from every chain; warns when the list is fallback-limited; listing no longer requires a supported wallet chain (only creating does). |
| `src/components/ManagerCard.tsx` | The chain pill gains a `ChainIcon`. |
| `src/components/ChainMismatchNotice.tsx` **(new)**, manager `layout.tsx` | Opening a manager on another chain offers the switch. |

### Things worth keeping in mind

**`unsupported` is still not an empty list.** The route returns `unsupported` only when it could not
answer; an empty `managers` array with `source: "oracle"` means the wallet genuinely owns none.
Collapsing them would either claim someone has no managers while the oracle is down, or run the
expensive scan for everyone who has none.

**The fallback is deliberately single-chain.** Scanning five chains would multiply the very cost it
exists to survive, so `source: "logs"` also means "this list covers the current chain only" — which
the hub now says out loud rather than letting a partial list read as the whole picture.

**Cross-chain made the mismatch reachable.** Reads are issued against the manager's chain explicitly
and keep working; writes go to the wallet's chain and would fail. The notice sits in the manager
*layout* so it covers deposit, allocate, withdraw and operators, not just the portfolio page.

**No pagination.** `/v2/managers/` exposes no `page`/`size`, so a silent cap would be invisible.
Nothing near a limit has been seen (17 records for a busy wallet); `MAX_RECORDS` bounds the parse so a
surprise cannot hang the page. Worth confirming the server-side behaviour with Envelop.

## Verification

Measured in a browser, wallet connected to **Unichain Sepolia** — a chain none of the managers are on:

- **1** request to `/api/managers`, first card after **248 ms**, zero `eth_getLogs`.
- **4 manager cards across 3 chains** (Ethereum, Unichain, Arbitrum), each badged with its chain icon.
- Opening the Ethereum manager shows "This manager is on another network" with a working
  **Switch to Ethereum** button, while the page's own reads still render (7 pools, positions, TVL).
- `npm run test:run` 358 tests, `npm run coverage` above the 85% gate, lint and typecheck clean.

## Also investigated: empty pool list when creating on Base

Not our bug — **both** upstream discovery sources are empty for Base right now:

- `ExploreStats(8453)` returns 183 pools of which **0 are V4** (Base's V4 pools sit below its
  cross-version top-N cutoff — the known reason the fallback exists);
- `topV4Pools(chain: BASE)` returns **`null`** (HTTP 200, no errors), while the same query for
  `ARBITRUM` returns 100 pools. So the V4-native fallback is broken on Uniswap's side for Base.

`config/subgraphs.ts` records that Base's V4 analytics subgraph is not served on The Graph either
("no allocations"), so Base currently has no working source at all. The UI degrades correctly:
`source: "empty"`, an honest "no pools found", and the Manual tab. Restoring Base would mean finding a
healthy subgraph or a third source — its own task.

---

## Follow-up (same branch lineage, task_028)

**Pagination.** `/v2/managers/` gained `page` / `size` (default 100). `fetchOwnedManagers` now walks
pages per the documented contract — stable ordering, a page shorter than `size` is the last — with a
10-page bound so a surprise cannot hang the page. Two details the tests pin: paging decides on the
**raw** row count, not the mapped one (a page can be almost entirely type-2002 wallets, and counting
mapped rows would stop early and lose the pages behind it), and results are deduped across pages,
because a manager created mid-walk shifts the stable ordering and can push an already-read row onto
the next page.

**"No pools found" now says where we looked.** `discoverPools` reports the upstreams it queried
(`tried: ["explore", "topV4"]`), the route carries that through its empty answer, and
`NoPoolsFound` turns it into a sentence: *"We checked Uniswap's Explore listing and Uniswap's v4 pool
list for hookless stablecoin pools on Base and found none."* The bare "No pools found" read as a bug
in the app rather than an absence upstream — which is exactly the wrong conclusion, since on Base the
pools genuinely are not listed. Used by both create surfaces.

Note on Base's volatility: while verifying this, `topV4Pools(BASE)` started answering again and Base
volatile went from 0 to 37 pools, with stable still empty (`tried: ["explore", "topV4"]`). That is
the upstream flapping, not a change on our side — and it is the reason the message frames an empty
result as "none listed there yet" rather than anything more definite.
