# task_046 — Harden the /api/rpc JSON-RPC proxy

## Why

`src/app/api/rpc/[chainId]/route.ts` is 35 lines and forwards **any** JSON-RPC body, verbatim, to a
paid upstream provider:

```ts
const body = await req.text();
const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body });
```

No method allowlist. No body-size limit. No batch-size limit. No upstream timeout. No rate limit.

It is also the single hottest path in the product — every read on every screen goes through it
(`src/lib/wagmi.ts:9` points all five chains' transports at it), which is exactly why it was built:
the provider URLs carry secrets and must stay server-side. That part works. The problem is that a
same-origin proxy with no policy is, to anyone who reads the network tab, a **free public RPC
endpoint funded by our provider quota**, reachable with one `curl`.

Raised by the 2026-08 audit ([`docs/audit-2026-08.md`](../docs/audit-2026-08.md), "Already at or above
benchmark") and deliberately left out of task_045 — it is a security change, not a duplication cleanup,
and folding it into that sweep would have buried it.

### What is actually exposed

* **Arbitrary methods.** `eth_sendRawTransaction` is reachable, so the endpoint can be used to
  broadcast someone else's pre-signed transactions with our quota and our IP. Nothing in the app needs
  this: the injected wallet broadcasts through its own transport, and this proxy only ever backs
  wagmi's **public** client. Likewise `debug_*` / `trace_*` — whether those work depends on the
  provider plan, and we should not be finding out empirically in production.
* **Quota drain.** `src/lib/wagmi.ts:29-37` documents that QuickNode 429s us at 50 requests/second and
  that the multicall batch window exists to stay under it. An unauthenticated caller can trivially
  exceed that, and the failure mode is the whole app degrading for real users.
* **Unbounded work per request.** A JSON-RPC **batch** is a plain array; one POST can carry thousands
  of calls and is forwarded whole. `eth_getLogs` over a genesis-to-head range is one small request that
  costs the provider (and our latency budget) enormously.
* **No upstream timeout.** `fetch` without a signal waits indefinitely. A hung provider pins a
  connection in the single container until something else gives up.

### What is NOT the problem

Worth stating so the fix does not go after the wrong thing:

* **CORS is not a control here.** There are no CORS headers, so a browser blocks cross-origin *reads* —
  but `curl` and any server-side caller ignore CORS entirely. Do not "fix" this with an `Origin` check
  and consider the job done; an `Origin` header is caller-supplied. It is worth rejecting obviously
  foreign origins as cheap noise reduction, never as the boundary.
* **The chain id is already allowlisted.** `RPC_ENV_BY_CHAIN_ID[chainId]` fails closed for anything
  unknown (`:11-14`). That part is fine.
* **Secrets do not leak.** The upstream URL is never echoed; only the provider's response body is
  passed through. Keep it that way — see the error-shape note below.

## Scope

Work on a branch off `master`, one commit, `#46` in the message.

### 1. Method allowlist (the core of the task)

Default-deny. Parse the body as JSON, reject anything that is not a JSON-RPC request object or array of
them, and check every `method` against an allowlist.

Starting list, derived from what the code actually calls — `useReadContract` ×18, `useReadContracts`
×14, `useToken` ×18, `useWaitForTransactionReceipt` ×9, `useBalance` ×6, plus the direct
`getLogs`/`getBlock`/`getBlockNumber`/`getTransaction`/`getTransactionReceipt`/`multicall` sites:

```
eth_chainId, eth_blockNumber, eth_call, eth_getBalance, eth_getCode,
eth_getLogs, eth_getBlockByNumber, eth_getBlockByHash,
eth_getTransactionByHash, eth_getTransactionReceipt, eth_getTransactionCount,
eth_estimateGas, eth_gasPrice, eth_maxPriorityFeePerGas, eth_feeHistory,
net_version, web3_clientVersion
```

**Do not ship this list on faith.** viem picks methods at runtime (fee estimation and
`waitForTransactionReceipt` in particular vary by transport and chain). Land it in two steps:

1. First deploy logs a warning and **still forwards** on a non-allowlisted method, recording
   `{ chainId, method }`. Exercise every screen — landing, `/app`, create (both products), deposit,
   allocate, withdraw, operators, position history, and a real write through to confirmation — on at
   least two chains including an OP-stack one.
2. Read the warnings, fold in whatever legitimately appeared, then flip to deny.

`eth_sendRawTransaction` stays off the list. If a future feature needs the app to broadcast, that is a
deliberate decision with its own review, not something that arrives by default.

### 2. Request bounds

* **Body size** — reject over ~256 KB (`content-length`, and re-check the actual read; the header is
  caller-supplied). A legitimate multicall aggregate is well under this.
* **Batch length** — cap the array at ~64 entries. wagmi aggregates reads into Multicall3 `eth_call`
  rather than JSON-RPC batches (`wagmi.ts:38`), so real traffic is mostly single-call; the cap exists
  to bound the worst case, not to shape normal use.
* **`eth_getLogs` span** — reject a request whose `toBlock - fromBlock` exceeds the chunk size the app
  itself uses (10 000, `src/lib/data/logScan.ts`). Every caller in the codebase already chunks to that,
  so this rejects nothing we send.

### 3. Upstream timeout

`AbortSignal.timeout(...)` on the `fetch`, ~15 s — comfortably above a slow `eth_getLogs` chunk and far
below "forever". Return 504 on abort. Keep the error body shape identical to a normal JSON-RPC error so
viem surfaces it as an RPC failure rather than a parse error.

### 4. Rate limiting

**A per-instance in-process limiter is genuinely correct here**, and that is worth knowing before
reaching for Redis: `docker-compose.yaml` runs exactly one container (`container_name: unisafe_prod`,
no replicas), so one process sees all traffic. `src/app/api/pools/[chainId]/route.ts:22` already uses an
in-process `Map` for the same reason.

* Key on the client IP from `x-forwarded-for` — but read it as *Cloudflare/Traefik* set it, and prefer
  `cf-connecting-ip`. Note that the header is spoofable by anything that can reach the container
  directly; it is only trustworthy because Traefik is the sole ingress. Say so in a comment.
* Budget: pick something that cannot starve a real user. One manager page cold-loads on the order of
  tens of requests, and `useManagers.ts:17` notes ~279 `eth_getLogs` on Arbitrum for a full scan. A
  fixed per-second cap would break that scan; a token bucket sized per-minute with burst is the right
  shape. Derive the number from a measured cold load, do not invent it.
* Return 429 with `retry-after`, as a JSON-RPC error object.

Then decide, explicitly, what *also* belongs at the Cloudflare edge: unisafe is proxied through CF, so
a WAF rate-limiting rule on `/api/rpc/*` costs nothing and stops abuse before it reaches the origin. The
in-process limiter is the backstop that survives a CF misconfiguration; the edge rule is the one that
saves the container from ever seeing the traffic. Do both, and record the CF rule in `DEPLOY.md` — an
edge rule that exists only in someone's dashboard is not a control, it is a rumour.

### 5. Observability

Log rejections (method, chain, reason, truncated IP) at a level the deploy host actually keeps — the
compose logging block caps at 200 KB × 10 files, so this must be terse and must not log bodies. Without
this, the allowlist's first false positive is indistinguishable from an app bug.

## Verification

* Unit tests on the pure parts (`src/lib/server/rpcPolicy.ts` or similar — keep the policy pure and
  testable, the way `lib/withdrawIdle.ts` and `lib/server/chainRoute.ts` are, so it lands inside the
  85% coverage gate): allowlisted method passes; `eth_sendRawTransaction` is rejected; a batch mixing
  allowed and denied methods is rejected whole; an oversized batch, an oversized body and a too-wide
  `eth_getLogs` are rejected; a malformed body is a JSON-RPC parse error, not a 500.
* `curl` against a local `npm run start` proving `eth_sendRawTransaction` and `debug_traceTransaction`
  are refused while `eth_chainId` succeeds.
* **The whole app still works**, which is the real risk of this change. `npm run build:e2e` +
  `npm run test:visual` — the visual suite reads live chain data through this exact proxy, so an
  over-tight allowlist shows up as failing screenshots rather than a subtle regression. See the note in
  `docs/audit-2026-08.md` about killing a stale :3210 server first.
* Manually drive a write (deposit or allocate) to confirmation: `useWaitForTransactionReceipt` is the
  most likely source of a method the static list misses.

## Not this task

* Authenticating the proxy (a signed token tied to a session). Worth considering later; it changes the
  product's "just open the page" property and needs its own decision.
* Caching read responses at the proxy. Tempting for `eth_chainId` and friends, but correctness around
  block-sensitive reads is a separate design problem.
* The `mcp/` package does **not** use this proxy — it talks to RPCs directly (`mcp/chain.ts:5` says so
  explicitly). Nothing here affects it.
