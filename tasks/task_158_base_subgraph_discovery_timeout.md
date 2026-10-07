# task_158 — витрина Base снова на сабграфе: запрос не укладывается в 5 с после task_126, и отказ не логируется

Находка: `qa-workspace` `quality/findings/2026-10-01-base-shelves-on-the-gateway-while-the-subgraph-is-current.md` (S3).
Ветка: `task/158-base-subgraph-discovery-timeout`.

**Статус:** done (2026-10-07) Продолжение п.5 `task_120` (решение по данным).

## Симптом

Обе витрины Base идут со шлюза, хотя сабграф Base свежий. Стейбл-витрина — **1 пара** (USDC/USDT 0.07 % $209k),
09-26 на сабграфе было 8.

```
$ curl -sS https://unisafe.envelop.is/api/pools/8453 | jq -c '{source,tried,n:(.pools|length)}'
{"source":"gateway","tried":["subgraph","explore"],"n":1}
$ curl -sS 'https://unisafe.envelop.is/api/pools/8453?stableOnly=false' | jq -c '{source,tried,n:(.pools|length)}'
{"source":"gateway","tried":["subgraph","explore"],"n":37}
$ curl -sS https://unisafe.envelop.is/api/health | jq -r '.checks[]|select(.name=="subgraph:8453")|.detail'
indexed to block 52025233          # rpc:8453 — 52025234
```

Так на двух daily подряд 2026-10-01 (02:22Z на `68a1c508`, 07:31Z на `d6c07ca0`).

## Доказательство причины

* `health.ndjson` на проде: `cache.revalidate.failed` `stable-pools,8453` — 57 записей с 09-30 00:27Z (деплой
  `task_126`), пик 09-30 03–12Z. Причина — `subgraph` `TimeoutError` 5000 мс, затем `explore` пусто (формат
  `task_120`).
* С 03:35Z 10-01 записей нет, хотя витрина на шлюзе: `src/app/api/pools/[chainId]/route.ts:74–86` пишет `tried`
  с деталями только при **пустом** итоге. Сейчас шлюз отдаёт 1 строку, и отказ сабграфа не виден нигде —
  ни в логе, ни в ответе (`tried` наружу — только имена).

## Корень (гипотеза, подтвердить замером)

`task_126` изменил запрос витрины (`src/lib/data/pools.ts`):

* окно `pools(first: Math.max(first, SUBGRAPH_WINDOW))`, `SUBGRAPH_WINDOW = 200` (`:215, :307`);
* убран пол `totalValueLockedUSD_gte` (`:298–302`), оставлены только `feeTier_lte` и потолок `_lt 1e10`.

На пути с allowlist (`stableOnly`, `token0_in`/`token1_in`, `:289–292`) это значит: отсортировать по TVL **все**
стейбл-пары Base, включая пыль, — индексер Base не укладывается в `SUBGRAPH_TIMEOUT_MS = 5_000` (`:216`).
Пол убирали ради отрицательных балансов Ethereum; эти пулы и так возвращаются дозаливкой из шлюза
(`discover.ts` `negativeTvlBackfill`), а не через окно сабграфа.

## Что сделать

1. **Видимость сначала.** Если сабграф отказал или вернул пусто, а фолбэк ответил непусто, — писать
   `logHealthLine` с `evt: "discovery.subgraph.fallback"` (`chainId`, `key`, `tried` с `outcome/ms/detail`). Это
   закрывает дыру `task_120`: сейчас причина видна только при полной пустоте.
2. **Замер.** Скриптом или в тесте с живым ключом (локально, не в CI) — время запроса витрины Base
   (stable с allowlist и all) в трёх вариантах: как сейчас; с `totalValueLockedUSD_gte: "1000"`; с окном `first`
   вместо 200 на пути с allowlist. Цифры — в MR.
3. **Исправление по замеру.** Рекомендуемо — на пути с allowlist вернуть пол по TVL индекса (отрицательные
   балансы приходят дозаливкой, окно им не нужно) и/или окно `first`. `SUBGRAPH_TIMEOUT_MS` не поднимать
   без оглядки на бюджет health-пробы (8 с на холодный discovery, `discover.ts` комментарий над `subgraphData`).
   Проверить, что Ethereum не теряет строки (стейбл 9 / volatile 49 на 2026-10-01).

## Как проверить

1. Прод, два daily подряд: `curl -sS https://unisafe.envelop.is/api/pools/8453 | jq -c '{source,n:(.pools|length)}'`
   → `source: "subgraph"`, `n` ≥ 6; volatile — `source: "subgraph"`.
2. `health.ndjson` за 24 ч: `stable-pools,8453` — не больше единиц; `discovery.subgraph.fallback`, если был, — с
   `detail`.
3. Ethereum не беднеет: `/api/pools/1` ≥ 9, `?stableOnly=false` ≥ 49.
4. `npm run lint && npm run typecheck && npm run coverage && npm run build`.

## Решение (2026-10-07)

### Замер (п.2) — гипотеза о запросе не подтвердилась

Живой ключ, локально, сабграф Base `Gqm2b5…`, 2026-10-07 ≈ 09:40Z, по 2–3 прогона каждого варианта:

| Запрос | мс |
|---|---|
| `{ _meta { block { number } } }` | 160–300 |
| витрина stable как сейчас (окно 200, без пола) | 4 776 / 5 531 / 7 887 / 8 563 / 10 174 |
| то же с `totalValueLockedUSD_gte: "1000"` | 4 487 / 5 413 / 5 788 / 7 391 |
| то же с окном 50 | 4 990 / 5 456 / 8 298 |
| **запрос до `task_126`** (пол 1000, окно 50, без `feeTier_lte`/потолка) | 8 390 / 8 582 |
| без `orderBy`, `first: 1000` | 4 661 / 8 885 |
| `orderBy: liquidity` | 7 206 / 11 497 |
| без фильтра `hooks` | 15 143 / 15 285 — `bad indexers` |
| витрина all (volatile) как сейчас | 5 469 / 5 586 / 5 657 |
| Ethereum stable как сейчас (контроль) | 471 / 535 / 710 |

Медленный не запрос `task_126`, а индексер Base: любая выборка `pools` со стейбл-фильтром — 4.5–11 с,
включая прежний запрос. Пол TVL и окно ничего не дают, поэтому п.3 «вернуть пол» не сделан.

### Что сделано

* п.1 `api/pools/[chainId]/route.ts`: `discovery.subgraph.fallback` в `health.ndjson`, когда витрина пришла со
  шлюза непустой, а сабграф дал `error`/`empty` — `chainId`, `key`, `kept`, `tried` с `outcome/ms/detail`.
* п.3 `pools.ts`: `SUBGRAPH_WINDOW_TIMEOUT_MS = { 8453: 10_000 }` — бюджет **только оконного** запроса и только
  на Base; запросы по `id_in` (дни комиссий, отрицательные балансы) и другие сети — по-прежнему 5 с. Цена —
  холодный кэш после деплоя: первый discovery Base может занять до 10 с при бюджете пробы 8 с, т.е.
  `discovery:8453` краснеет на первую минуту после деплоя — так он краснеет и сейчас (деплой #376).
* Ethereum не затронут: бюджет и запрос те же.
* Тесты: `pools.test` — `AbortSignal.timeout(10_000)` на 8453 и `5_000` на 1; `route.test` — запись
  `discovery.subgraph.fallback` с `TimeoutError` при непустом шлюзе и тишина, когда сабграф ответил.

