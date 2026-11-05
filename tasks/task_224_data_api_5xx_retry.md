# task_224 — data.v2 отвечает 503 раз в час, а одна неудачная попытка роняет ревалидацию целиком

**Ветка:** `task/224-data-api-5xx-retry` · **Статус:** открыта
**Находка:** `qa-workspace/quality/findings/2026-11-05-data-v2-503-fails-revalidation-without-retry.md`
**Severity:** S3 (домен A — прод и инфраструктура)

## Симптом

После перехода на Uniswap `data.v2` (`task_222`, в проде с 2026-11-03 07:40Z) сервис периодически отвечает
`503` на `ListPools` и `GetTokens`. Ревалидация кэша на этом падает целиком: в журнале пишется
`cache.revalidate.failed` с `reason: "uniswap data api 503"`, а витрина отдаёт прошлый снимок из подушки.
Пользователь сейчас этого не видит: подушка срабатывает, `/api/health` остаётся `ok`, синтетика не краснела.
Но каждая такая ошибка отодвигает свежесть данных на час. Если 503 придутся на несколько ревалидаций
подряд, снимок пройдёт порог `GATEWAY_STALE_MS`, и APR с витрины снимется (`task_218`/`task_221`).

Вторая половина: кэш APR страницы пула (`gateway-aprs,<chain>` в
`src/app/api/pool/[chainId]/[poolId]/route.ts`) падает на тех же 503 **молча**. Он не пишет
`cache.revalidate.failed` в `health.ndjson`, след остаётся только в stdout контейнера стектрейсом Next.
Этот stdout умирает вместе с контейнером. Ровно этот класс «ревалидация падает, и никто не знает» закрывал
`task_072` для `/api/pools`.

## Доказательство

Прод `unisafe_prod`, окно 2026-11-04 07:30Z → 2026-11-05 07:30Z (снято через `envelop-devops`).

`/home/devops/unisafe/logs/health.ndjson`, фильтр по `t` за 24 ч:

* `cache.revalidate.failed` — **27**, все `reason: "uniswap data api 503"`;
* ключи: `all-pools,8453` 6, `token-prices,8453` 5, `all-pools,42161` 5, `all-pools,130` 4,
  `stable-pools,1` 3, `all-pools,1` 3, `stable-pools,42161` 1;
* по версиям: `67a9894f` 4, `69d50761` 5, `18860b84` 5, `6113d7ac` 5, `6e2e53f2` 8;
* `cushion.restored` 17: подушка каждый раз отработала.

Это не только холодный старт. Версия `6e2e53f2` поднялась в 15:34:20Z, а её 8 отказов пришлись на 16:34:31Z,
17:39Z и 18:39:33Z. Это часовые ревалидации, а не первый запрос после старта. 11-04 класс встретился 5 раз
(4 на холодном старте `b425860e`, 1 в 08:40:59Z).

stdout `unisafe_prod` (`docker logs`, 15:34Z → 07:09Z): кроме тех же 8 строк `cache.revalidate.failed`, есть
**5 стектрейсов в 05:33:38Z** вида

```
revalidating cache with key: ()=>(0,r.X)(e)-gateway-aprs,42161-[] Error: uniswap data api 503
  { method: 'ListPools', status: 503 }
```

В `health.ndjson` за это время записей нет: последняя — в 04:51:57Z.

Код (`origin/master` `6e2e53f`):

* `src/lib/data/dataApiV2.ts`, `dataApiPost`: один `fetch`, при `!res.ok` сразу `throw new DataApiError(method, res.status)`.
  Повтора нет ни на 5xx, ни на таймаут.
* `listV4Pools` бросает на первой неудачной странице («half a list would silently drop pools»), так что 503 на
  любой странице роняет весь ключ.
* `src/app/api/pool/[chainId]/[poolId]/route.ts:41`, `cachedGatewayAprs`: `unstable_cache(() => fetchGatewayPoolAprs(chainId), ["gateway-aprs", …])`
  без `try/catch` и `logHealthLine`. Сравни с `cachedDiscover` в `src/app/api/pools/[chainId]/route.ts:53–71`.

## Корень

1. `data.v2` — сервис без SLA и без документации (см. шапку `dataApiV2.ts`), кратковременные 503 у него обычны.
   Клиент трактует одну неудачную попытку как окончательный отказ.
2. В ключе `gateway-aprs` фоновая ревалидация бросает мимо журнала (тот же механизм, что разобран в комментарии
   `cachedDiscover`: Next глотает исключение фоновой ревалидации).

## Что делать

1. В `dataApiPost` повторять запрос при `status >= 500` (и при `429`) — до 2 повторов с паузой ~250 мс и ~750 мс
   (можно с небольшим джиттером). На 4xx, кроме 429, не повторять: в частности, 410 должен по-прежнему
   выходить сразу, по нему `task_222` отличает «сервис закрыт». Общий бюджет — не больше
   `DATA_API_TIMEOUT_MS` на попытку. Если таймаут повторяется, допустимо его не повторять, чтобы час ревалидации
   не затянулся.
2. В `cachedGatewayAprs` (`src/app/api/pool/[chainId]/[poolId]/route.ts`) обернуть `fetchGatewayPoolAprs` так же,
   как `cachedDiscover`: при исключении писать `logHealthLine` с `evt: "cache.revalidate.failed"`,
   `key: "gateway-aprs,<chain>"`, `reason`, `t`, `version`, затем пробросить исключение дальше.
3. Юнит-тесты (только добавить, существующие не трогать): `dataApiPost` повторяет на 503 и возвращает ответ
   второй попытки; не повторяет на 410 и на 400; после исчерпания попыток бросает `DataApiError` с последним
   статусом. Для п. 2 — тест, что отказ `fetchGatewayPoolAprs` даёт строку `cache.revalidate.failed` с ключом
   `gateway-aprs,<chain>`. Если вынести обёртку в функцию проще, вынести.

Не делать: не глотать ошибку и не кэшировать пустую карту — подушка и правило «throw не кэшируется» остаются как есть.

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные, новые тесты проходят.
2. После выката: за 24 ч в `health.ndjson` число `cache.revalidate.failed` с `uniswap data api 503` заметно
   ниже 27/сутки (ориентир — единицы). Остаток означает исчерпанные повторы, а не одиночный 503.
3. В `health.ndjson` появляются (или честно отсутствуют) строки `key: "gateway-aprs,<chain>"`. В stdout
   `docker logs` стектрейсы `gateway-aprs` без парной строки в ndjson больше не встречаются.
4. `/api/health` `ok`, синтетика без FAIL.
