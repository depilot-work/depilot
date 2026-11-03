# task_222 — Uniswap выключил explore.v1: перевести пулы, APR и цены на data.v2.DataApiService

heal: ok

**Severity:** S1 (critical-проверки `/api/health` красные, данные шлюза больше не обновляются).
**Источник:** алерт синтетики 2026-11-03 (`/api/health: degraded`), разбор в сессии владельца.
**Область:** `config/discovery.ts`, `src/lib/data/exploreGateway.ts`, `src/lib/data/gatewayPrices.ts`, новый
`src/lib/data/dataApiV2.ts`, тесты рядом. Вызывающие (`discover.ts`, `server/tokenPrices.ts`, `server/health.ts`,
`app/api/pool/[chainId]/[poolId]/route.ts`, страница пула, `insight/service/{prices,strategy}.ts`) — без изменений
сигнатур, если получится.

`heal: ok` (решение владельца 2026-11-03): живые образцы ответа data.v2 записаны ниже, сеть лекарю не нужна.

## Симптом

`/api/health` = `degraded` с 2026-11-03 ~06:00Z:

```
discovery:1            critical  7 pools via gateway (stale), snapshot 566m old, gateway data 9.5 h old (2026-11-02T21:01:11Z), APR withheld — stale beyond 2x TTL
discovery:1:volatile   critical  47 pools …
discovery:130(+vol)    critical  … gateway data 10.1 h old (2026-11-02T20:27:22Z)
discovery:8453:volatile critical … gateway data 9.3 h old (2026-11-02T21:12:35Z)
discovery:42161(+vol)  critical  … gateway data 333.4 h old (2026-10-20T09:11:37Z)
prices:1 / 130 / 8453 / 42161     gateway data … over 3 h
```

Сайт отдаёт последний удачный снимок, APR скрыт (task_198/218). Новых данных не будет: TVL, состав пулов и цены
токенов для оценки позиций стареют дальше. Хостед MCP (`rank_pools`, `get_prices`) — то же (task_219).

## Доказательство

```bash
m=$(python3 -c 'import urllib.parse,json;print(urllib.parse.quote(json.dumps({"chainId":"8453"})))')
curl -s -w '\nHTTP %{http_code}\n' \
  "https://interface.gateway.uniswap.org/v2/uniswap.explore.v1.ExploreStatsService/ExploreStats?connect=v1&encoding=json&message=$m"
# {"code":"GONE","message":"uniswap.explore.v1 is retired. Use data.v2.DataApiService."}
# HTTP 410   — так же на 1, 130, 42161 (проверено 2026-11-03 06:36Z)
```

Последние часы данных по сетям — 2026-11-02 20:27–21:12Z: тогда и выключили. Arbitrum стоял с 20.10 — видимо,
начало того же вывода. Выкаты лекаря ни при чём (последний, task_221, 2026-11-02 08:38Z, снимок после него
обновлялся ещё 12 ч).

## Корень

`ExploreStats` (`config/discovery.ts` → `exploreStatsUrl`) — внутренний API приложения Uniswap, которым мы
пользовались с подменой `origin: https://app.uniswap.org` (`EXPLORE_HEADERS`). Uniswap его закрыл и указал
преемника — `data.v2.DataApiService`.

## Что известно про data.v2 (из чего делать)

**В официальной документации (developers.uniswap.org, llms.txt, changelog) data.v2 нет**, анонса о закрытии
explore.v1 тоже. Официально для данных пулов Uniswap предлагает только сабграфы через The Graph (ключ, платно) и
чтение on-chain. Всё ниже — из открытого кода `Uniswap/interface` и npm-пакета типов:

* **Адрес:** `POST https://entry-gateway.backend-prod.api.uniswap.org/data.v2.DataApiService/<Method>`
  (`packages/api/src/clients/base/entryGatewayUrls.ts`). Connect-over-HTTP, JSON-кодек, тело — сам message.
  Заголовки: `Content-Type: application/json`, `Connect-Protocol-Version: 1`. В их серверных функциях помечен
  как **keyless** (`apps/web/functions/utils/dataApiService.ts`) — `origin`/user-agent не подменять.
* **Типы:** npm `@uniswap/client-data-api` (0.0.288 от 2026-11-02), `dist/data/v2/{api_pb,types_pb}.d.ts`.
  **Лицензия в пакете не указана — зависимостью не ставить и не копировать**, описать свои минимальные типы.
* **`ListPools`** (запрос): `chainIds: number[]`, `sort: { orderBy: "TVL" | "VOLUME_1D" | "VOLUME_30D" }`,
  `filter: { protocolVersions, includeSpam, tokenFilter: { tokens, logicalOperator }, statsFilter, feeTiers,
  tickSpacing, hooks, applyTopLevelFilters }`, `page: { pageSize (≤100), pageToken }`.
  Ответ: `pools: [{ pool: { chainId, poolId, token0, token1, protocolVersion, tickSpacing, feeTier, isDynamicFee,
  hookAddress, currentTick, sqrtPriceX96, liquidity }, stats: { tvl, volume1d, volume30d, apr, rewardApr,
  totalApr, volume1dTvlRatio, tokenBoosts } }]`, `page.nextPageToken`.
  Пример параметров — `apps/web/src/features/Liquidity/utils/getPairListPoolsParams.ts`.
* **`Token`** несёт `price` (`TokenPriceData`), `decimals`, `symbol` → цены можно собрать из тех же пулов;
  есть и `GetTokens`.
* Бонус: data.v2 сам отдаёт `tickSpacing`, `hookAddress`, `feeTier`, `isDynamicFee` — восстановление PoolKey по
  poolId (task_021) из единственного пути становится проверкой.

## Живая сверка (2026-11-03 07:0xZ, без ключа и без подмены заголовков — HTTP 200)

* Enum'ы в JSON — полными именами: `"protocolVersions":["PROTOCOL_VERSION_V4"]`,
  `"sort":{"orderBy":"POOLS_ORDER_BY_TVL"}`. С `"V4"` фильтр **молча игнорируется** и приходят V3-пулы.
* `"filter":{"hooks":"0x0000000000000000000000000000000000000000"}` работает — только hookless.
* `stats.apr` — **в процентах** (ETH/USDC 0.3%: 18.3 = 18.3 %; для 0.05 % пула vol/tvl 0.375 → 34.2 = комиссия
  за вычетом protocol fee). `apr == totalApr`, когда наград нет.
* V4 `poolId` — bytes32 в нижнем регистре; адреса токенов — checksummed (сравнивать в lower case);
  native ETH = `0x000…0`. `isDynamicFee` при false в JSON отсутствует.
* **Цен в `ListPools` нет** (у токена только symbol/decimals/name). Цены — `GetTokens`
  (`{"tokens":[{"chainId","address"}…]}` → `tokens[].price.spotUsd`, есть `confidenceScore`), native тоже.
* **Часов данных в ответах нет** → `dataAt` = время успешного ответа; признак «заморожено» теперь
  означает «data.v2 не отвечает дольше `GATEWAY_STALE_MS`» (держать прошлый удачный ответ с его временем).
* Сети 1, 130, 8453, 42161 — все отдают свежие V4-пулы (42161 тоже: ETH/USDC TVL 4.7 M, apr 23.1).

Образец `ListPools` (chain 8453, V4, hookless, pageSize 2, обрезан до 1 пула, logo убраны):

```json
{"pools":[{"pool":{"chainId":8453,"poolId":"0xdf5bde0fc414fcd1f803c9d1b52ebbb4db5982d8dca5316ae06b467e06fc429a","token0":{"chainId":8453,"address":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","symbol":"USDC","decimals":6,"name":"USD Coin","type":"TOKEN_TYPE_ERC20"},"token1":{"chainId":8453,"address":"0xB2000000000000000000002fEb517dFeC7415344","symbol":"OUSD","decimals":6,"name":"OpenUSD","type":"TOKEN_TYPE_ERC20"},"protocolVersion":"PROTOCOL_VERSION_V4","tickSpacing":1,"feeTier":100,"hookAddress":"0x0000000000000000000000000000000000000000","currentTick":1,"sqrtPriceX96":"79235430177424664571192271549","liquidity":"15558957249123496","protocolFee":25,"effectiveFee":125,"currentLpFee":100},"stats":{"tvl":9998922.40692476,"volume1d":854111.705726,"volume30d":3230141.8418839998,"apr":0.311784370257826,"totalApr":0.311784370257826,"volume1dTvlRatio":0.08542037541310296}}],"page":{"nextPageToken":"eyJzb3J0VmFsdWUiOiI0MjkyNTEwLjUyMzY1MTUwNiIsInBvb2xJZGVudGlmaWVyIjoiMHhlMDcwNzk3NTM1YjEzNDMxODA4ZjhmYzgxZmRiZTdiNDEzNjI5NjBlZDBiNTViYzJiNjExN2M0OWM1MWI3ZWI5IiwiY2hhaW5JZCI6ODQ1M30="}}
```

Образец `GetTokens` (8453: USDC, WETH, native):

```json
{"tokens":[{"chainId":8453,"address":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","symbol":"USDC","decimals":6,"price":{"spotUsd":1,"percentChange1d":0,"percentChange1h":0,"price24hAgoUsd":1,"confidenceScore":1}},{"chainId":8453,"address":"0x4200000000000000000000000000000000000006","symbol":"WETH","decimals":18,"price":{"spotUsd":2241.4554517468105,"percentChange1d":-1.8576572837570506,"percentChange1h":-0.20465634332698912,"price24hAgoUsd":2283.8821549506793,"confidenceScore":0.9846844841938034}},{"chainId":8453,"address":"0x0000000000000000000000000000000000000000","symbol":"ETH","decimals":18,"price":{"spotUsd":2242.1132619472155,"percentChange1d":-1.834430328582421,"percentChange1h":-0.18702463460235563,"price24hAgoUsd":2284.0118683689984,"confidenceScore":0.9346543134434555}}]}
```

## Что делать

1. **Клиент** `src/lib/data/dataApiV2.ts`: `dataApiPost<T>(method, body)` — keyless, таймаут, ошибка с кодом
   (410/5xx различимы для health), заголовки только `Content-Type: application/json` и `Connect-Protocol-Version: 1`, пагинация по `nextPageToken` с потолком страниц. Свои типы
   `ListPoolsRequest`/`RankedPool`/`Token`. int64 (`liquidity`, `sqrtPriceX96`) приходят строками.
2. **Пулы:** перевести на `ListPools` (`protocolVersions: [V4]`, sort TVL, hookless — через `hooks` = нулевой
   адрес или фильтром по `hookAddress` на нашей стороне, как окажется в ответе) —
   `fetchGatewayPoolStats`, `gatewayCandidates`, `fetchGatewayPoolAprs`, `fetchGatewayStablePools`.
   `PoolCandidate`/`GatewayPoolFacts` и их смысл сохранить. Проверку «poolId = keccak(key)» оставить.
3. **APR:** `stats.apr` (комиссионный, без наград) → `aprPct`; `rewardApr`/`totalApr` не подмешивать. Единицы — проценты
   (см. сверку); тест на совпадение с нашим `feeAprPct` из `volume1d`/`tvl`/fee в пределах protocol fee.
4. **Цены:** `gatewayPriceMap`/`fetchGatewayTokenPricesStrict` строить из `GetTokens` по токенам найденных пулов (+ `stablecoinsFor`), батчами;
   native ETH = `address(0)`, как сейчас.
5. **Свежесть:** часов данных в data.v2 нет — `dataAt` = время успешного ответа (написать это в коде). Правило `GATEWAY_STALE_MS`,
   поля `aprStale`/`gatewayStale` и формулировки health (task_198/218/219) не ломать.
6. **GraphQL** (`fetchTopV4Pools`, `fetchGatewayPool` на `interface.gateway.uniswap.org/v1/graphql`): тоже перевести
   на `ListPools` — тот же внутренний шлюз с подменой `origin`, жив ли он, проверить не удалось. `fetchGatewayPool`:
   `tokenFilter` по паре (`logicalOperator: "POOL_TOKEN_LOGICAL_OPERATOR_AND"`) + совпадение `poolId`; пул не
   найден → `null` («не листится»), ошибка транспорта → throw, как сейчас.
7. **Убрать** `exploreStatsUrl`, `EXPLORE_BASE` и подмену `origin`/UA там, где они больше не нужны.
8. **Тесты:** фикстуры ответа data.v2 по образцам выше: свежий ответ, старые часы данных,
   410, пустая страница, вторая страница по `pageToken`. Основа фикстур — образцы выше. Существующие тесты (`exploreGateway.test.ts`,
   `gatewayPrices.test.ts`, `gatewayFreshness.test.ts`, `shelfFreshness.test.ts`, `insight/service/strategy.test.ts`)
   только дописывать/переводить фикстуры, не удалять проверки поведения.

Не делать: ставить `@uniswap/client-data-api`; менять планировщик, суммы и транзакции; трогать резерв The Graph;
подменять браузерные заголовки, чтобы пройти защиту шлюза.

## Риск

data.v2 — тоже внутренний недокументированный API приложения Uniswap, и его могут закрыть или закрыть ключом так
же без предупреждения. Страховка остаётся прежней: сторож свежести и health. Официальные альтернативы на случай
следующего отключения — The Graph (ключ не оплачен, решение 2026-10-22) или пулы on-chain + индекс Envelop и
цены Chainlink; выбор — через `stack-advisor`.

## Как проверить

```bash
curl -s https://unisafe.envelop.is/api/health | jq '.status, [.checks[]|select(.ok==false)|.name]'
# "ok", без discovery:* ; prices:* — gateway data < 3 h (42161 тоже, если data.v2 его отдаёт)
curl -s https://unisafe.envelop.is/api/pools/8453 | jq '{source, updatedAt, first: .pools[0] | {aprPct, tvlUsd}}'   # APR снова есть
curl -s -X POST https://unisafe.envelop.is/mcp -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_prices","arguments":{"chainId":8453}}}' \
  | jq -r '.result.content[0].text' | jq '{gatewayStale, gatewayDataAt}'                       # gatewayStale: false
npm run check:pools -- --base=https://unisafe.envelop.is
```

## Итог (2026-11-03)

Лекарь остановился на `needs_human` (07:04Z, $0.57): миграция требует переписать существующие тесты
формата explore.v1, а правило `append` в `heal_paths.py` это запрещает. Сделано в сессии владельца:
`79edc19` (merge `b425860`), пайплайн #445 зелёный, выкат 07:40Z.

* Пулы, карта APR, страница пула, цены — data.v2 (`src/lib/data/dataApiV2.ts`); `topV4` убран.
* `/api/health` → `ok`, все `discovery:*`/`prices:*` свежие, Arbitrum тоже (впервые с 20.10).
* Base stable: 14 пулов из шлюза (раньше 0 — их отсекал cutoff ExploreStats).
* Хостед MCP `get_prices` 42161: `gatewayStale: false`.
* Страница пула потеряла балансы токенов, tx count, дату создания и дневные столбики комиссий из
  шлюза — в data.v2 их нет.
* Устаревание теперь — «ответ, удерживаемый кэшем дольше 3 ч»; страница пула судит кэш по часам запроса.
