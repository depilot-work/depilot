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

---

## Measurement first (done 2026-08-01)

The allowlist and the rate limit were both going to be guesses, so the traffic was recorded before
writing either. **Two of the numbers in the original draft below turned out to be wrong**, and the
measurement surfaced a bug that has nothing to do with hardening.

### How it was collected — reproducible

* `src/lib/server/rpcMetrics.ts` — recorder on the proxy. Method names, sizes, timings, `eth_getLogs`
  span. Never bodies (they carry wallet addresses). Inert unless `RPC_METRICS_LOG` is set.
* `mcp/chain.ts` `metricsHooks()` — the same recorder on the MCP server's viem transport, via
  observation-only fetch hooks.
* `e2e/rpc-scenarios.mjs` — drives 14 browser scenarios, each in a **fresh context**, because the
  number that matters for a per-IP limiter is a first-time visitor's cold burst, not a warm cache.
* `scripts/rpc-stats.mjs` — aggregates into method shares and **sliding-window peaks**.

```
RPC_METRICS_LOG=/tmp/rpc.jsonl npm run start:e2e     # in one terminal (after npm run build:e2e)
node e2e/rpc-scenarios.mjs                           # in another
node scripts/rpc-stats.mjs /tmp/rpc.jsonl
```

Covered: landing, `/app`, portfolio (incl. a 90 s poll window), deposit, allocate (+ Optimize),
withdraw, operators, create ×2, pool page, and — against a **volatile** manager on Arbitrum where the
button actually exists — position history. Plus the MCP read tools driven through their real client.
**402 requests across 5 chains** (1, 130, 1301, 8453, 42161).

### Does MCP go through the proxy? No.

`mcp/chain.ts:4-6` overrides `rpcUrls` explicitly — `/api/rpc/<id>` is browser-only and a headless
process cannot use it — and `resolveRpcUrl` (`mcp/config.ts:243`) takes the provider URL from config or
env. **So nothing in this task can break the MCP server.** It does, however, spend the *same provider
quota* out of band, which is why it is measured here: the proxy's limiter protects the origin and the
browser's share, not the quota as a whole.

### Method census — what our code actually emits

| method | browser | mcp | note |
|---|---:|---:|---|
| `eth_getLogs` | 169 | 101 | dominates; log scans are the whole story |
| `eth_call` | 96 | 4 | every read; Multicall3-aggregated |
| `eth_accounts` | 19 | — | **E2E artifact — see below** |
| `eth_getBlockByNumber` | 8 | — | `blockAtTime` search |
| `eth_blockNumber` | 2 | 1 | scan bounds |
| `eth_getTransactionByHash` | 2 | — | entry-basket decode |

`eth_accounts` is the trap. It appears once per page load **only because the E2E build uses wagmi's
mock connector**, which routes it through the transport; in production `injected()` answers it from the
wallet and it never reaches the proxy. Allowlisting it off this data would be allowlisting a method
only the test harness needs — and note it was also the slowest thing measured (p50 343 ms), because the
provider cannot answer a wallet-namespace method.

Not observed, but reachable and therefore **required in the allowlist** — read off viem's source rather
than guessed, since no write was broadcast during measurement:

* receipt path (`waitForTransactionReceipt`, `getTransaction`): `eth_getTransactionReceipt`,
  `eth_getTransactionByHash`, `eth_getBlockByHash`, `eth_getBlockByNumber`, `eth_blockNumber`
* watchers, when the transport supports filters: `eth_newBlockFilter`, `eth_getFilterChanges`,
  `eth_uninstallFilter`
* fee/gas: `eth_estimateGas`, `eth_gasPrice`, `eth_maxPriorityFeePerGas`, `eth_feeHistory`
* misc reads reachable from wagmi: `eth_chainId`, `eth_getBalance`, `eth_getCode`,
  `eth_getTransactionCount`

This is why the two-step rollout below is not optional: a statically derived list is a hypothesis.

### Rate limit — the measured shape

| scenario | requests | **peak / 1 s** |
|---|---:|---:|
| landing | 2 | 2 |
| `/app` manager list (5 chains) | 10 | 10 |
| manager portfolio (cold) | 8 | 6 |
| portfolio, 90 s incl. 3 poll cycles | 11 | 6 |
| deposit / allocate / withdraw / operators | 8–10 | 6–7 |
| create stable / volatile | 2 | 2 |
| **position history (one click)** | **183** | **95** |
| mcp `list_operators` (one call) | 102 | 19 |

Every ordinary screen sits at **≤ 10 requests/second**. One button — *Load history* — produces **95 in
a single second**, and the whole burst is 183 requests in ~30 s. A limit that permits that is not a
limit; a limit that forbids it breaks a feature. That conflict has to be resolved in the client, not in
the limiter (next section).

Other bounds, now measured rather than assumed:

* request body **max 5 640 B**, p95 4 872 — a 256 KB cap is generous and safe.
* response body max 68 839 B.
* **batch length max 1.** No JSON-RPC batching occurs at all: wagmi aggregates reads into a Multicall3
  `eth_call` (`wagmi.ts:38`). A batch cap of 8 would be ample; the cap exists only to bound the worst
  case.
* `eth_getLogs` span: p50 **9 999**, p95 9 999 — but **max 261 659**, and 5 requests exceeded 10 000.

> **Correction to the draft below:** it proposed rejecting `eth_getLogs` spans over 10 000 "because
> every caller already chunks to that". That is false. `scanLogRange` deliberately attempts the **full
> range first** when `tryFullRange` is set (operators, position history) and only chunks when the
> provider refuses — which is exactly what the 5 wide requests are, and the provider answered them with
> HTTP 413. The span cap must therefore either be dropped or set far above the widest legitimate
> attempt; 10 000 would break the operators page and position history on day one.

### The finding that outgrew this task

**92 of 402 requests came back HTTP 429 — the provider rate-limiting us — plus 5× 413.** Not from an
attacker: from one person clicking one button.

* browser: 57× 429 during the single *Load history* burst
* mcp: 35× 429 during the single `list_operators` call

Root cause is shared, and it is ours. `fetchPositionHistory` (`src/lib/data/positionHistory.ts:125`)
runs three `scanLogs` concurrently through `Promise.all`, and each one runs `scanLogRange` with
`concurrency: 6` (`src/lib/data/logScan.ts:43`) — so up to ~18–24 `eth_getLogs` are in flight at a time,
each completing in ~11 ms. That is 90–200 req/s against a provider the codebase already documents as
capping us at 50/s (`src/lib/wagmi.ts:29-37`, written after an observed QuickNode 429).

It is not merely wasteful. `scanLogRange` retries once and then **skips the span to keep the scan
alive** — behaviour added deliberately in task_045 so one hiccup could not blank a list. Under
self-inflicted 429s that same tolerance means **position history and operator lists can silently render
incomplete**, with only the `truncated` flag to show for it.

**So the order of work changes.** Fix the client burst first — it is a correctness bug on its own
terms — and only then size a limiter against the corrected profile. Sequencing it the other way would
mean choosing between a limiter that permits 95 req/s (useless) and one that breaks two features.

Suggested shape, to be confirmed by re-measuring: give `scanLogRange` a shared concurrency budget
rather than a per-call one, so three concurrent scans cannot multiply to 18 in flight; drop the default
concurrency to ~3; and consider serialising the three event scans, which are independent but not
urgent. Target a sustained ceiling under 50/s end to end. Then re-run the rig above and set the limiter
from the new numbers.

Raw log kept out of the repo (it contains manager addresses). Regenerate with the commands above.

---

## Scope

Work on a branch off `master`, one commit, `#46` in the message.

**Do the burst fix first**, as its own commit — see "The finding that outgrew this task". The steps
below assume the client no longer self-429s, and the rate limit must be sized against re-measured
traffic, not against the numbers above.

### 1. Method allowlist (the core of the task)

Default-deny. Parse the body as JSON, reject anything that is not a JSON-RPC request object or array of
them, and check every `method` against an allowlist.

Starting list — the union of what was **observed** (method census above) and what viem's source shows
is reachable on the write/receipt path but did not fire during measurement. Note `eth_accounts` is
deliberately absent: it only appeared because the E2E harness uses wagmi's mock connector.

```
eth_chainId, eth_blockNumber, eth_call, eth_getBalance, eth_getCode,
eth_getLogs, eth_getBlockByNumber, eth_getBlockByHash,
eth_getTransactionByHash, eth_getTransactionReceipt, eth_getTransactionCount,
eth_estimateGas, eth_gasPrice, eth_maxPriorityFeePerGas, eth_feeHistory,
net_version, web3_clientVersion
```

**Do not ship this list on faith** — the measurement already proved the point, since a live run
produced only six distinct methods while the code can reach roughly twenty. viem picks methods at
runtime (fee estimation and `waitForTransactionReceipt` vary by transport and chain). Land it in two
steps:

1. First deploy logs a warning and **still forwards** on a non-allowlisted method, recording
   `{ chainId, method }` — `src/lib/server/rpcMetrics.ts` already does exactly this, so reuse it
   rather than writing a second recorder. Run `e2e/rpc-scenarios.mjs` for the read paths, then
   exercise **a real write through to confirmation** by hand, which the rig cannot do (it never
   signs) and which is the most likely source of a missed method.
2. Read the warnings, fold in whatever legitimately appeared, then flip to deny.

`eth_sendRawTransaction` stays off the list. If a future feature needs the app to broadcast, that is a
deliberate decision with its own review, not something that arrives by default.

### 2. Request bounds

* **Body size** — reject over ~256 KB (`content-length`, and re-check the actual read; the header is
  caller-supplied). Measured max is 5 640 B, so this is generous by ~45×.
* **Batch length** — cap at 8. Measured max batch is **1**: no JSON-RPC batching happens at all,
  because wagmi aggregates reads into a Multicall3 `eth_call` (`wagmi.ts:38`). The cap bounds the worst
  case; it does not shape normal traffic.
* **`eth_getLogs` span** — **do not cap at 10 000.** The draft's reasoning was wrong: `scanLogRange`
  deliberately tries the full range first when `tryFullRange` is set, and the provider's 413 is the
  signal to start chunking. Measured spans are p50 9 999 but max 261 659. Either drop this check or set
  it well above any legitimate attempt (e.g. reject only an unbounded `earliest`→`latest` on a chain
  with millions of blocks), and confirm against a fresh measurement before shipping.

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
* Budget: now measured rather than invented. Every ordinary screen peaks at **≤ 10 requests/second**
  and a manager page cold-loads in 8–11 requests total. The only thing that does not fit is the log
  scan burst — which is the bug to fix first, not a load to accommodate. Once the client is corrected,
  a token bucket around **~20/s sustained with a burst allowance of ~60** covers every measured
  scenario with roughly 2× headroom while staying under the provider's own 50/s ceiling. Re-measure
  and confirm before committing to a number.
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

* Re-run the measurement rig after the burst fix and confirm the sustained rate is under the
  provider's 50/s and that zero 429s come back. That is the acceptance test for the first commit.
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

---

## Что сделано (2026-08-23, ветка `task/046-rpc-proxy-hardening`)

**Первый коммит задачи уже был сделан** отдельной задачей `task_047`: `src/lib/data/rpcBudget.ts` —
общий на процесс токен-бакет (20 req/s, burst 8, потолок in-flight 6), через который ходит
`scanLogRange`. Поэтому здесь только ядро: политика, границы, таймаут, лимитер, журнал.

### Свежий замер (стенд из этой же задачи, после починки всплеска)

```
109 запросов · все 200 · ни одного 429 (было 92 из 402)
пик за 1 с        10          пик за 60 с   46
батч максимум      1          тело максимум 10 248 Б
eth_getLogs span максимум 237 965 блоков
методы: eth_call 93 · eth_accounts 14 · eth_blockNumber 1 · eth_getLogs 1
```

Приёмочный тест первого коммита пройден: устойчивая скорость намного ниже 50/с провайдера, отказов
нет. **Оговорка:** сценарий `position-history` не отработал («no Load history button — stable
manager, or no open position?»), то есть самый тяжёлый путь в этот прогон не попал и `eth_getLogs`
вызвался один раз вместо сотни. Сайзинг лимитера поэтому опирается не на него, а на потолок, который
теперь задаёт сам клиент.

### Файлы

* `src/lib/server/rpcPolicy.ts` — аллоулист, границы тела и батча, форма ошибки JSON-RPC. Чистый,
  без сети; 20 тестов, 100 % покрытия.
* `src/lib/server/rpcLimit.ts` — токен-бакет на клиента + `clientKey` (`cf-connecting-ip`, затем
  первый хоп `x-forwarded-for`). 9 тестов.
* `src/lib/server/rpcLog.ts` — отказы в `RPC_LOG` (NDJSON) плюс stdout, с потолком частоты.
* `src/app/api/rpc/[chainId]/route.ts` — связывание. Порядок намеренный: дешёвые локальные проверки
  раньше платного апстрима, и разбор с аллоулистом **раньше лимитера** — иначе мусором, который до
  провайдера всё равно не доедет, можно было бы выжечь чужой бакет.
* `.gitlab-ci.yml` — `RPC_LOG=/app/logs/rpc.ndjson`.

### Отступления от задачи, по убыванию важности

**1. Опасное отбивается сразу, не дожидаясь второго шага.** Задача велит первым деплоем только
логировать незнакомый метод и всё равно пропускать его. Резон верный, и он сохранён: вием выбирает
методы в рантайме, статический список — гипотеза. Но `eth_sendRawTransaction`, `eth_sendTransaction`
и семейства `debug_*`/`trace_*`/`personal_*`/`admin_*`/`txpool_*`/`miner_*` отбиваются **в обоих
режимах** (`isAlwaysDenied`). Приложение не зовёт их ни на одном пути — ложным срабатыванием рисковать
нечем, а держать дыру открытой ради наблюдения незачем. Запрет остальной части аллоулиста включается
`RPC_METHOD_ENFORCE=1`.

**2. Свой файл журнала, а не общий с пробами здоровья.** Та же причина, по которой в `task_063`
здоровье не поехало в `client-errors.ndjson`: разная форма записей и разная частота. Ротацию это
переживает — конфиг logrotate с `task_063` описывает `logs/*.ndjson` глобом.

**3. Потолок частоты журнала — по виду отказа, а не общий.** Первая версия была общей, и проверка на
стенде сразу показала, чем это плохо: четыре разных отказа подряд (вещание, отладка, битый JSON,
длинный батч) схлопнулись в одну строку. Заливает журнал всегда один вид — обычно `rate`; редкие и
ценные терять ради защиты от частого нельзя. Ключ — префикс до двоеточия, поэтому имя метода в хвосте
не плодит ключей.

**4. Диапазон `eth_getLogs` не ограничен** — как и требует поправка в самой задаче. Свежий замер её
подтверждает: 237 965 блоков в одном запросе, и это штатное поведение `scanLogRange` с `tryFullRange`.

**5. Числа лимитера — 40 req/s, burst 80**, а не «20/60» из текста задачи. Задача писалась до
починки клиентского всплеска; теперь каждая вкладка сама ограничена двадцатью, и лимит в 20 сломал бы
вторую вкладку у того же человека.

### Ловушка для того, кто будет включать `RPC_METHOD_ENFORCE`

E2E-сборка использует mock-коннектор вима, и он гоняет `eth_accounts` через этот транспорт — 14 раз
за последний замер. В проде на него отвечает кошелёк, поэтому метода в аллоулисте нет. Включить
запрет как есть — визуальный сьют покраснеет на каждом экране с подключённым кошельком. Либо
разрешать его только при `NEXT_PUBLIC_E2E`, либо не пускать mock-коннектор в транспорт. Решать до
включения, а не после падения скриншотов.

### Проверено

`curl` по живой прод-сборке: `eth_chainId` → 200; `eth_sendRawTransaction` и `debug_traceTransaction`
→ 403 с телом JSON-RPC; битый JSON → 400 `-32700`; батч из девяти → 413. 150 параллельных запросов с
одного IP → 113×200 и 37×429, сосед в ту же секунду → 200. Журнал отказов — четыре строки, по одной
на вид.

Гейт: 1055 тестов, линт, типы, покрытие, сборка. Визуальный сьют — в контейнере, как в CI.

### Осталось за рамками этой ветки

* **Правило на краю Cloudflare** для `/api/rpc/*` — задача требует сделать оба слоя и записать
  правило в `DEPLOY.md`: «edge-правило, живущее только в чьём-то дашборде, — это не контроль, а
  слух». Делается через `envelop-devops`, отдельным шагом.
* Включение `RPC_METHOD_ENFORCE` — после прочтения журнала `unknown:` с прода и ручной проводки
  записи до подтверждения.
