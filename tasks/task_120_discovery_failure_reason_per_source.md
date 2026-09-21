# task_120 — `cache.revalidate.failed` называет опрошенные источники, но не их исход: 18 отказов Base за 13 ч, причина неизвестна

**Статус:** done (2026-09-21, в master; п.5 — после недели журнала) · **Ветка:** `task/120-discovery-failure-reason-per-source` · **Заведено:** quality-duty daily 2026-09-19
**Находка:** `qa-workspace/quality/findings/2026-09-19-base-stable-discovery-fails-every-hour-and-cannot-say-why.md`
**Severity:** S3 (домен A). **Корень:** `src/lib/data/discover.ts:48-56` (проглоченное исключение), `src/app/api/pools/[chainId]/route.ts:69-80` (событие).

## Симптом

Ревалидация ключа `stable-pools,8453` падает с `discovery returned no pools` на **первой попытке
почти каждой часовой ревалидации** — 09-19: 19:31, 20:36, 20:41, 21:41, 22:41, 00:51 ×3, 00:56 ×3,
01:01, 02:01, 03:06, 04:11 (18 за 13 ч 10 мин от старта контейнера `c2468c9b`; в `health.ndjson`
за сутки 29, из них 11 ещё на `420a3363`). Третий день подряд (09-17 ×6, 09-18 ×6/×11). Повтор
через 5 минут проходит — снимок на 07:35Z «15m old», витрина полная, `discovery:8453` зелёная.
Пользователь ничего не видит благодаря подушке `task_115`; цена появится на холодном старте без
подушки (09-11: 6 из 8 деплоев) или при отказе, который не пройдёт с повтора (09-08: 35 мин
пустой Base).

Событие при этом **не говорит, что случилось**:

```
{"evt":"cache.revalidate.failed","t":1789755992512,"key":"stable-pools,8453",
 "reason":"discovery returned no pools","tried":["subgraph","explore","topV4"],"version":"c2468c9b"}
```

Три имени — и ни одного исхода. Для stable-пар на Base `explore` и `topV4` пусты по построению
(`discover.ts:61`: «on Base the V4 pools fall below that cutoff»), то есть отказал один источник —
сабграф, — а как именно (таймаут 5 с? `subgraph 502`? `bad indexers`? пустой ответ на запрос с
allowlist?) — из журнала не восстановить. Три возможных корня, три разные задачи, одна строка.

## Доказательство (прод, `docker logs unisafe_prod`, снято 09-19 07:37Z)

```
$ docker logs --since 48h unisafe_prod 2>&1 | grep -c '{"evt":"cache.revalidate.failed"'
20
$ … | grep '{"evt":"cache.revalidate.failed"' | grep -o '"key":"[^"]*"' | sort | uniq -c
     18 "key":"stable-pools,8453"     first 09-18 18:26:32Z  last 09-19 04:11:42Z   tried [subgraph,explore,topV4]
      1 "key":"stable-pools,1301"     tried []   — check:pools дежурного
      1 "key":"all-pools,1301"        tried []   — то же
$ curl -sS https://unisafe.envelop.is/api/health | jq -c '.checks[] | select(.name|test("8453"))'
{"name":"rpc:8453","ok":true,…} {"name":"subgraph:8453","ok":true,"ms":211,"detail":"indexed to block 51506875"}
{"name":"discovery:8453","ok":true,"detail":"12 pools via subgraph, snapshot 15m old"} …
```

Проба `subgraph:8453` (лёгкий запрос) за те же сутки красная 4 раза — не 29.

## Корень

`src/lib/data/discover.ts`:

```ts
  if (v4SubgraphUrl(chainId)) {
    tried.push("subgraph");
    try {
      const pools = await fetchHooklessPools(chainId, { stableOnly, first, minTvlUsd });
      if (pools.length > 0 || !gatewayAvailable) return { source: "subgraph", pools, tried };
    } catch (e) {
      if (!gatewayAvailable) throw e; // no fallback source for this chain
    }
  }
```

Исключение сабграфа на сети со шлюзом проглатывается без следа. Дальше `fetchGatewayPools` и
`fetchTopV4Pools` для Base-stable возвращают `[]` штатно, и `route.ts:69-80` пишет «no pools» с
тремя именами. Гипотеза о самом отказе (подтверждает эта задача, не находка): холодный запрос
stable-пар Base с `poolDayData(first: 14)` на 12 пулов не укладывается в `SUBGRAPH_TIMEOUT_MS` =
5 000 мс на гейтвее The Graph, а повтор через 5 мин попадает в разогретый кэш гейтвея. За —
регулярность (первая попытка каждого часа); против — не измерено: таймаут введён `task_106` по
Ethereum, Base не замерялся.

## Что сделать

1. **Исход каждого источника — в `tried`.** Внутренний тип `DiscoveryProbe` → `{ source, outcome:
   "ok" | "empty" | "error", ms, detail? }`; `detail` для ошибки — как у пробы `subgraph:<chain>`
   в `health.ts` (имя ошибки / `subgraph NNN` / первые 120 символов сообщения `bad indexers`).
   Заполнять во всех трёх ветках `discoverPools`, включая `catch`.
2. **Событие несёт исходы.** В `route.ts` `cache.revalidate.failed` пишет массив исходов целиком
   (и в stdout, и в `health.ndjson` через `logHealthLine`). В `discovery.poolkey.unresolved` ничего
   не менять.
3. **Наружу — как было.** `DiscoveryResult.tried` в ответе `/api/pools/<chain>` остаётся массивом
   имён (`tried.map(p => p.source)`): `check:pools`, фронт (`NoPoolsFound`) и чек-лист дежурного
   читают его именно так. Проба `discovery:<chain>` в `health.ts` — тоже без изменений.
4. Тест: `discoverPools` при `fetchHooklessPools` → throw `TimeoutError` и пустом шлюзе даёт
   `tried[0] = { source: "subgraph", outcome: "error", detail: "TimeoutError" }`.
5. **Вторая часть — после недели журнала**, отдельным решением по данным: если исход —
   `TimeoutError`, поднять таймаут для Base/stable или брать `poolDayData` отдельным запросом; если
   `bad indexers` — это класс `subgraph:1`, лечится у The Graph; если `empty` — смотреть allowlist
   `stablecoinsFor(8453)` против того, что сабграф хранит в `token0/token1`.

## Как проверить

```
docker logs --since 24h unisafe_prod 2>&1 | grep '{"evt":"cache.revalidate.failed"' | grep '"key":"stable-pools,8453"' | head -1
# в записи — tried с outcome/detail по subgraph (TimeoutError / subgraph NNN / bad indexers…), не голое имя
curl -sS https://unisafe.envelop.is/api/pools/8453 | jq -c '{source, tried}'
# tried по-прежнему ["subgraph"] или ["subgraph","explore","topV4"] — массив имён
npm run check:pools -- --base=https://unisafe.envelop.is   # зелёный, форма ответа не изменилась
```

## Сделано (2026-09-21)

`src/lib/data/discover.ts`: тип `DiscoveryProbeOutcome {source, outcome: ok|empty|error, ms, detail?}`;
`discoverPools` ведёт `probes` через один хелпер `probe()` на всех трёх ветках (исключение
записывается и пробрасывается дальше — поведение фолбэка не изменилось). `DiscoveryResult.tried`
остался массивом имён (`probes.map(p => p.source)`), новое поле `probes` — рядом. `detail`: имя
`DOMException`/ошибки, когда оно не `Error`, иначе сообщение до 120 символов (`bad indexers: {…`).
`route.ts`: `cache.revalidate.failed … tried` пишет исходы целиком; в ответ `/api/pools` и в подушку
`probes` не уходит (`const { probes, ...wire } = r`). Тесты — `discover.test.ts`: таймаут сабграфа →
`{subgraph, error, TimeoutError}`, `explore`/`topV4` → `empty`; длинный `bad indexers` обрезан.

П.5 (решение по данным — таймаут / `bad indexers` / allowlist) — через неделю журнала, отдельно.
