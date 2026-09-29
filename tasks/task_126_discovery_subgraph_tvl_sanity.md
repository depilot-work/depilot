# task_126 — Discovery берёт `totalValueLockedUSD` сабграфа за истину: витрины Ethereum потеряли настоящие пулы и показывают пулы на «$1 млрд», которых нет

**Статус:** in review (2026-09-28, MR с ветки, не в master) · **Приоритет:** S2 (контур качества, `quality/findings/2026-09-22-ethereum-shelves-from-the-live-subgraph-list-artefacts-and-lose-the-real-pools.md`) · **Ветка:** `task/126-discovery-subgraph-tvl-sanity` · **Перенумерована** 2026-09-25 из task_124: номер занят продуктовой линией (volatile allocate)
**Связано:** task_106 (сабграф Ethereum/Arbitrum, потолок $10B — §3 предсказал этот остаток), task_119 (потолок комиссии — режет после окна), task_105/122 (эффективная комиссия), task_078/041 (цена токена без источника), task_121 (`indexedAt`).

## Симптом

С 2026-09-21 21:33Z (первая ревалидация после того, как `subgraph:1` позеленела в 20:44Z — впервые с включения в task_106 09-16) витрины Ethereum строятся из сабграфа, и:

* **volatile** (`/api/pools/1?stableOnly=false`) — **13 пулов** вместо 50; из вчерашних 50 (шлюз) остались 3 — ETH/USDC 3000, ETH/USDT 3000, PYUSD/USDS. Пропали ETH/LINK $22.6M, ETH/WBTC $15.9M, WBTC/cbBTC $14.2M, WBTC/USDC $12.9M, ETH/USDC 500 $12.6M, ETH/USDT 500 $11.4M, WBTC/USDT $11.4M. Первая строка — **USDC/1xUSDC · $1 000 049 998 · APR 3.65 %** (2 транзакции, объём $1 за жизнь), дальше swETH/rswETH «$549M», KITE/USDC «$262M», syBTC/WBTC «$185M», PAXG/GOLDX «$170M», ETH/liquidETH «$126M»… — 10 из 13 строк с токеном, которого нет в `/api/prices/1`.
* **stable** (`/api/pools/1`) — 19 строк, но без USDT/USDS $50.2M, USDC/USDT 10 $6.7M, USDC/USDT 8 $4.0M, DAI/USDT 68 $0.8M — четырёх крупнейших вчерашней витрины; в хвосте пыль $1.1–5k с `aprAvgPct` 5668 %.
* Тот же класс на **Base** volatile (первые 8 строк — USDC/RYY и USDC/FKB по $3 193 715 395, USDC/CRD и USDC/RDK по $2.76 млрд, fee 0, APR 0; USDC/WLDX $28.5M, USDC/jUSDC fee 49900 $16.4M, ETH/FKB $14.5M, ETH/RDK $12.2M — над настоящим ETH/USDC 3000 $6.0M) и **Arbitrum** volatile (UPD/USDC «$101M» первой над ETH/USDC 500 $9.5M; так со вчера).

`check:pools` зелёный — он проверяет непустоту; его колонка «пул» сегодня: `USDC/1xUSDC`, `UPD/USDC`, `USDC/RYY`.

## Доказательство (2026-09-22 07:35–07:50Z, `6f733e70`)

```
$ curl -sS 'https://unisafe.envelop.is/api/pools/1?stableOnly=false' | jq -c '{source,tried,n:(.pools|length)}'
{"source":"subgraph","tried":["subgraph"],"n":13}          # 09-21 07:36Z: {"source":"gateway","tried":["subgraph","explore"],"n":50}

# пропавшие пулы в сабграфе ЕСТЬ — страница пула (fetchPool, тот же источник) их видит:
$ curl -sS https://unisafe.envelop.is/api/pool/1/0xb2b5618903d74bbac9e9049a035c3827afc4487cde3b994a1568b050f4c8e2e4 | jq -c '.pool|{symbol0,symbol1,fee,tvlUsd}'
{"symbol0":"ETH","symbol1":"LINK","fee":3000,"tvlUsd":23127288.69}
ETH/WBTC 3000 → 16441736.38 · WBTC/cbBTC 100 → 14916960.30 · ETH/USDC 500 → 13866795.77 (tvlToken0 −5630 ETH)
# последняя строка витрины — ETH/USDT 3000 $31.2M: окно first:50 кончилось выше $23M.

# кем занято окно — продуктовый лог (docker logs unisafe_prod, с деплоя 17:18Z):
{"evt":"discovery.fee.rejected","chainId":1,"source":"explore","dropped":1,"kept":49}    ×5  (17:18–20:29Z, пока subgraph:1 красная)
{"evt":"discovery.fee.rejected","chainId":1,"source":"subgraph","dropped":37,"kept":13}  ×11 (ежечасно 21:33:43Z → 07:34:24Z)
discovery.poolkey.unresolved chainId 1 — 0

# почему нет USDT/USDS и трёх USDC/USDT, DAI/USDT — отрицательный TVL, пол `_gte: 1000` их не пускает:
$ curl -sS https://unisafe.envelop.is/api/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9 | jq -c '.pool|{symbol0,symbol1,fee,tvlUsd,tvlToken0,tvlToken1}'
{"symbol0":"USDT","symbol1":"USDS","fee":5,"tvlUsd":-51535231691181.54,"tvlToken0":-51535292681436.4,"tvlToken1":61041151.33}
0x8aa4e11c… USDC/USDT 10 → tvlUsd −24880166.66 · 0x395f91b3… USDC/USDT 8 → −14788997124.72 · 0xf6e80885… DAI/USDT 68 → −2910091283.63

# артефакты — цена токена без рынка из одного тонкого пула:
USDC/1xUSDC (1):  tvlToken1 −0.9999 1xUSDC, volumeUsd 1, txCount 2 → «$1 000 049 998»
USDC/RYY (8453):  tvlToken0 0.000015 USDC, tvlToken1 3 193 715 395 RYY → «$3.19B»
UPD/USDC (42161): tvlToken0 99 974 246 465 UPD, tvlToken1 12 059 USDC → «$101M»
# ни один из этих токенов не имеет цены в собственной карте продукта (/api/prices/<chain>):
$ jq -s '.[0].prices as $p | [.[1].pools[0:8][] | "\(.symbol1) \($p[.currency1] // "NO PRICE")"]' prices-8453.json pools-8453-vol.json
["RYY NO PRICE","FKB NO PRICE","CRD NO PRICE","RDK NO PRICE","WLDX NO PRICE","jUSDC NO PRICE","FKB NO PRICE","RDK NO PRICE"]
```

Снимки: `qa-workspace/.duty/pools-{1,130,42161,8453}-{stable,vol}-2026-09-2{1,2}.json`, `prices-{1,8453,42161}-2026-09-22.json` (gitignored, на боксе дежурного).

## Корень (по коду, не гипотеза)

`src/lib/data/pools.ts:197–310` (`fetchHooklessPoolsIndexed`) и `src/lib/data/discover.ts:69–147`:

1. Запрос: `pools(first: 50, orderBy: totalValueLockedUSD, orderDirection: desc, where: { hooks: 0x0, totalValueLockedUSD_gte: "1000", totalValueLockedUSD_lt: "10000000000" })`. **Окно, порядок, пол и потолок — по числу сабграфа.** Потолок $10B (task_106 §3) ловил $2.3–23 трлн; $1–3.2 млрд проходят. task_106 §3 сама предупредила: «остаток класса „$1B от одного тонкого пула“ потолком не ловится — если всплывёт в UI, следующий шаг — отсев по символу». Отсев по символу не покрыл бы RYY/FKB/CRD/RDK/KITE/UPD/syBTC/GOLDX — сегодня 12 разных.
2. `withoutFeeTraps` (task_119, `discover.ts:72`) фильтрует **после** запроса: на Ethereum 37 из 50 строк окна — ловушки `fee > 100000` с фальшивым TVL, и настоящие пулы ниже $31M в запрос не попадают вовсе.
3. Отрицательный `totalValueLockedUSD` (учёт token0 в mainnet-сабграфе для стейбл-пар `tickSpacing 1`) режется полом `_gte` — крупнейшие stable-пулы сети выпадают **молча**: их нет в ответе, `poolkey.unresolved` их не считает, `n=19` выглядит нормой.

## Что сделать

1. **Комиссию — в `where`:** `feeTier_lte: "100000"` (`MAX_LP_FEE` из `discover.ts:69`). Эффективная комиссия сабграфа (task_105/122: 625 за 500, 10990 за 10000) выше настоящей на проценты, не в разы, — ловушки ≥ 200000 отсекаются без риска для настоящих тиров. `withoutFeeTraps` оставить (шлюзовой путь + контроль): после фикса на `subgraph` ожидается `dropped:0`.
2. **TVL для сортировки/пола считать самим, не читать:** `totalValueLockedToken0/1` × цена из собственной карты — `fetchGatewayTokenPricesStrict(chainId)` (`src/lib/data/gatewayPrices.ts`), которая уже кэшируется часовым `unstable_cache` в `src/app/api/prices/[chainId]/route.ts:24` (`cachedPrices` — вынести и переиспользовать, не ходить в шлюз второй раз); нативный ETH — по адресу WETH сети, как в `poolTokenUsd` (`src/lib/pricing/usd.ts:38`). Правило исхода строки:
   * оба токена с ценой, оба количества ≥ 0 → `tvlUsd` = пересчёт; сортировать и резать пол по нему;
   * токен без цены **или** количество < 0 → строка не «$0» и не молча вон, а **отдельный исход** с событием `discovery.tvl.rejected` (по образцу `discovery.fee.rejected`: `chainId, source, dropped, kept, reason: "unpriced" | "negative"`, `t`, `version`) — дежурный читает эти события как `cache.revalidate.failed`.
   * Окно взять шире — `first: 200` (лимит сабграфа 1000, ответ по-прежнему один; `poolDayData(first: 14)` на 200 строк — проверить размер ответа и время против таймаута 5 с, при необходимости просить `poolDayData` вторым запросом только для оставшихся 50). Обрезать до `first` **после** отсева.
   * Цена решения: настоящие пулы с токеном без цены (agETH, GOLDX, liquidETH) уходят с витрины — продукт и так не оценит позицию в них (task_041/078 — «нет цены = нет числа, не ноль»); на Ethereum это 1–2 строки из 50. Записать это в README раздела discovery (`docs/data-sources.md`).
3. **Пул с отрицательным TVL в сабграфе, известный шлюзу** (USDT/USDS $50.2M, USDC/USDT 10/8, DAI/USDT): на ветке `subgraph` не терять. Дешёвый вариант — лог с `poolId` и символами (в `discovery.tvl.rejected`), чтобы пропажа была видна. Полный — дополнить витрину строками `fetchGatewayPools` для `poolId`, отвергнутых по `negative` (вызов уже есть, на Ethereum/Arbitrum это тот же шлюз, что сегодня в фолбэке; ключи строк шлюза проходят `verifyPoolKey` с task_105). Выбрать полный, если он укладывается в бюджет ревалидации (шлюз отвечает ~1 с); иначе — лог + отдельная задача.
4. `scripts/check-pools.mjs`: печатать первую строку с TVL и считать **красным** витрину, чья первая строка не имеет цены в `/api/prices/<chain>` или имеет `tvlUsd > 5e8` — чтобы «зелёный на артефактах» больше не повторился.
5. Тесты `discover.test.ts`/`pools.test.ts`: фикстура с (а) 37 ловушками > $100M и настоящим пулом $23M в хвосте — после фикса настоящий на витрине; (б) строка с `totalValueLockedToken0 < 0` — исход `negative`, не «$0» и не тишина; (в) строка с токеном без цены — исход `unpriced`; (г) `feeTier 625` при настоящем 500 (task_105) — по-прежнему проходит.

Не делать: возвращать шлюз первичным на Ethereum (вернёт task_105 и обвалы chain 1 09-13/14); чёрный список символов.

## Как проверить

1. `curl 'https://unisafe.envelop.is/api/pools/1?stableOnly=false' | jq '.pools[]|[.symbol0,.symbol1,.fee,.tvlUsd]'` — есть ETH/LINK 3000, ETH/WBTC 3000, WBTC/cbBTC 100, ETH/USDC 500, ETH/USDT 500; нет строк с токеном вне `/api/prices/1`; первая строка < $200M.
2. `curl https://unisafe.envelop.is/api/pools/1 | jq` — USDT/USDS 5 присутствует с `tvlUsd` ±20 % от шлюза (~$50M); `tvlUsd < 0` — нигде, ни на одной сети.
3. Base volatile: первая строка ETH/USDC 3000 (~$6M), ни одной > $100M; Arbitrum volatile: первая ETH/USDC 500, UPD/USDC нет.
4. `docker logs` за час после деплоя: `discovery.fee.rejected chainId 1 source subgraph … dropped:0`; `discovery.tvl.rejected` с `reason` и счётчиками на всех четырёх сетях.
5. `npm run check:pools -- --base=https://unisafe.envelop.is` — зелёный, колонка «пул» без 1xUSDC / UPD / RYY.
6. `npm run lint && npm run typecheck && npm run coverage` зелёные; новые тесты из п.5 падают на текущем `master` и проходят после фикса.

## Решение

Сделаны п. 1–5, п. 3 — полный вариант (добор строками шлюза).

* **Запрос** (`src/lib/data/pools.ts`, `fetchHooklessPoolsIndexed`): `feeTier_lte: "100000"` в `where`
  (`MAX_LP_FEE` переехал в `pools.ts`, `discover.ts` его реэкспортирует); пол `totalValueLockedUSD_gte`
  из запроса убран, потолок $10B оставлен; окно `first: 200` без `poolDayData`. Дни — вторым запросом
  `id_in` только для строк витрины (≤ 50): `poolDayData` на 200 строк — 240 кБ и ~2 с на Ethereum
  против 0.5 с. В `id_in`-запросах стоит `orderBy`: без него индекс Arbitrum отвечает на 50 id за
  13 с, с ним — за 0.3 с.
* **TVL — наш** (`src/lib/data/tvlSanity.ts`): количества × карта `/api/prices`, по правилу
  `usePricesUsd` (нативный → WETH, стейбл из allowlist без цены → $1). Количество < 0 (или не число) →
  `negative`, токен без цены → `unpriced`; пол $1k, сортировка и обрезка до `first` — по нашему
  числу. Ключ (`verifyPoolKey`) сверяется только у оценённых строк, по убыванию TVL, пока не набрано
  `first`: восстановление ключа — до ~14k keccak на строку, и на Arbitrum 24 строки окна из 200
  блокировали event loop до таймаута собственного запроса.
* **Карта цен** вынесена из маршрута в `src/lib/server/tokenPrices.ts` (`cachedPrices`, Cushion,
  `tokenPricesUsd` — кэш, иначе last-good, иначе throw → проба `subgraph` падает в шлюз). Второго
  похода в шлюз за ценами нет.
* **Добор отрицательных** (`src/lib/data/discover.ts`, `negativeTvlBackfill`): ExploreStats
  запрашивается параллельно с сабграфом (`fetchGatewayPoolStats`, без восстановления ключей); ждём не
  дольше 3 с сверх сабграфа. V4-пулы шлюза, которых нет на витрине, спрашиваются у сабграфа по id
  (`fetchNegativeTvlPoolIds`) — отрицательные ниже окна иначе не найти, индекс ставит их последними.
  Отрицательные (в окне или по id) добираются строкой шлюза (`gatewayCandidates` с `onlyIds` — ключ
  восстанавливается только им). Сбой/таймаут → `discovery.tvl.backfill.failed`, витрина без добора.
* **Событие** `discovery.tvl.rejected` — по строке на причину: `chainId, source, reason, dropped,
  kept, pools[≤10]`, для `negative` ещё `backfilled`, `backfilledPools`.
* **`scripts/check-pools.mjs`**: печатает TVL первой строки; красный, если первая строка > $5e8 или
  её токена нет в `/api/prices/<chain>` (нативный — по WETH). На проде до деплоя — красный на
  Ethereum volatile (mUSD/AUR «$4 999 234 260») и Arbitrum volatile (UPD/USDC, UPD без цены).
* **Тесты**: `discover.test.ts` — (а) 37 ловушек + 13 неоценённых над ETH/LINK $23M, (б) добор
  USDT/USDS из-под окна, отрицательная строка в окне без шлюза, сбой добора; `pools.test.ts` —
  (б) `negative`, (в) `unpriced`, (г) `feeTier 625` → 500/10, порядок/пол/обрезка по нашему числу;
  `tvlSanity.test.ts`.
* `docs/data-sources.md` — схема, таблица кода и раздел «TVL на витрине — наш» с ценой решения.

Живая проверка тем же кодом против настоящих сабграфов и цен прода (2026-09-28): Ethereum volatile —
subgraph, 49 строк, 2.4 с; ETH/LINK 3000 $23.5M, ETH/WBTC 3000 $16.4M, WBTC/cbBTC 100 $14.6M,
ETH/USDC 500 $10.6M и ETH/USDT 500 $11.1M (добор), первая — PYUSD/USDS 5 $100.2M; ни одной строки без
цены. Ethereum stable — USDT/USDS 5 $50.2M, USDC/USDT 10/8/7, DAI/USDT 68 (добор). Arbitrum volatile —
subgraph, первая ETH/USDC 500 $9.2M, UPD/USDC нет. Unichain — без изменений по составу.

**Не сделано / осталось:**

* PYUSD/USDS 5 на Ethereum по нашему пересчёту — $100.2M, шлюз говорит $47.1M: количества в сабграфе
  положительные, но, похоже, завышены. Под порог $200M проходит; если критично — сверять с шлюзом
  (отдельная задача).
* Base volatile по-прежнему уходит в шлюз по `TimeoutError`: список Base отвечает ~5 с уже на
  `first: 50` — не регрессия этой задачи, но и не починено ею.
* Отрицательная строка, которой нет у шлюза, с витрины уходит (видна только в `discovery.tvl.rejected`).
* Пункты «Как проверить» 1–5 на проде — после деплоя.
