# task_116 — Страница пула ждёт индекс без таймаута: 10 с TTFB на каждом пуле Ethereum, 502 вне шлюза, и ни строки в логе

**Статус:** done (2026-09-21, в master) · **Ветка:** `task/116-pool-fetch-timeout-and-error-cache` · **Заведено:** quality-duty daily 2026-09-17
**Находка:** `qa-workspace/quality/findings/2026-09-17-ethereum-pool-page-waits-ten-seconds-for-an-index-that-never-answers.md`
**Severity:** S3 (домен A). **Корень:** `src/lib/data/pools.ts` `fetchPool` + `src/lib/data/poolCache.ts` + `src/app/api/pool/[chainId]/[poolId]/route.ts`.

## Симптом

С первого деплоя task_106 (16.09, ~19:30Z) на Ethereum сконфигурирован официальный V4-сабграф
`DiYPVdyg…`, и шлюз The Graph отвечает на запрос `pool` не данными, а `bad indexers` — все шесть
индексеров `Unavailable(too far behind)` / `BadResponse(indexing_error)` / `no status`. Проба
`subgraph:1` красная с 2026-09-16 19:28:27Z (🟡 синтетики ушло в 20:28:37Z). Это известно и записано
в задаче («стоит некритичной красной пробы и фолбэка на explore-шлюз»).

Не записано, во что это обходится странице пула:

1. **Каждый** запрос `/pool/1/<id>` и `/api/pool/1/<id>` ждёт ответа шлюза **≈ 9–12 с** до первого
   байта. Ошибка не кэшируется, поэтому платит каждый визит, не первый.
2. Пул, которого нет в топ-100 explore-шлюза (сегодня — наш бывший единственный stable-пул
   `0xe018…56a5`, $698k, ниже отсечки $714k; и любой пул, до которого пользователь дошёл по ссылке
   из позиции), получает **HTTP 502**, а страница — красную панель «Failed to load pool.». Вчера,
   без сабграфа, тот же URL отдавал `{"pool":null}` 200 и «Pool not found.». Тело 502 с
   `{pool:null,error}` до браузера не доходит: Cloudflare подменяет 5xx origin'а на свой
   `error code: 502` (`text/plain`, без `cf-cache-status`).
3. Ни 502, ни 10-секундный ответ **не оставляют следа**: в `docker logs` контейнера `327a0b23` за
   всё окно (21:17 → 07:41Z, 310 строк) нет ни одной строки про `/api/pool/`, `bad indexers` или
   chain 1 — только `health.probe.failed subgraph:1 TimeoutError` ×253; в `health.ndjson` — то же.
   Единственное место, где 502 виден, — access-log traefik (5 строк, все — пробы дежурного).

## Доказательство (прод, версия `327a0b23`, 2026-09-17 07:36–07:40Z)

```
$ curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" \
    https://unisafe.envelop.is/api/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9   # USDT/USDS, первый пул витрины
200 10.733887s
$ curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" \
    https://unisafe.envelop.is/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9
200 11.546316s
$ curl -sS https://unisafe.envelop.is/api/pool/1/0x3b1b…d5b9 | jq -c '{pool, poolError: .poolError[0:80], apr}'
{"pool":null,"poolError":"bad indexers: {0x2f09092aacd80196fc984908c5a9a7ab3ee4f1ce: Unavailable(no status: fai","apr":{"pct":0.6011161204207087,"windowDays":1,"source":"gateway"}}

$ curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" \
    https://unisafe.envelop.is/api/pool/1/0xe018f09af38956affdfeab72c2cefbcd4e6fee44d09df7525ec9dba3e51356a5   # пул ниже отсечки шлюза
502 11.807567s        # повтор: 502 9.082540s
$ curl -sS https://unisafe.envelop.is/api/pool/1/0xe018…56a5
error code: 502       # тело Cloudflare, JSON роута потерян
$ curl -sS https://unisafe.envelop.is/pool/1/0xe018…56a5 -o page.html -w "%{http_code} %{time_total}s\n"
200 10.742849s
$ grep -c "Failed to load pool" page.html
2

# с localhost прод-бокса (минуя Cloudflare) тело роута видно:
GET /api/pool/1/0xe018…56a5 → 502, 11.69 s, 552 B
{"pool":null,"error":"bad indexers: {0x2f09…: Unavailable(no status: failed to get indexing progress), 0x3b9b…: BadResponse(no attestation: indexing_error), 0x6f9b…: Unavailable(too far behind), …}"}

# traefik unisafe@docker, окно 05:03 → 07:41Z: 187 запросов, 200 ×182, 502 ×5 — все пять /api/pool/1/…
# 07:36:58 GET /api/pool/1/0xe018f09a…56a5  502 552B 11744ms · 07:38:02 … 502 552B 9019ms
# GET /pool/1/0x3b1b…d5b9 200 11483ms · GET /api/pool/1/0x3b1b…d5b9 200 10654ms · GET /pool/1/0xe018…56a5 200 10669ms

# для сравнения — те же роуты на сетях, где сабграф отвечает
$ curl … /api/pool/130/0x77ea…59c9 → 200 0.269s ; /api/pool/42161/0xab05…4fd2 → 200 0.284s ; /api/pool/8453/0x867d…32c4 → 200 0.282s
$ curl … /api/pool/130/<несуществующий id> → 200 0.88s {"pool":null}   # а на chain 1 тот же id → 502 за 0.7 с
```

`/api/health` на 07:35Z: `subgraph:1` `ok:false`, `critical:false`, `ms 4000`, `detail: TimeoutError`
(проба даже не успевает получить `bad indexers` — её бюджет 4 с, шлюз отвечает позже; в
`health.ndjson` за ночь 291 такая запись, ms от 4000 до 12767).

## Корень

`src/lib/data/pools.ts:323` `fetchPool`:

```ts
const res = await fetch(url, { method: "POST", headers: …, body: JSON.stringify({ query }) });
```

— **без `signal: AbortSignal.timeout(...)`**. Коммит `8765b95` (task_106, 16.09) дал 5 с соседней
`fetchHooklessPools` ровно с этой мотивацией («фолбэк на шлюз работает, только если вызов вообще
заканчивается»), а `fetchPool` тем же коммитом не тронут. Шлюз The Graph при `bad indexers`
перебирает индексеров и отвечает через ~9–11 с — это и есть измеренный TTFB.

`src/lib/data/poolCache.ts` `cachedPoolLoader` оборачивает `fetchPool` в `unstable_cache`
(`revalidate: 300`), но исключение из кэшируемой функции Next не кэширует — следующий запрос идёт в
шлюз снова. Поэтому «первый визит 10 с, дальше из кэша» не работает: 10 с — на каждом.

502 — осознанное правило `route.ts` («Only a total loss is a server error», task_066): `poolError`
есть, `apr` нет (пул вне ответа шлюза). Правило написано, когда сабграф был единственным источником
метаданных пула; сейчас у страницы есть `facts` шлюза (task_105/106 `loadCandidates`), но для пула
вне топ-100 их тоже нет — и итог для настоящего пула тот же, что для несуществующего.

Молчание в логе: `loadPoolView` складывает исключение в `poolError` и ничего не пишет; роут отдаёт
502 тоже молча. Структурного события класса `pool.fetch.failed` нет (ср. `hygiene` п.22 о per-pool
ревалидации).

## Что делать

1. `fetchPool`: `signal: AbortSignal.timeout(POOL_STATS_TIMEOUT_MS)` — бюджет такой, чтобы страница
   пула укладывалась в приличный TTFB (2–3 с: при живом сабграфе ответ приходит за 0.2–0.3 с, см.
   130/42161/8453 выше). Таймаут — тот же класс исключения, что `bad indexers`, и попадает в
   `poolError` тем же путём.
2. Отрицательный кэш на ошибку индекса: короткий (60 с) слой на `(chainId)` — «последняя ошибка +
   время», чтобы при красном сабграфе страница отвечала из фолбэка сразу, а шлюз спрашивался не
   чаще раза в минуту. Не кэшировать `null` (пула нет) дольше обычного.
3. Отличать «индекс не отвечает» от «пула нет» в ответе роута: при `poolError` и отсутствии `apr`
   отдавать **200** с `{pool:null, apr:undefined, poolError}` и пусть клиент показывает панель
   «index is not answering» (task_080) вместо «Failed to load pool.»; 502 оставить только на
   исключение самого роута. Тело 502 всё равно не доходит через Cloudflare, так что как канал для
   клиента этот код бесполезен.
4. Одно структурное событие `{"evt":"pool.fetch.failed","chainId","poolId","reason","ms"}` в тот же
   сток, что `cache.revalidate.failed` (stdout + `health.ndjson`), не чаще раза в минуту на сеть.
5. Проба `subgraph:1` (`health.ts`): либо бюджет пробы ≥ таймаута сабграфа, либо в `detail`
   писать причину из последнего `poolError`/ревалидации — сейчас проба говорит `TimeoutError`, а
   правда — `bad indexers`.

## Как проверить

```
# при красном subgraph:1 (сейчас) — TTFB страницы пула Ethereum
curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" https://unisafe.envelop.is/pool/1/0x3b1b…d5b9
# ожидание: 200, < 3 с на первом запросе и < 0.5 с на следующих 60 с

curl -sS -o /dev/null -w "%{http_code}\n" https://unisafe.envelop.is/api/pool/1/0xe018…56a5
# ожидание: 200 (pool:null + poolError), не 502; страница — «index is not answering», не «Failed to load pool.»

# в docker logs после такого запроса — одна строка {"evt":"pool.fetch.failed","chainId":1,…}

# unit: fetchPool с fetch, который никогда не резолвится, отвергается за POOL_STATS_TIMEOUT_MS
```

Регрессии: `poolCache.test.ts`, `poolView.test.ts`, `health.test.ts`; визуальный сьют — фикстуры
(task_096) роут не трогают.

## Сделано (2026-09-21)

1. `pools.ts`: `fetchPool` с `signal: AbortSignal.timeout(POOL_STATS_TIMEOUT_MS = 3000)`.
2. `poolCache.ts`: отрицательный кэш **на сеть** (`POOL_ERROR_TTL_MS = 60 000`) внутри кэшируемой
   функции `cachedPoolLoader`: свежий отказ индекса бросается сразу, без похода наверх; `null` не
   запоминается. `recentPoolFetchError(chainId)` — наружу для пробы.
3. `route.ts`: при `poolError` без `apr` — **200** `{pool:null, poolError}` с `max-age=60`; 502 только на
   исключение самого `loadPoolView`. Заодно `indexedAt` на верхнем уровне ответа (task_121).
   Страница: вместо «Failed to load pool.» — `poolUnavailableCopy()` («…index is not answering, and no
   other source lists it», `data-testid="pool-index-unavailable"`).
4. Событие `{"evt":"pool.fetch.failed","t","chainId","poolId","reason","ms","version"}` через
   `logHealthLine` (stdout + `health.ndjson`), не чаще раза в минуту на сеть; `reason` — имя исключения
   (`TimeoutError`) либо сообщение до 160 символов.
5. `probeSubgraph`: на исключении fetch (таймаут) при свежем отказе загрузчика — `detail:
   "TimeoutError; last pool fetch: bad indexers: {…}"`; без него — как раньше.

Тесты: `poolCache.test.ts` (минута без похода наверх, соседняя сеть не задета, одна строка на минуту,
`null` не запоминается, `TimeoutError` по имени), `pools.test.ts` (сигнал у `fetchPool`),
`health.test.ts` (проба называет причину / одно имя без неё), `poolView.test.ts` (текст).
