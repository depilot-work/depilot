# task_072 — Провал фоновой ревалидации кэша невидим для всех наблюдателей

**Ветка:** `task/072-stale-cache-visibility`
**Находка:** `qa-workspace/quality/findings/2026-08-20-a-failing-revalidation-serves-stale-and-tells-no-one.md`
**Severity:** S3 (домен A).

## Симптом

Четверо суток подряд приложение не может обновить кэш открытия пулов на Ethereum и отдаёт вместо
свежего ответа просроченный снимок. За это время ни один наблюдатель не сказал ни слова:

* `/api/health` — `status: "ok"`, `failed: []`, проба `discovery:1` зелёная;
* `health.probe.failed` — ноль строк с критичной пробой за все 90 часов жизни контейнера;
* внешняя синтетика — 287 OK / 0 FAIL за сутки, 863 OK / 0 FAIL за трое суток.

Состояние обнаружено только ручным чтением `docker logs`.

## Доказательство

Прод `d42bb2e9`, снято 2026-08-21 07:36–07:50 UTC.

Отказ в логе контейнера:

```
revalidating cache with key: …-stable-pools,1-[] Error: discovery returned no pools
  { tried: [ 'explore', 'topV4' ] }

24 ч — 561 событие · 72 ч — 718 · за всю жизнь контейнера — 717
```

Вердикт наблюдателя в тот же момент:

```
$ curl -sS https://unisafe.envelop.is/api/health | jq -c '.status, .failed, [.checks[]|select(.name=="discovery:1")]'
"ok"
[]
[{"name":"discovery:1","ok":true,"ms":9,"critical":true,"detail":"1 pools via gateway"}]
```

Витрина, которую эта проба и опрашивает:

```
$ curl -sS "https://unisafe.envelop.is/api/pools/1" | jq -c '{updatedAt, stale, n:(.pools|length)}'
{"updatedAt":1787282776753,"stale":null,"n":1}
# 03:26:16Z при съёме в 07:36:16Z ⇒ снимку 4 ч 10 мин при TTL 3600 с
```

Сравнение суток к суткам — отказов стало вчетверо больше, вердикт не изменился:

| | 2026-08-20 | 2026-08-21 |
|---|---|---|
| провалов ревалидации за 24 ч | 154 | **561** |
| `health.probe.failed` (критичные) | 0 | **0** |
| синтетика | 288 OK / 0 FAIL | 287 OK / 0 FAIL |
| `/api/health` | `ok`, `failed: []` | `ok`, `failed: []` |

## Корень

Три правильных по отдельности решения, не замкнутые в контур.

1. `EmptyDiscovery` бросается специально, чтобы пустой ответ не запинался в кэш («never cache a
   blank chain») — верно.
2. `unstable_cache` при провале ревалидации намеренно продолжает отдавать последнее хорошее
   значение — верно.
3. `probeDiscovery` спрашивает роут, а не библиотеку, специально: «that is the exact URL the create
   flow fetches, so the check covers the route, its cache and its stale-fallback too» — верно.

Вместе они дают наблюдателя, который по построению не отличает «данные свежие» от «данные последние
уцелевшие». Код пробы (`src/lib/server/health.ts`, ревизия `d42bb2e9`):

```ts
const body = (await res.json()) as { pools?: unknown[]; source?: string; stale?: boolean };
const count = Array.isArray(body.pools) ? body.pools.length : 0;
if (count === 0) return { ok: false, detail: `no pools (source ${body.source ?? "?"})` };
return { ok: true, detail: `${count} pools via ${body.source ?? "?"}${body.stale ? " (stale)" : ""}` };
```

`count === 1` ⇒ зелёная. Признак `body.stale` не помогает: `unstable_cache` отдаёт просроченную
запись по **успешной** ветке роута, а `stale: true` выставляется только когда исключение доходит до
обработчика запроса. Здесь оно происходит в фоне и до обработчика не доходит.

**Проверено и отвергнуто:** версия «проба ходит другим запросом, чем продукт». `probeDiscovery`
запрашивает `/api/pools/<chainId>` без параметров, а роут по умолчанию берёт
`stableOnly !== "false"` — то есть ровно тот ключ `stable-pools,1`, который и падает. Проба
спрашивает то же самое; менять её запрос бесполезно, надо смотреть на **возраст** ответа.

## Что делать

Два независимых шага.

**1. Возраст данных — в отчёт здоровья.** `probeDiscovery` уже получает `updatedAt` в теле ответа.
Сравнить его с `POOLS_REVALIDATE_SECONDS` и краснеть, когда снимок старше TTL с запасом:

```ts
const ageMs = body.updatedAt ? Date.now() - body.updatedAt : 0;
const stale = ageMs > 2 * POOLS_REVALIDATE_SECONDS * 1000;
return {
  ok: !stale,
  detail: `${count} pools via ${body.source ?? "?"}, snapshot ${Math.round(ageMs / 60000)}m old`,
};
```

Порог в два TTL — первое приближение; уточнять по факту первых ложных срабатываний, а не заранее.
`critical` оставить **false**: устаревший снимок не выводит продукт из строя, пока пулы отдаются, а
делать из этого 🔴 — тот же круг, что прошли в `task_061`.

**2. Провал ревалидации — в `failed[]`, а не только в stdout.** Писать ошибку фоновой ревалидации
тем же NDJSON, что и `health.probe.failed`:

```
{"evt":"cache.revalidate.failed","key":"stable-pools,1","tried":["explore","topV4"],"version":"…"}
```

Тогда у неё появляется тот же путь наружу, что у остальных диагностик, и она попадает под правило
длительности из находки `2026-08-17-a-red-probe-cannot-raise-an-alarm`.

Чего делать **не** надо: убирать `stale`-фолбэк или переставать бросать `EmptyDiscovery`. Оба
решения правильные; проблема не в них, а в том, что они молчат.

## Как проверить

1. **На стенде.** Заглушить апстрим discovery так, чтобы он отдавал пустой список, предварительно
   прогрев кэш живым ответом. Ожидание: пока снимок моложе порога — проба зелёная с возрастом в
   `detail`; после порога — красная, `detail` называет возраст. До фикса она зелёная всегда.
2. **Регресс.** Живой апстрим: проба зелёная, возраст близок к нулю, за сутки прогона нет ложных
   срабатываний на обычной ленивой ревалидации.
3. **На живом контуре**, пока состояние Ethereum держится (см. `task_071`):

   ```bash
   curl -s https://unisafe.envelop.is/api/health | jq -c '.failed'
   ```

   обязан содержать `discovery:1` в те часы, когда `updatedAt` витрины старше порога. На 2026-08-21
   07:36 UTC снимку было 4 ч 10 мин при TTL 1 ч, а `failed` был пуст — ровно эта пара и есть
   критерий.
4. `npm run lint && npm run typecheck && npm run coverage && npm run build`; тесты пробы живут в
   `src/lib/server/health.test.ts` и уже параметризованы по `fetchImpl`/`now`, новый случай ложится
   туда же.
