# task_025 — find a wallet's managers through the Envelop oracle, keep the log scan as fallback

Goal: stop opening `/app` with a scan of the factory's entire history.

## Why

`useManagers` had one source: `fetchManagers` (`src/lib/data/managers.ts:64`) reads every
`EnvelopV2Deployment` from the factory's deploy block to `latest`, in 10 000-block chunks, 6 at a
time. The event carries **no owner topic** (`LPManagerFactory.sol:56`), so it cannot filter by
wallet at the RPC level — it pulls every deployment by everyone and then calls `ownerOf(1)` on each.

Measured (from the server, straight to the upstream; the browser is worse — extra hop through
`/api/rpc`, ~6 connections per origin, competing with the card reads):

| chain | range | `eth_getLogs` | waves of 6 | time |
|---|---|---|---|---|
| 1 Ethereum | 57 827 | 6 | 1 | — |
| 8453 Base | 348 294 | 35 | 6 | — |
| 130 Unichain | 697 360 | 70 | 12 | 1.45 s |
| 1301 Unichain Sepolia (the default chain) | 700 320 | 71 | 12 | — |
| 42161 Arbitrum | 2 785 133 | **279** | **47** | **5.5 s** |

And it grows on its own — Arbitrum gains ~35 calls per day. The chunk cannot be widened: the
upstreams for 130/1301/8453/42161 cap `eth_getLogs` at exactly 10 000 blocks (measured; only the
mainnet provider allows more, and mainnet needs 6 calls anyway).

## What changed

A manager **is** an Envelop wNFT — it emits `EnvelopWrappedV2` at initialize precisely so the oracle
indexes it — so "the managers this wallet owns" is a subset of "the 721 wNFTs this wallet owns",
which `GET /wnft/721/user/{chain_id}/{user_address}` answers in one request.

| File | Purpose |
|---|---|
| `src/lib/data/envelopOracle.ts` **(new)** | `indexedChains()` from the public `/health_oracle_tasks`, paginated `fetchUserWnfts()`, and a defensive `toDiscoveredManagers()`. |
| `src/app/api/managers/[chainId]/route.ts` **(new)** | `GET ?owner=0x…` → `{ source: "oracle" \| "unsupported", managers }`. |
| `src/hooks/useManagers.ts` | Oracle first; on `unsupported` the existing scan runs unchanged. Returns `{ managers, source }`. |
| `src/lib/data/managers.ts` | `DiscoveredManager`'s non-essential fields are optional; adds `filterToManagers`. |
| `config/chains.ts` | `contracts.multicall3` for Unichain and Unichain Sepolia. |

### Three decisions worth keeping

**Coverage is read, not hard-coded.** The oracle indexes 1, 10, 56, 42161 and 11155111 today — not
Unichain or Base, where the production managers actually live. `indexedChains()` reads that set from
the public health endpoint (cached an hour), so the chains Envelop is about to switch on start using
this path with no code change and no deploy.

**`unsupported` is not an empty list.** The route returns `unsupported` for an unindexed chain *and*
for any upstream failure, and the client treats only that as "go scan". An empty oracle answer is a
real result and is used as-is — conflating the two would either show "no managers yet" to someone who
has them, or send every wallet that owns nothing through the full scan for nothing. (Same failure
mode as task_021, where an empty discovery got cached like a good one.)

**The oracle's answer is a superset, so it is confirmed on-chain.** It returns every wNFT-721 the
wallet holds; a foreign wrap rendering as a manager card would break every read on it.
`filterToManagers` keeps only contracts whose `ORACLE_TYPE()` is 3000/3001, trusting the payload
where it already reported one, and batching the rest into a single multicall. Records whose product
is unknown keep it `undefined` rather than defaulting — the product picks the ABI for every later
write.

### The multicall3 fix

Unrelated to discovery but on the same page: Unichain and Unichain Sepolia were defined via
`defineChain` with no `contracts` block, and viem only coalesces reads into Multicall3 when the chain
definition names one — otherwise it silently falls back to one `eth_call` per read. So the batching
configured in `src/lib/wagmi.ts:34` was dead on the default chain and on Unichain: the `ownerOf`
sweep and every card read went out one at a time. Multicall3 is deployed at the canonical
`0xcA11bde05977b3631167028862bE2a173976CA11` on both (bytecode verified).

## Verification

Measured in a browser against the real manager `0x9f7E19B7A3fe5e767C515203446eb9A99A104970`, counting
requests per chain — one run covers both paths, since the app boots on 1301 and then switches to 130:

| chain | path | rpc calls | `eth_getLogs` | `eth_call` |
|---|---|---|---|---|
| 130 | oracle | **3** | **0** | 3, all via Multicall3 |
| 1301 | fallback (not indexed) | 73 | 71 | 0 |

- The oracle path was exercised against a local stub serving the documented shapes, including a
  foreign wNFT (USDC) in the same response: it was filtered out and exactly one manager rendered,
  `/manager/130/0x9f7E19B7…`.
- **Against the real API today every chain answers `unsupported`** — 403 on 1 and 42161 (the endpoint
  is not public yet), "chain not indexed" on 130/8453 — and the UI falls back and still finds the
  manager. So this ships safely before the endpoint opens, and starts paying off the day it does.
- Bad input: missing/invalid `?owner` and a non-numeric chain both 400.
- `npm run test:run` — 352 tests, including the mapper's fixtures and `filterToManagers`.

## Not in scope

Moving the fallback scan itself server-side with a cache (so Unichain and Base also get one request)
was considered and set aside. Adding `address indexed owner` to `EnvelopV2Deployment` would make the
scan a single topic-filtered query, but it needs a factory redeploy and still leaves old events
without the topic, so both paths would have to stay.
