# task_155 — Страница пула и `/api/pool` верят `totalValueLockedUSD` сабграфа: «TVL $3.19B» на пустом USDC/RYY (Base)

**Статус:** done · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-01 (`/code-review high` по
`c2468c9b..68a1c50`) — `qa-workspace/quality/findings/2026-10-01-pool-page-trusts-subgraph-usd-tvl-the-shelf-now-refuses.md`

## Симптом

`task_126` перевёл витрину на собственную оценку (количества × `/api/prices`, «нет цены — нет числа», потолок
`MAX_PLAUSIBLE_TVL_USD`). `fetchPool` — путь страницы пула, `/api/pool`, `usePool` и `lp-insight` — этого не получил:
`task_125` добавил только отказ на отрицательный баланс. Положительный мусор проходит:

* `/pool/8453/0x0c24e5c06002c591a6af4a898caedd6f2eca2930eae7f1e306ae67641489882d` (USDC/RYY, Base) — **«TVL $3.19B»**
  при 0.000015 USDC;
* `/api/pool/42161/0x7e9e172a93078a38520c9597954ab690284882b4a10adaa8b09c1b37e03b5fa0` (UPD/USDC, Arbitrum) —
  `tvlUsd 101 065 856` при 12 056 USDC, APR `0.0000016 %`.

У RYY и UPD нет цены в `/api/prices/<chain>`; с витрин оба пула уже ушли.

## Доказательство

```bash
$ curl -sS https://unisafe.envelop.is/api/pool/8453/0x0c24e5c0…882d | jq -c '.pool|{symbol0,symbol1,tvlUsd,tvlToken0,tvlToken1}, .reason'
{"symbol0":"USDC","symbol1":"RYY","tvlUsd":3193715395.8147745,"tvlToken0":0.000015,"tvlToken1":3193715395.81458}
null
$ curl -sS https://unisafe.envelop.is/api/pool/42161/0x7e9e172a…5fa0 | jq -c '.pool|{tvlUsd,tvlToken0,tvlToken1}, .apr'
{"tvlUsd":101065856.13049836,"tvlToken0":99974248858.12392,"tvlToken1":12056.658679}
{"pct":0.0000015914750332774614,"windowDays":1,"source":"subgraph","avgPct":0.000004645237366622786,"avgWindowDays":14}
$ curl -sS https://unisafe.envelop.is/pool/8453/0x0c24e5c0…882d | grep -o 'text-fg">\$3.19B'
text-fg">$3.19B
```

## Корень

`src/lib/data/pools.ts:554` — `tvlUsd: Number(p.totalValueLockedUSD)`; `impossibleBalance` (`pools.ts:508`) проверяет
только `< 0`. Читатели: `PoolCard` (`src/app/pool/[chainId]/[poolId]/page.tsx` — TVL и обе APR), `poolApr.ts`,
`usePool` → `PositionCard`/`AvailablePools`, `insight/service/strategy.ts:97,111` (`rankPools`).

## Что сделать

1. В `fetchPool` оценивать TVL так же, как витрина: `pricedTvlUsd(amounts, await tokenPricesUsd(chainId))`
   (`src/lib/server/tokenPrices.ts`, одна запись кэша с витриной). Токен без цены → `tvlUsd` не задан (страница
   печатает «—» с подписью «no price for <symbol>»; APR — из шлюза, если есть, иначе «—»). Оценка >
   `MAX_PLAUSIBLE_TVL_USD` → `pool.stats.rejected` с `reason: "implausible"`, путь как у `impossible-balance`.
2. Дневные `tvlUSD` в таблице страницы — тем же правилом (или «—»).
3. `impossibleBalance`: `!(x >= 0)` вместо `x < 0` — ловить `NaN`, как `pricedTvlUsd`.
4. Проверить, что `lp-insight` (`rankPools`) получает уже оценённый `tvlUsd` либо пропускает пул без TVL.

## Как проверить

1. `/api/pool/8453/0x0c24e5c0…882d` — нет `3193715395`; `tvlUsd` отсутствует или `pool: null` + `reason`.
2. `/api/pool/42161/0x7e9e172a…5fa0` — нет `101065856`.
3. HTML `/pool/8453/0x0c24e5c0…882d` — нет `$3.19B`.
4. Регресс: `/api/pool/1/0x3b1b…d5b9` — по-прежнему `reason: impossible-balance`; `/api/pool/42161/<ETH/USDC 500>` —
   `tvlUsd` в ±20 % от витрины; юнит-тесты `pools.test.ts` на «нет цены» и «> потолка».
5. `npm run lint && npm run typecheck && npm run coverage`.

## Решение (2026-10-01)

* `fetchPool(chainId, poolId, { prices })` оценивает TVL как витрина: `pricedTvlUsd` по количествам и карте цен.
  Карта передаётся параметром — `pools.ts` собирается и в браузер, а кэш цен серверный. Роут `/api/pool` и
  страница пула дают `tokenPricesUsd` (та же запись кэша, что у витрины) через `cachedPoolLoader({ prices })`;
  карта, которую не достать, = `{}` (оценены только стейблы из allowlist, остальное «—»).
* `PoolStats.tvlUsd` теперь необязательный: токен без цены → поля нет, `unpriced` называет токен(ы). Страница
  печатает «—» с подписью «no price for RYY»; заголовочный APR — из шлюза, если он есть, иначе «—»;
  `resolvePoolApr` при неоценённом TVL уходит в шлюз.
* Оценка > `MAX_PLAUSIBLE_TVL_USD` → `PoolStatsRejected("implausible")`: тот же путь, что `impossible-balance`
  (`pool.stats.rejected` в журнале, кэшируется как ответ, свои тексты в `feeHistoryUnavailableCopy` /
  `poolUnavailableCopy`).
* Дневные `tvlUSD`: дневных количеств у сабграфа нет, оценить нашим правилом нечем. Поэтому они остаются
  только если текущий `totalValueLockedUSD` индекса согласен с нашей оценкой в пределах ×2; иначе поле
  дня отсутствует и таблица печатает «—» (`fmtDayTvl(undefined)`).
* `impossibleBalance`: `!(x >= 0)` — NaN тоже отказ. USD индекса по-прежнему проверяется на знак (сломанные
  книги, `task_125`).
* `lp-insight` (`rankPools`): по умолчанию `fetchPool` с одной картой `fetchGatewayTokenPrices` на ранжирование;
  пул без оценённого TVL уходит в `unranked` с причиной «TVL not valued: no USD price for …».
* Тесты: `pools.test.ts` (нет цены → нет `tvlUsd` и дневного TVL; выше потолка → `implausible`; несогласие
  индекса → дневной TVL отброшен; NaN в `impossibleBalance`; отклонённая карта цен не утекает), `poolApr`,
  `poolView`, `strategy`. Визуальный набор не менялся (фикстура страницы пула оценена) — 44/44.
* Не сделано: проверка на проде («Как проверить» п.1–4) — только после деплоя. `PartialPoolCard` по-прежнему
  показывает TVL шлюза/витрины как есть — это отдельный источник, вне этой задачи.
