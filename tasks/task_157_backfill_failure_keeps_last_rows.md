# task_157 — отказ дозаливки шлюза не должен на час стирать стейбл-витрину Ethereum

Находка: `qa-workspace` `quality/findings/2026-10-01-ethereum-stable-shelf-caches-a-partial-answer-when-the-backfill-times-out.md` (S3).
Ветка: `task/157-backfill-failure-keeps-last-rows`.

**Статус:** done (2026-10-07)

## Симптом

С 06:40:21Z 2026-10-01 `/api/pools/1` (стейбл-витрина Ethereum, мастер Stable) отдаёт **2 пула вместо 9**:

```
$ curl -sS https://unisafe.envelop.is/api/pools/1 | jq -c '{source,n:(.pools|length),upd:((.updatedAt/1000)|todate)}'
{"source":"subgraph","n":2,"upd":"2026-10-01T06:40:21Z"}
$ curl -sS https://unisafe.envelop.is/api/pools/1 | jq -c '[.pools[]|{p:(.symbol0+"/"+.symbol1),fee,tvl:(.tvlUsd|floor)}]'
[{"p":"PYUSD/USDS","fee":5,"tvl":100194197},{"p":"USDC/USDT","fee":500,"tvl":2783}]
```

Пропали USDT/USDS 5 ($50.07M), USDC/USDT 10/8/7 ($6.68M / $4.04M / $3.70M), USDE/USDC 25, DAI/USDT 68,
USDE/USDT 45 — всего ≈ $66M. Это ровно строки, которые витрина получает дозаливкой из шлюза (`task_126`):
сабграф держит эти пулы с отрицательным балансом. В ответе нет ни `stale`, ни признака неполноты.

## Доказательство

stdout `unisafe_prod` (`d6c07ca0`):

```
03:35:08Z discovery.tvl.rejected chainId 1 negative kept 9 backfilled 7   (stable)
04:35:23Z ... kept 9 backfilled 7
05:38:09Z ... kept 9 backfilled 7
06:40:21.412Z {"evt":"discovery.tvl.backfill.failed","chainId":1,"reason":"TimeoutError"}
06:40:21.415Z discovery.tvl.rejected chainId 1 negative dropped 129 kept 2 backfilled 0   (stable)
06:40:22.557Z discovery.tvl.rejected chainId 1 negative dropped 41 kept 50 backfilled 20  (all-pools — удалось)
```

Подушка `logs/snapshots/stable-pools-1.json` (mtime 06:43:06Z) тоже содержит `n=2`.

## Корень

* `src/lib/data/discover.ts:155,186` — дозаливка ждёт ответ ExploreStats не дольше `BACKFILL_WAIT_MS = 3_000`.
* `discover.ts:195–205` — на отказ `negativeTvlBackfill` возвращает `[]`, и `discoverPools` возвращает витрину
  только из сабграфных строк как полноценный ответ.
* `src/app/api/pools/[chainId]/route.ts:87` — `unstable_cache` хранит этот ответ весь `revalidate` (час);
  `:106` — `lastGood.set(key, data)` перезаписывает им подушку. Неполный ответ живёт час и переживает рестарт.

На Ethereum у стейбл-витрины 7 из 9 строк — дозаливка, так что один таймаут стирает 78 % витрины. У
волатильной — 20 из 49, та же механика, эффект меньше. Тот же класс — `backfill.failed` 42161 ×5 за 09-30.

## Что сделать

1. **Не беднеть при отказе дозаливки.** Когда `negativeTvlBackfill` упал, взять строки `source: "gateway"` из
   последнего удачного снимка того же ключа (`lastGood` в роуте — или передать их в `discoverPools`) и подмешать,
   исключив `poolId`, которые уже есть на витрине. Строки уже сверены с `poolId` (`task_105`), их TVL — прошлого
   цикла, это лучше пустоты. Альтернатива (проще, грубее): бросить из `discoverPools` отказ ревалидации, если
   дозаливка упала, а прошлый снимок содержал дозаливку, — тогда `unstable_cache` оставит прежний ответ, а
   foreground вернёт `lastGood` со `stale: true`. Выбрать после чтения `Cushion`/`unstable_cache`; в MR
   объяснить, почему.
2. **Подушку не затирать беднее.** `lastGood.set` не должен заменять снимок с дозаливкой снимком без неё, если
   дозаливка отказала (вытекает из п.1 при любом варианте — проверить отдельно).
3. **Видимость.** `discovery.tvl.backfill.failed` — писать и в `health.ndjson` (`logHealthLine`), не только в
   stdout: сейчас история событий пропадает с каждым деплоем. В той же записи — сколько строк перенесено из
   прошлого снимка.
4. `BACKFILL_WAIT_MS` не трогать без замера: он защищает здоровую сабграфную витрину от `TimeoutError` пробы.

## Как проверить

1. Юнит в `discover.test.ts` (или в тесте роута): шлюз дозаливки не отвечает дольше бюджета, прошлый снимок
   ключа `stable-pools,1` содержит 7 строк `gateway` → результат содержит эти 7 строк; подушка после цикла не
   беднее прежней.
2. Юнит: прошлого снимка нет → поведение как сейчас (только сабграфные строки) и запись `backfill.failed`.
3. Прод, 24 ч после деплоя: в `health.ndjson` видны `discovery.tvl.backfill.failed` (если были);
   `curl -sS https://unisafe.envelop.is/api/pools/1 | jq '.pools|length'` ≥ 9 на каждом daily.
4. `npm run lint && npm run typecheck && npm run coverage && npm run build`.

## Решение (2026-10-07)

Выбран вариант «подмешать», а не «отказаться от ревалидации». Отказ оставлял бы в `unstable_cache` старый
ответ целиком — без свежих сабграфных строк — и гонял бы discovery на каждом запросе, пока шлюз лежит;
подмешивание обновляет сабграфные строки по расписанию, а подушка не беднеет автоматически.

* `discover.ts`: `negativeTvlBackfill` возвращает `{ pools, failed? }`; `discoverPools` кладёт причину в
  `backfillFailed` (вне провода, как `probes`). Новая `carryBackfill(pools, previous, first)` — строки
  `source: "gateway"` прошлого снимка, только если тот был **сабграфным** (целая витрина-фолбэк шлюза —
  другой ответ, не дозаливка), только `poolId`, которых нет на витрине; сортировка по TVL, срез `first`.
* `api/pools/[chainId]/route.ts`: при `backfillFailed` — `carryBackfill(wire.pools, await lastGood.get(key))`
  до кэша и подушки; `logHealthLine` `discovery.tvl.backfill.failed` с `key`, `reason`, `carried`, `kept`
  (stdout-строка из `discover.ts` осталась).
* `BACKFILL_WAIT_MS` не тронут (п.4).
* Тесты: `carryBackfill` — перенос по TVL, без дублей и без старых сабграфных строк, ничего без снимка и
  из гейтвей-фолбэка, срез `first`; `discover.test` — `backfillFailed` при 502 шлюза; новый
  `route.test.ts` — 9 строк → отказ дозаливки → снова 9, запись в `health.ndjson` `carried: 7`, второй
  отказ подряд — всё ещё 9 (подушка не обеднела). На старом роуте тест падает с 2 строками.

