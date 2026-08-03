# task_047 — Stop the log scans rate-limiting us out of our own provider

## Why

Instrumenting `/api/rpc` for [task_046](task_046_rpc_proxy_hardening.md) turned up something worse
than the missing hardening it was meant to size. Of 402 measured requests, **92 came back HTTP 429** —
the provider throttling us. Not from an attacker. From one person clicking one button.

| source | trigger | requests | peak in 1 s | 429s |
|---|---|---:|---:|---:|
| browser | one *Load history* click | 183 | **95** | 57 |
| mcp | one `list_operators` call | 102 | 19 | 35 |

`src/lib/wagmi.ts:29-37` already documents the provider capping us at 50 req/s — that comment was
written after an observed QuickNode 429, and the multicall batch window exists because of it. The log
scans never got the same treatment.

**This is a correctness bug, not a performance nit.** `scanLogRange` retries a failed span once and
then *skips* it, setting `truncated` (`src/lib/data/logScan.ts:77-87`) — behaviour added deliberately
in task_045 so one transient hiccup could not blank a manager list. Under self-inflicted 429s that same
tolerance means **position history and operator lists can render silently incomplete**, with nothing to
show for it but a "scan window capped" caveat (`PositionCard.tsx:368-370`) that blames the wrong thing.

## Root cause

`fetchPositionHistory` (`src/lib/data/positionHistory.ts:112-201`) multiplies concurrency four ways:

* `:125-129` — **three** `scanLogs` concurrently via `Promise.all`, each running `scanLogRange` at
  `DEFAULT_CONCURRENCY = 6` (`logScan.ts:43`) → up to **18 `eth_getLogs` in flight**
* `:165` — a **fourth** scan (`ALLOCATED`) over the same range, sequentially after those three
* `:172` — `Promise.all` over up to `MAX_OPEN_TXS = 25` `getTransaction` — unbounded fan-out
* `:189-197` — `Promise.all` over one `getBlock` per distinct event block — unbounded fan-out

`fetchOperators` (`operators.ts:30-33`) and `fetchManagers` (`managers.ts:74-77`) share the same
scanner, so they inherit the same behaviour on a range-limited RPC.

### Why the obvious fix is wrong

task_046 proposed "drop the default concurrency to ~3". **That arithmetic does not work.** Concurrency
`N` at latency `L` issues `N/L` requests per second, and the measured p50 during the burst was 11 ms:

| in flight | at 11 ms | at 250 ms |
|---:|---:|---:|
| 18 (today) | 1636/s | 72/s |
| 6 | 545/s | 24/s |
| 3 (the proposed fix) | 272/s | 12/s |

A concurrency cap is not a rate cap. Worse, 429s are *fast* rejections, so being throttled makes the
loop re-fire sooner — and `logScan.ts:81-83` retries with **no delay at all**, straight back into the
same wall. That feedback loop is what turned a rate limit into a truncated scan.

Corroborating evidence that the real ceiling is below 50/s: MCP peaked at only **19 req/s and still
took 35× 429**. That points at credit metering rather than a flat request cap, with `eth_getLogs`
priced high. So any number in this task is a hypothesis — the design makes it self-correcting, and the
re-measurement in [Verification](#verification) is the acceptance gate, not a formality.

---

## What to build

### 1. `src/lib/data/rpcBudget.ts` (new) — a shared rate budget

A **token bucket (requests/second) plus an in-flight cap**, at module scope so one instance governs
every scan in the process.

```ts
rpcBudget.run(task)                   // one leaf RPC call under the budget
rpcBudget.map(items, fn, localLimit)  // ordered, concurrency-limited Promise.all
rpcBudget.penalize()                  // provider pushed back → halve the rate for a cooldown
isRateLimited(err)                    // 429 / 413 shaped
```

Put it in `src/lib/data/`, **not** `src/lib/server/`: it has to ship in the client bundle *and* in the
MCP esbuild bundle, and `src/lib/data/**` is inside the coverage gate.

**Defaults, with the reasoning recorded in comments so a re-tune is informed:**

| constant | value | why |
|---|---:|---|
| `DEFAULT_RATE` | 20/s | The number task_046 proposes for the proxy limiter, so client and server agree. Ordinary screens peak at ≤10/s and are *not* under this budget (that is wagmi's Multicall3 traffic), so worst case ~30/s against a 50/s ceiling. **This is the knob to re-tune if 429s persist.** |
| `DEFAULT_BURST` | 8 | A short scan should still feel instant. Every existing unit test issues ≤10 calls. |
| `DEFAULT_MAX_IN_FLIGHT` | 6 | Deliberately the same 6 as today, so the diff tells the truth: 6 was never the problem — 6 **per call** × three concurrent scans, with no rate cap, was. |

**Ordering.** `map` must be an index-keyed worker pool (`out[i] = await fn(items[i], i)`), not
`Promise.all` over slices. Results then come back in input order regardless of completion order —
*stronger* than today's guarantee, which holds only because batches are serialised. This preserves
`scanLogRange`'s contract (`logScan.ts:10-11`), which `operators.ts` relies on to fold last-wins.

**`localLimit`** bounds how many waiters one scan parks in the shared queue, so an 810-span factory
scan cannot starve a concurrent operators scan behind it.

**`penalize()`** — on a rate-limit-shaped error, drop tokens to 0 and halve the rate for ~5 s, then
recover. About 15 lines, and the difference between "we guessed 20/s" and "the process finds the real
ceiling". Ships in this commit, not later.

**Deadlock safety**, enforceable by inspection because there are only three call sites:

1. A permit is only ever taken around a **leaf** RPC call — `budget.run(() => client.getLogs(...))`,
   never around `scanLogRange` itself. Nesting `run` inside `run` is the only way to deadlock a bounded
   budget, and no such call site exists.
2. Release in `finally`, so a rejection releases identically to a resolution.
3. The retry delay sits **between** two sequential `run` calls, never inside one.
4. **No acquire timeout**, deliberately: timing out would drop a span and set `truncated`, resurrecting
   the exact silent-incompleteness bug being fixed. The hang backstop belongs in the transport and in
   task_046's 15 s `AbortSignal.timeout`. Say so in a comment so nobody "improves" it later.

**Per-process is the right granularity, and it is verified**: `scanLogRange` is imported only by
`useOperators.ts:9`, `useManagers.ts:7`, `usePositionHistory.ts:6` (all `"use client"`) and
`mcp/reads.ts:5`. No route handler touches it — `/api/managers` goes through `envelopOracle.ts`. So:
one instance per browser tab, one per MCP process. N open tabs multiply the budget; the backstop for
that is the proxy limiter in task_046, and the comment should say so.

**One env knob, MCP only:** `RPC_BUDGET_RPS` (`0` = unlimited), because an operator may point MCP at a
local node with no limit or a free tier well below 20/s. Read it behind a `typeof window` guard with a
dynamic key so Next never inlines it and the browser always takes the default.

### 2. `src/lib/data/logScan.ts` — wire the budget in

* Wrap all three issue points in `budget.run`: the small-range short-circuit (`:52-54`), the
  `tryFullRange` attempt (`:56-62` — the request that earns a 413 on Base/Arbitrum, and must still be
  counted), and each span inside `runSpan` (`:77-87`).
* Replace the batch loop (`:89-96`) with `budget.map(ranges, runSpan, concurrency)`.
* Add a **retry delay with jitter** in `runSpan`, held *outside* both `run` calls, and call
  `budget.penalize()` when the failure is rate-limit-shaped.
* `tryFullRange`, `maxChunks` and the retry-once-then-skip semantics are otherwise unchanged.

**Keep `DEFAULT_CONCURRENCY` at 6, repurposed.** It stops being a safety knob and becomes a fairness
knob — how many spans one scan keeps queued against the shared budget. Rewrite its doc comment at
`:24`: the current text ("few enough not to trip a per-second rate limit") is precisely the belief the
measurement disproved. Keeping the option also means **all 9 existing tests pass unedited**, including
the one that passes `concurrency: 6` explicitly.

**`operators.ts` and `managers.ts` inherit the fix with zero source changes** — one function edit
covers all three callers.

### 3. `src/lib/data/positionHistory.ts` — four scans into one

All four events share `address: manager` and the same block range, and `topics[0]` is an OR list, so
viem's plural `events` fetches them in **one** `eth_getLogs`:

```ts
client.getLogs({ address: manager, events: [FEES_COLLECTED, REINVESTED, RECENTERED, ALLOCATED], fromBlock, toBlock })
```

Two details from viem's source, both load-bearing and both verified before writing this:

* `getLogs.ts:168` passes `args: undefined` when `events` is plural, so **the salt is not filtered
  upstream**. Filter it yourself on `topics[1]` — all three salt-keyed events have `salt` as their only
  indexed parameter, so it always sits in topic position 1.
* **Do not pass `args: { salt }` with plural events.** `includesArgs` (`parseEventLogs.ts:238-241`)
  does `inputs.find(i => i.name === key); if (!input) return false`, and `Allocated` has no `salt`
  input — so every `Allocated` log would be silently dropped, taking the entry basket with it.
* `parseEventLogs.ts:191` returns `{ ...event, ...formattedLog }`, so `blockNumber` stays a `bigint`
  and `topics`/`transactionHash` survive. `RawLog` (`:51`) and `safeDecode` (`:203-210`) keep working
  unmodified.

Then: demux by `topics[0]` in one pass (the three existing loop bodies move in verbatim), delete the
second scan at `:165`, and bound the two remaining fan-outs with `rpcBudget.map` — `getTransaction`
(`:172`; `map` preserves index order, so `entry.block` is still the *first* matching tx's block) and
the `getBlock` timestamps (`:189-197`). Inside a `map` callback do **not** also call `run` — that is
the one context where nesting would deadlock.

Effect on the measured burst, before the limiter does anything:

| | today | after |
|---|---:|---:|
| log scans | 4 × ~35 spans = 140 | 1 × ~35 = 35 |
| doomed full-range 413s | 4 | 1 |
| block search + tx + timestamps | ~43 | ~43 |
| **total** | **~183** | **~79** |

Worst case under `MAX_CHUNKS` drops from 800 requests to 200.

**Two behaviour changes to note in the commit message.** Same-block events now sort in on-chain order
rather than grouped by kind (today they are pushed fees→reinvest→recenter→open and `sort` is stable);
that is arguably more correct and may move a visual snapshot. And `MAX_CHUNKS = 200` now bounds one
scan instead of four — identical coverage, a quarter of the worst-case requests.

### 4. Rejected, so nobody re-proposes them

* **Lowering `DEFAULT_CONCURRENCY` alone** — see the arithmetic above. If one line of this task
  survives, make it that one.
* **Serialising the three scans** — moot once they are one request, and it would have made a
  user-facing button 3× slower to fix a problem that was never about parallelism between them.
* **Raw `client.request({ method: "eth_getLogs" })` with hand-built topics.** It keeps the on-chain
  salt filter, but bypasses `formatLog`, so `blockNumber` comes back as a hex string and `:142`,
  `:182`, the sort at `:198` and `charts/feeEvents.ts` break subtly. It also needs `request` added to
  the structural `HistoryClient` type (`:22-27`), whose entire purpose is to stay minimal and dodge
  viem's `PublicClient` generic union. Saves tens of kilobytes. No.
* **Per-chain budgets.** Real plumbing cost (`scanLogRange` has no chain id) and no measured benefit:
  the browser scans one chain at a time by design (`useManagers.ts:19-22`) and MCP tools are
  single-chain. Revisit only if a multi-chain scan appears.
* **Caching a "this provider is range-limited" verdict** to skip the doomed `tryFullRange` 413. One
  request out of ~79, and a per-process boolean is wrong across five chains.

---

## What History actually needs — the data contract

Written so the Envelop oracle team can implement this without reading anything above. Today the oracle
(`GET api.envelop.is/v2/managers/{owner}`, see `src/lib/data/envelopOracle.ts`) indexes **proxy
deployments only** — not operation events. Serving position history is a new ask, and the point of
writing the contract down is to make the ask precise and small.

### The minimal field set the UI truly consumes

Traced through every consumer: `PositionCard.tsx`, `lib/charts/feeEvents.ts`, `lib/charts/steps.ts`,
`lib/charts/diverging.ts`.

```
lifetimeFees0, lifetimeFees1   // Σ FeesCollected.fees0/1 for this salt
entry: { amount0, amount1 }    // the opening basket
events[]: { kind, time }       // kind: "open" | "fees" | "reinvest" | "recenter"
        + { fees0, fees1 }         when kind === "fees"
        + { tickLower, tickUpper } when kind === "recenter"
truncated                      // an index would always answer false
```

**Fetched today and read by nothing:** `HistoryEvent.block`, `.tx`, `.addedLiquidity`, `.liquidity`,
and `entry.block`. (`block` is used only internally for sorting and timestamp lookup; `entry.block`
only to place the synthetic "open" marker on the timeline — an indexer would supply its `time`
directly.) Everything else the card renders — current amounts, decimals, USD prices — comes from the
live lens read and the price source, **not** from history.

So the whole feature reduces to: per-salt lifetime fee totals, an opening basket, and a timestamped
list of fee-collects, recenter ranges, reinvest markers and one "opened" marker.

### Why an indexer is the right home, in one fact

`Allocated(uint256 legs)` carries **no salt** and no indexed parameters. The opening basket therefore
cannot be read from an event at all — it is recovered by **decoding the `allocate` calldata** of the
transactions in the position's block window (`positionHistory.ts:5-10`, `:164-185`), summing
`amount0Desired`/`amount1Desired` over the legs whose salt matches.

That means the client fetches up to 25 transactions and ABI-decodes each one, just to learn two
numbers. An indexer has the calldata in hand at index time and does it once, at write. **This is the
single most expensive and most awkward part of the feature, and it is nearly free on the indexing
side.** It is the strongest argument for moving History off-chain, and it is worth leading with when
raising this upstream.

Secondary benefits: `truncated` disappears entirely (an index has full history, so the "scan window
capped" caveat and its distorted fee totals go away), and the `MAX_CHUNKS` ceiling — 200 × 10 000 =
2 M blocks, **under a week on Arbitrum** — stops silently bounding how far back a position can be read.

### The endpoint — shipped 02.08.2026, live on prod

Built as `apiservice` task 008 on top of `grabber` task 056. **Public, no `Authorization` header.**

```
GET https://api.envelop.is/v2/managers/{chain_id}/{manager_address}/history?salt=&page=&size=
GET https://stage.api.envelop.is/v2/managers/{chain_id}/{manager_address}/history?salt=&page=&size=
```

Machine-readable spec: **https://api.envelop.is/openapi.json** (`operationId: v2_manager_position_history`),
rendered at https://api.envelop.is/docs. The docstring there is the authoritative contract; this
section is the client-side reading of it.

**Granularity moved from position to manager.** This section originally proposed
`/v2/positions/{chainId}/{manager}/{salt}/history`; what shipped is keyed by manager and returns an
**array** of the objects below, because a manager card shows several positions at once and per
position would be N requests per screen. `?salt=` narrows it to exactly one and is the direct
equivalent of the proposal.

```jsonc
[{
  "chain_id": 42161,
  "manager_address": "0x60723973…",
  "salt": "0x8cd1b9d4…",               // bytes32
  "pool_id": "0x70bf44c3…",            // NEW - see below
  "opened_at": 1784711609,             // unix s, NULLABLE; the synthetic "open" marker
  "entry_amount0": "7274",             // NULLABLE - see below
  "entry_amount1": "4758831",
  "lifetime_fees0": "0",               // never null
  "lifetime_fees1": "0",
  "events": [
    { "kind": "open",     "time": 1784711609 },
    { "kind": "fees",     "time": 1784720000, "fees0": "100", "fees1": "200" },
    { "kind": "recenter", "time": 1784726900, "tick_lower": 53400, "tick_upper": 75300 },
    { "kind": "reinvest", "time": 1784730000 }
  ]
}]
```

Ordering: ascending by `(block, log_index)`, and the `open` marker is always first. Unknown fields are
ignored by the client, so the index may return more without a client release. Paging (`page` from 1,
`size` default 20 / max 100) applies to **positions, never to events** — an event list is never cut,
which is the whole point of replacing the scanner.

Four things differ from what this section originally asked for, and each changes client code:

* **`pool_id` is new, and for a Volatile manager it is the only place that link exists.** There the
  salt is chosen by the caller and no manager event emits the `salt → poolId` pair. `PositionCard`
  derives it locally today (`poolIdOf(p.key)`); on the oracle path it can be taken straight from here.
* **`entry_amount0/1` may be `null`, and that is not zero** — it means the price to split the
  liquidity by was unavailable at that block. Render the IL block only when both are present, the same
  way it is suppressed today when `entry` is absent. `lifetime_fees0/1` are never null: no fee events
  means exactly `"0"`.
* **`time` and `opened_at` are nullable.** There is no block timestamp in the oracle's LP tables; times
  are interpolated from `public.chain_time`, which has a feed only for chains **1 and 42161**. On
  130 / 1301 / 8453 every timestamp comes back `null` and the `open` marker is omitted entirely —
  `feeEvents.ts` already counts a falsy `time` into `omitted`, so this degrades the way it already
  does, but on those three chains the chart is empty until the oracle's time grabbers are switched on.
* **`entry_amount0/1` read lower than what the scanner computes, by design.** The index sums what the
  allocate transactions actually deployed; `positionHistory.ts:164-185` sums `amount0Desired` /
  `amount1Desired` from calldata, i.e. an upper bound. A gap in that direction is expected. A gap in
  the other direction is a bug.

`truncated` is not returned at all — an index has full history, so on the oracle path the field is
simply absent and should be treated as `false`.

### The client contract — three-valued, not two

`src/app/api/managers/route.ts:13-16` already learned half of this lesson for the manager list, and the
comment there is worth quoting because History has the same trap:

> `unsupported` means "this route could not answer — go scan the logs"; an empty `managers` array with
> `source: "oracle"` is a real answer meaning the wallet owns none. Collapsing the two would either
> tell people they have no managers when the oracle is down, or run the expensive scan for everyone who
> genuinely has none.

History needs **three** states, because it keeps one the manager list does not have:

| state | meaning | UI |
|---|---|---|
| `source: "oracle"` | authoritative, complete | render; no caveat |
| `source: "oracle"`, `events: []` | a real answer — position has no history yet | render "no activity yet", **do not** fall back |
| `source: "unsupported"` | index cannot answer (down, chain not indexed, position unknown) | fall back to the on-chain scan |
| on-chain fallback, `truncated: true` | scan window capped | render with today's "some earlier history may be omitted" caveat |

A position that genuinely has no events yet and an index that is down must not look the same, or every
freshly-opened position triggers the 79-request scan this task just finished shrinking.

**How the shipped endpoint expresses that**, since it has no `source` field of its own — the proxy
route has to map status codes onto it:

| HTTP | meaning | maps to |
|---|---|---|
| `200` with rows, or `200 []`, or `events: []` | a real answer: the manager is known, this is all the index has | `source: "oracle"` — render, **do not** fall back |
| `400` | chain has no LP indexing (body lists the ones that do) | `source: "unsupported"` |
| `404` | address is not a known LP manager, or this manager has no position under that `salt` | `source: "unsupported"` |
| `500` | index could not answer | `source: "unsupported"` |

The asymmetry is deliberate on the oracle side: every error routes here to the scan, so an error is
always recoverable. The one unrecoverable answer is a false `200 []`, which is why the endpoint
rejects an unindexed chain and an unknown manager instead of returning an empty array for them.

### The client side — built 02.08.2026

* `src/app/api/managers/[chainId]/[manager]/history/route.ts` — the proxy. Maps the status codes
  above onto `{ source, positions }` so the browser never talks to `api.envelop.is` directly.
  Caching follows `/api/pools/[chainId]` (`unstable_cache` + tags + an in-process `lastGood`) with
  one deliberate difference: an **empty answer IS cached** here, because a manager with nothing
  indexed is a real state rather than a flapping upstream. Only a *transient* failure may be served
  from `lastGood`; a 400/404 never is, since "not indexed" and "unknown manager" are answers.
* `src/lib/data/positionHistoryOracle.ts` (server) and `positionHistoryApi.ts` (browser) — the two
  halves of the mapping, decimal strings preserved end to end and anything that is not a plain run of
  digits dropped rather than coerced, because every one of them ends in `BigInt()`.
* `usePositionHistory` — oracle first, scan as fallback, manual trigger and query keys unchanged.
  The oracle query is keyed `["managerHistory", chainId, manager]`, so **every card on a manager page
  shares one request** and one card's click serves the rest.
* The discriminator is whether the index returned an entry for **this salt**. An entry with an empty
  `events` is a real answer (a position that exists has at least its `open` marker). A missing salt
  is not: the grabber may not have caught up with a position opened seconds ago, so that falls back.

Cross-check while both paths are alive: `lifetimeFees0/1` must match exactly. The first real
`FeesCollected` on 42161 landed the same day (`0.00000041 WBTC + 0.0219 USDC` on salt `0x8cd1b9d4…`),
and the card renders it from the index — so the comparison is now possible and worth doing on the
next collection.

---

## Measured — 02.08.2026

Rig: `e2e/rpc-scenarios.mjs` against `npm run start:e2e`, driven at the reference Volatile manager
(`RPC_SCENARIO_CHAIN=42161 RPC_SCENARIO_MANAGER=0x60723973…64b`), read with
`node scripts/rpc-stats.mjs <log> --phases <scenarios-stdout>`.

| scenario | before (audit) | after oracle path | after `rpcBudget` |
|---|---:|---:|---:|
| position-history requests | 183 | **4** | 4 |
| position-history peak/s | 95 | **3** | 3 |
| position-history 429s | 57 | **0** | 0 |
| manager-operators requests | — | 524 | **434** |
| manager-operators peak/s | — | 89 | **32** |
| manager-operators non-2xx | — | 91 (429, 413) | **1 (413)** |
| whole-run peak/s | 95 | 89 | **32** |
| whole-run non-2xx | 92 | 91 | **1** |

**The gate passes: zero 429s, and the single remaining non-2xx is the one deliberate `tryFullRange`
413.** The `position-history` scenario now issues no `eth_getLogs` at all — its four requests are the
page's own reads, and the history itself comes from one call to the proxy.

Peak lands at 32/s rather than the ~25 the design aimed for, and that is expected arithmetic rather
than a miss: a 20/s bucket with a burst of 8 can issue 28 in the first second, and the page's wagmi
Multicall3 traffic is deliberately not under this budget. The number to watch is the 429 count, which
is what `penalize()` steers on.

Both bursts were real and they had different causes, which is why both fixes were needed: history was
**four salt-filtered scans plus two unbounded fan-outs**, now one indexed request; operators is a
single genuine scan of a long range, which no endpoint removes — only pacing does.

---

## Verification

### Fix the measurement rig first, or the "after" number is a lie

Two changes in `e2e/rpc-scenarios.mjs`, both rig-only:

* `MANAGER` and the chain are hardcoded to a **mainnet** manager (`:14-16`), where the *Load history*
  button does not exist — the scenario currently prints "no Load history button" and measures nothing.
  Make them env-overridable (`RPC_SCENARIO_MANAGER`, `RPC_SCENARIO_CHAIN`), defaulting to today's
  values, so before/after compare the same position.
* `settle(p, 25_000)` (`:126`) is too short once requests are paced: late requests would land after the
  browser context closes and go uncounted. Raise to 45 s.

### Run it

```bash
npm run build:e2e
RPC_METRICS_LOG=/tmp/rpc-after.jsonl npm run start:e2e            # terminal 1
RPC_SCENARIO_CHAIN=42161 RPC_SCENARIO_MANAGER=0x467A9803a6DB51EfBEf9CDA3837750264D86fa41 \
  node e2e/rpc-scenarios.mjs                                      # terminal 2
node scripts/rpc-stats.mjs /tmp/rpc-after.jsonl --label "after burst fix"
```

Kill any stale server on `:3210` first — a plain `npm run build` overwrites the `build:e2e` output and
`playwright.config.ts` reuses an existing server, so a stale one quietly serves the wrong bundle. (This
cost 40 minutes during task_045; see `docs/audit-2026-08.md`.)

For MCP, `mcp/chain.ts` already wires the same recorder and `scripts/rpc-stats.mjs` splits on `src`, so
MCP traffic reports separately.

### Pass/fail, read straight off the report

| metric | before | required after |
|---|---|---|
| `non-2xx responses` | 92 (429, 413) | **row absent, or 413-only — zero 429s. This is the gate.** |
| peak requests in any 1 s | 95 browser / 19 mcp | ≤ ~25 on both |
| position-history requests | 183 | **< 90** |
| mcp `list_operators` requests | 102 | ~102 (nothing to merge; the win is 35 fewer 429s) |

**If 429s persist at 20/s** — a live possibility given the MCP data — the response is not to redesign.
Drop `DEFAULT_RATE` to 8, re-run, bisect. `penalize()` firing is observable as a measured peak *below*
the configured rate; that is the signal to trust.

### Tests

All 9 in `logScan.test.ts` and 6 in `operators.test.ts` must pass **unedited** — notably the
ordering-under-concurrency test (`:33-41`, which deliberately resolves early spans last) and the
retry-succeeds / retry-fails-and-skips pair (`:60-83`).

Set `RPC_BUDGET_RPS=0` in `vitest.setup.ts` so existing suites stay fast and deterministic — they test
scan *semantics*, not rate. Budget behaviour is tested against explicitly constructed instances with
`vi.useFakeTimers()` (which mocks `Date.now`, making the token bucket fully deterministic).

New — `src/lib/data/rpcBudget.test.ts`:
* in-flight cap never exceeded, including **two concurrent `map`s on one budget** — that is the
  regression test for the actual bug
* token bucket paces issuance; `rate: 0` disables everything and schedules no timers
* `map` preserves input order under out-of-order completion, and respects `localLimit`
* a rejecting task rejects `run` **and releases the permit**; `stats().inFlight === 0` afterwards
* `penalize()` halves issuance for the cooldown, then recovers
* `isRateLimited` recognises `{ status: 429 }`, `{ status: 413 }` and a "too many requests" message,
  and rejects an ordinary `Error`

Added to `logScan.test.ts`: two concurrent `scanLogRange` calls sharing an injected budget stay under
its cap (today's code would show 12); the retry pauses before re-issuing; a rate-limited failure calls
`penalize()`.

Added to `positionHistory.test.ts` — **`fetchPositionHistory` has no coverage at all today**, only
`blockAtTime` and the IL helpers, and this is exactly the change that needs it:
* `getLogs` called **once** for a small range, with `events.length === 4` and **no `args` key** (the
  `includesArgs` trap)
* demux with two different salts in one response: only ours contributes to `lifetimeFees0/1`, both
  `Allocated` logs feed the entry basket
* entry basket sums across legs and `entry.block` is the **first** matching tx's block
* `truncated` propagates from the scan and from `allocLogs.length > MAX_OPEN_TXS`
* the `getTransaction`/`getBlock` fan-outs stay under an injected budget's cap

Plus the standard gate: `npm run lint`, `typecheck`, `coverage` (85% over `src/lib/**`), `next build`,
and `cd mcp && npm run typecheck && npm run selftest && npm run check:skill && npm run build`.

Finally `npm run test:visual` — the visual suite reads live chain data through this exact path, so a
truncation regression or the same-block ordering change surfaces as a diffed screenshot rather than as
silence.

## Not this task

`managers.ts:74-77` passes no `maxChunks`, so the Base factory scan is genuinely ~810 spans (~40 s
under a 20/s budget) and Arbitrum is worse. The shared budget stops it stampeding, but the *volume*
stands. Its real answer is the oracle path (`/api/managers`), not concurrency tuning — the same
argument as the History section above, for the same reason. Capping it instead would mean showing an
incomplete manager list, which is worse than a slow one.

---

## The MCP half — closed 03.08.2026

The web app was fixed and deployed on 02.08, but the MCP server ships as its own npm package built from
a tag, and the only tag was `mcp-v0.5.0` (`acfccc5`, 30.07) — four days before `rpcBudget` existed. So
every MCP user still had the unpaced scans this task measured at **102 requests / 19 per second / 35×
HTTP 429** for one `list_operators`. Half the task was done and shipped; the other half was done and
not shipped, which looks identical from the outside.

A pre-release audit (10 agents, 4 axes, every finding adversarially re-checked; 46 of 50 survived) said
not to publish as-is, and the reason is specific to *this* release: three blockers fire exactly when a
provider throttles, i.e. in the condition the release claims to fix.

Shipped in `mcp-v0.6.0` / skill `3.3.0`:

* **The provider API key stopped leaking into the transcript.** Any unmapped RPC error returned viem's
  raw `.message`, which carries `URL: …` with the key in the path.
* **`execute_*` is no longer replayable.** A throw after the node accepted the transaction left the
  intent live; the agent's documented reaction is to retry, and the retry sent a second real one.
* **`list_operators` and the new history fallback are paced** by the shared `rpcBudget`, which is the
  original point of this task.
* **`get_position_history`** — the agent can finally answer "how much has this earned". It could only
  see `fees0/fees1`, which are *uncollected* and reset by every claim/reinvest/recenter.

Two gates were added so the shipped-vs-fixed gap cannot reopen silently: `ci-publish.sh` refuses a tag
that is not an ancestor of `master` and runs the root test suite (a tag pipeline runs neither `test` nor
`mcp-typecheck` — both gate on `$CI_COMMIT_BRANCH`, which a tag has not got), and `skill.check.ts` fails
when a published skill version's bytes change.

All three follow-ups from that audit are now closed too:

* **`mcp/` has a test suite** — 103 tests, wired as a second vitest project (Node, not jsdom) sharing the
  app's aliases so it can reach the `src/lib/**` half the bundle inlines.
* **`list_operators` surfaces `truncated`.** `fetchOperators` returns `{ operators, truncated }`; the
  tool adds a warning and the web operators page a notice. The fold is last-write-wins, so a span
  dropped under throttling that held `OperatorSet(op, false)` was reporting a **revoked** operator as
  active — on the screen where someone decides whether to revoke one.
* **`execute_*` is serialized per chain.** Three concurrent calls used to each check the ops/hour limit
  against the same pre-broadcast list, and each simulate against a state none of the others had changed
  yet. `chain.ts` had already claimed "the server executes intents one at a time" as the justification
  for its nonce handling; now that is true.

Each fix was checked by reverting it and confirming the new tests fail — three cases for the replay
guard, two for the concurrency lock.
