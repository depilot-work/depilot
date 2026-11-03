# task_222 — Uniswap выключил explore.v1: перевести пулы, APR и цены на data.v2.DataApiService

heal: no

**Severity:** S1 (critical-проверки `/api/health` красные, данные шлюза больше не обновляются).
**Источник:** алерт синтетики 2026-11-03 (`/api/health: degraded`), разбор в сессии владельца.
**Область:** `config/discovery.ts`, `src/lib/data/exploreGateway.ts`, `src/lib/data/gatewayPrices.ts`, новый
`src/lib/data/dataApiV2.ts`, тесты рядом. Вызывающие (`discover.ts`, `server/tokenPrices.ts`, `server/health.ts`,
`app/api/pool/[chainId]/[poolId]/route.ts`, страница пула, `insight/service/{prices,strategy}.ts`) — без изменений
сигнатур, если получится.

`heal: no`: лекарю нужна живая сверка ответа data.v2, а сеть у него есть только к модели. Делать в сессии.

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

## Что делать

1. **Клиент** `src/lib/data/dataApiV2.ts`: `dataApiPost<T>(method, body)` — keyless, таймаут, ошибка с кодом
   (410/5xx различимы для health), пагинация по `nextPageToken` с потолком страниц. Свои типы
   `ListPoolsRequest`/`RankedPool`/`Token`. JSON-формат enum'ов и int64 (строка/число) сверить по живому ответу.
2. **Пулы:** перевести на `ListPools` (`protocolVersions: [V4]`, sort TVL, hookless — через `hooks` = нулевой
   адрес или фильтром по `hookAddress` на нашей стороне, как окажется в ответе) —
   `fetchGatewayPoolStats`, `gatewayCandidates`, `fetchGatewayPoolAprs`, `fetchGatewayStablePools`.
   `PoolCandidate`/`GatewayPoolFacts` и их смысл сохранить. Проверку «poolId = keccak(key)» оставить.
3. **APR:** `stats.apr` (комиссионный, без наград) → `aprPct`; `rewardApr`/`totalApr` не подмешивать. Единицы
   (доля или проценты) сверить на 2–3 пулах против нашего `feeAprPct` из `volume1d`/`tvl`/fee.
4. **Цены:** `gatewayPriceMap`/`fetchGatewayTokenPricesStrict` строить из `token.price` пулов (или `GetTokens`);
   native ETH = `address(0)`, как сейчас.
5. **Свежесть:** найти в ответе часы данных (timestamp в `TokenPriceData` и т.п.) и отдавать их как `dataAt`.
   Если их нет — `dataAt` = время успешного ответа, и это прямо написать в коде. Правило `GATEWAY_STALE_MS`,
   поля `aprStale`/`gatewayStale` и формулировки health (task_198/218/219) не ломать.
6. **GraphQL** (`fetchTopV4Pools`, `fetchGatewayPool` на `interface.gateway.uniswap.org/v1/graphql`): проверить,
   жив ли. Если тоже 410 — перевести на `ListPools` (`tokenFilter` / выборка по poolId). Если жив — оставить, но
   вынести в отдельную находку риск того же отключения.
7. **Убрать** `exploreStatsUrl`, `EXPLORE_BASE` и подмену `origin`/UA там, где они больше не нужны.
8. **Тесты:** фикстуры ответа data.v2, записанные с живого (без лишних полей): свежий ответ, старые часы данных,
   410, пустая страница, вторая страница по `pageToken`. Существующие тесты (`exploreGateway.test.ts`,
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
