# task_218 — витрина и страница пула показывают APR из замороженного снимка шлюза как сегодняшний

**Источник:** контур качества, находка `qa-workspace/quality/findings/2026-10-25-arbitrum-gateway-stats-frozen-since-10-20.md`
(S2, домен A), остаток после `task_198`. **Область:** `src/lib/data/exploreGateway.ts`, `src/lib/data/discover.ts`,
`src/app/api/pools/[chainId]/route.ts`, `src/lib/server/health.ts`, компоненты витрины и страницы пула, где печатается
`aprPct`; тесты. Связано с task_189 (шлюз первичный), task_198 (сторож свежести цен, в проде с 2026-11-01 `8e57b5f`).

## Симптом

С **2026-10-20 09:11:37Z** ExploreStats (`interface.gateway.uniswap.org`) отдаёт по Arbitrum (42161) один и тот же
снимок: все 235 пулов, `priceHistoryHour.end` у всех — 10-20 09:11:37Z. На 1, 130 и 8453 данные свежие (≤ 1 ч).

`task_198` (коммит `8e57b5f`, лекарь, 2026-11-01 07:03Z) починил **цены**: `/api/prices/42161` отдаёт `stale: true` и
`dataAt`, проба `prices:42161` в `/api/health` краснеет. **Витрину пулов он не трогал**, коммит это прямо пишет:
«НЕ сделано: aprStale на витрине и странице пула, проба discovery:<chain>:volatile». Поэтому пользователь на
`/app` (Arbitrum, Volatile) видит ETH/ARB 0.3 % с **APR 185.14 %** — числом двенадцатидневной давности, без пометки.

## Доказательство (2026-11-01 07:31–07:40Z)

```
$ curl -s https://unisafe.envelop.is/api/health | jq -c '.checks[]|select(.name|test("42161"))|{name,ok,detail}'
{"name":"discovery:42161","ok":true,"detail":"6 pools via gateway, snapshot 15m old"}
{"name":"discovery:42161:volatile","ok":true,"detail":"50 pools via gateway, snapshot 15m old"}
{"name":"prices:42161","ok":false,"detail":"27 tokens priced; gateway data 286.3 h old (2026-10-20T09:11:37.000Z), over 3 h"}

$ curl -s https://unisafe.envelop.is/api/prices/42161 | jq -c '{stale,dataAt}'
{"stale":true,"dataAt":1792487497000}          # = 2026-10-20T09:11:37Z

$ curl -s 'https://unisafe.envelop.is/api/pools/42161?stableOnly=false' \
   | jq -c '.pools[]|select(.poolId|startswith("0x973b2ab0"))|{symbol0,symbol1,fee,tvlUsd,aprPct,aprWindowDays,source}'
{"symbol0":"ETH","symbol1":"ARB","fee":3000,"tvlUsd":441841.673323773,"aprPct":185.14122222158292,"aprWindowDays":1,"source":"gateway"}
```

Тот же пул 2026-10-31 07:3xZ — побайтно те же `tvlUsd` и `aprPct`; поля свежести (`dataAt`, `aprStale`) в ответе
`/api/pools/*` нет ни у пула, ни у ответа. Детали `discovery:*` говорят «snapshot 15m old» — это возраст **нашего кэша**,
а не данных шлюза, поэтому проба зелёная. ARB у шлюза $0.18974 против Chainlink ARB/USD $0.16408 (+15.6 %).

## Корень

`gatewayCandidates` (`exploreGateway.ts:68–140`) и `fetchGatewayPoolAprs` (`:176–200`) считают `aprPct` из
`volume1Day`/`totalLiquidity` снимка, не глядя на его возраст. Возраст снимка уже умеет считать `gatewayDataAt`
(`gatewayPrices.ts:20`, `task_198`) с порогом `GATEWAY_STALE_MS = 3 ч` и `gatewayStale()` (`:39`), но витрина их не
вызывает. В `/api/health` пробы `discovery:<chain>[:volatile]` меряют возраст кэша роута, а не `dataAt` шлюза.

## Что делать

1. При сборке витрины из шлюза посчитать `dataAt = gatewayDataAt(poolStats)` один раз на ответ и вернуть его в ответе
   `/api/pools/<chain>` (поле верхнего уровня `dataAt`, плюс `stale: true`, когда `gatewayStale(dataAt, now)`). Источники
   `onchain`/`subgraph` поле не ставят (или ставят своё).
2. Если снимок устарел: у каждой строки из шлюза `aprPct` и `aprWindowDays` — `undefined`, а строка получает
   `aprStale: true`. TVL оставить (позиции и порядок витрины на нём держатся), но не выдавать APR, которого нет.
   То же для `fetchGatewayPoolAprs` (страница пула и всё, что берёт APR оттуда) и для `fetchGatewayPool` (`:406`,
   `aprPct` на `:479`).
3. UI: где витрина и страница пула печатают APR — при `aprStale` показать «—» с подсказкой «данные Uniswap не
   обновлялись с <дата>», а не пустую ячейку без объяснения. Сортировка по APR ставит такие строки в конец.
4. `/api/health`: в пробах `discovery:<chain>` и `discovery:<chain>:volatile` при источнике `gateway` дописать в
   `detail` возраст данных шлюза и сделать пробу `ok: false` при `stale` (`critical` — **не** менять: пустота витрины
   остаётся критической, старость — нет; если проба критическая, ввести отдельную некритичную
   `discovery:<chain>:freshness`, чтобы `status` не уходил в `degraded` из-за чужого апстрима).
5. Тесты: снимок с `priceHistoryHour.end` старше 3 ч → у строк нет `aprPct`, есть `aprStale`, ответ с `stale: true`;
   свежий снимок → как раньше (существующие тесты витрины не менять, только дописать).

Не делать здесь: подмену цен Chainlink/on-chain, `dataAt` в insight `rank`/`suggest_move` и в сэмплах автопилота —
отдельные задачи, автопилот сейчас остановлен владельцем.

## Как проверить

* Пока Arbitrum на снимке 10-20:
  `curl -s 'https://unisafe.envelop.is/api/pools/42161?stableOnly=false' | jq -c '{stale,dataAt,apr:[.pools[]|select(.poolId|startswith("0x973b2ab0"))|{aprPct,aprStale}]}'`
  → `stale: true`, у ETH/ARB `aprPct` нет, `aprStale: true`.
* `/api/pools/1?stableOnly=false` (свежий шлюз) — `aprPct` на месте, `stale` нет/false.
* `/app` на Arbitrum Volatile — у ETH/ARB «—» с подсказкой, а не 185.14 %.
* `/api/health`: проба свежести витрины 42161 `ok: false` с возрастом в `detail`, общий `status` остаётся `ok`.
* `npm run lint && npm run typecheck && npm run coverage` зелёные.
