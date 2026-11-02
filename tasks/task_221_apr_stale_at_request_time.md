# task_221 — APR со «стухшего» снимка шлюза: решать по часам запроса, а не по часам discovery

Источник: дежурный по качеству, weekly 2026-11-02, находка
`qa-workspace/quality/findings/2026-11-02-shelf-apr-shown-for-an-hour-after-the-snapshot-goes-stale.md` (S3).
heal: ok — правка только в коде фронта (`src/app/api/pools/[chainId]/route.ts`), без хостов и внешних сервисов.

## Симптом

task_218 скрывает APR витрины, когда снимок ExploreStats старше 3 ч (`GATEWAY_STALE_MS`). Решение принимается внутри
discovery (`gatewayCandidates()` → `aprStale`, `aprPct` снят) и кэшируется `unstable_cache` на `POOLS_REVALIDATE_SECONDS`
(3600 с). А `stale: true` маршрут добавляет по `Date.now()` запроса. До часа после того, как снимок перешёл порог, ответ
`/api/pools/<chain>` — `stale: true`, без `aprStale`, строки **с** `aprPct`. `CreateManagerModal` в этом случае показывает
баннер «Showing the last list we could fetch — Uniswap's pool data source is temporarily unavailable…» и печатает APR из
замёрзшего снимка. `/api/health` в то же время пишет «APR withheld».

## Доказательство (`origin/master` `919317d`)

* `src/lib/data/exploreGateway.ts`, `gatewayCandidates()`: `const aprStale = gatewayStale(dataAt, opts.now ?? Date.now());`
* `src/app/api/pools/[chainId]/route.ts`: `cachedDiscover` — `unstable_cache(..., { revalidate: POOLS_REVALIDATE_SECONDS })`;
  в `GET`: `{ chainId, ...data, ...(gatewayStale(data.dataAt, Date.now()) ? { stale: true } : {}) }`.
* `config/discovery.ts:58`: `POOLS_REVALIDATE_SECONDS = 3600`.
* `src/lib/data/gatewayPrices.ts:17,39`: `GATEWAY_STALE_MS = 3 * 3_600_000`; `gatewayStale(dataAt, now)`.
* `src/lib/data/discover.ts:143`: `aprStale: true` на ответе — только если его поставила строка при discovery.
* `src/hooks/usePoolDiscovery.ts:47-48`: клиент читает `stale`/`aprStale` из ответа.
* `src/components/CreateManagerModal.tsx` (баннеры над `available-pools`): `aprStale` → «APR is hidden», иначе `stale` →
  «temporarily unavailable».

Сценарий: снимок замёрз в T; discovery в T+2.5 ч кэширует строки с APR до T+3.5 ч; запрос в T+3.2 ч получает
`stale: true` и APR. Сейчас окна в проде нет (Arbitrum стоит 12+ суток, каждый discovery уже ставит `aprStale`), оно
откроется при следующей заморозке шлюза на любой сети.

## Корень

Две половины одного решения считаются по разным часам: «данные старые» — по часам запроса, «значит, APR скрыть» — по
часам последнего discovery.

## Что сделать

В `GET` `src/app/api/pools/[chainId]/route.ts`, в успешной ветке (после `cachedDiscover`):

1. `const stale = gatewayStale(data.dataAt, Date.now());`
2. Если `stale` — отдать `pools` с удалённым `aprPct` и `aprStale: true` на каждой строке, и `aprStale: true` на ответе,
   плюс `stale: true` как сейчас. Форма полей — та же, что ставит discovery (`discover.ts` / `exploreGateway.ts`), чтобы
   клиент и insight ничего не различали.
3. Discovery-уровень (`gatewayCandidates`) не трогать — он остаётся первым рубежом.
4. Ветку `lastGood` (catch) не менять: там `stale: true` значит «апстрим упал», и баннер «temporarily unavailable» верен.
   Но если у `fallback.dataAt` снимок тоже старше порога — применить то же снятие APR (одна общая функция на обе ветки).

Вынести снятие в чистую функцию рядом с `gatewayStale` (например, `withholdStaleApr(data, now)` в
`src/lib/data/gatewayPrices.ts` или `discover.ts`) — тестируется без Next.

## Как проверить

1. Юнит на функцию: `dataAt = now − 3.2 ч`, строки с `aprPct` → у всех строк нет `aprPct`, есть `aprStale: true`, на
   ответе `aprStale: true`.
2. Обратный: `dataAt = now − 1 ч` → вход не меняется.
3. `dataAt` отсутствует (сеть без шлюза, on-chain, Base) → вход не меняется.
4. `npm run lint && npm run typecheck && npm run coverage` зелёные.
5. После выката: `curl -s https://unisafe.envelop.is/api/pools/42161?stableOnly=false` — `stale: true`, `aprStale: true`,
   ни у одной строки нет `aprPct` (task_218 не сломан); `/api/pools/1?stableOnly=false` — `aprPct` у строк есть, `stale` нет.
