# task_125 — Страница пула печатает отрицательный TVL сабграфа как есть: «TVL $-51535231691181.54»

**Статус:** in review (2026-09-28, MR в master) · **Приоритет:** S3 (контур качества, `quality/findings/2026-09-22-pool-page-prints-a-negative-trillion-tvl.md`) · **Ветка:** `task/125-pool-page-negative-tvl-guard`
**Связано:** task_126 (та же цифра прячет пулы с витрины — фикс там на стороне discovery), task_066/116 (фолбэк страницы на карточку шлюза и память отказа), task_122 (страница уже умеет не печатать поле, которому не верит — комиссию), task_121 (`indexedAt`).

## Симптом

`https://unisafe.envelop.is/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9` (USDT/USDS 0.0005 %, $50.2M по explore-шлюзу) с 2026-09-21 20:44Z (сабграф Ethereum впервые ответил) печатает:

```
Pool USDT / USDS 0.0005 % · TVL $-51535231691181.54 · Fee APR — · Volume (all) $9280.24M · Fees (all) $46.40k
TVL USDT -51,535,292,681,436.4 · TVL USDS 61,041,151.33 · Price 1.000173 USDS/USDT · Fee APR · 14d avg —
Date        Volume     Fees     TVL
2026-09-22  $32.33M    $161.65  $-51535231691042.83
2026-09-21  $153.37M   $766.84  $-51535231657796.19
… (14 строк, все −$51.5T)
```

Число без формата (`fmtUsd` не знает ни триллионов, ни минуса), Fee APR «—» — хотя в ответе API есть `apr: {pct: 0.71, source: "gateway"}`. Вторая форма: ETH/USDC 0.05 % (`0x21c67e77…`) — `tvlUsd $13.9M` правдоподобен, но «TVL ETH -5,630.38».

## Доказательство (2026-09-22 07:45Z, `6f733e70`)

```
$ curl -sS https://unisafe.envelop.is/api/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9 | jq -c '.pool | {tvlUsd,tvlToken0,tvlToken1,liquidity,tick,txCount}, .apr'
{"tvlUsd":-51535231691181.54,"tvlToken0":-51535292681436.4,"tvlToken1":61041151.33,"liquidity":"50013702800125009284209","tick":276322,"txCount":226370}
{"pct":0.7086364554286094,"windowDays":1,"source":"gateway"}
$ curl -sS https://unisafe.envelop.is/api/pool/1/0x21c67e77068de97969ba93d4aab21826d33ca12bb9f565d8496e8fda8a82ca27 | jq -c '.pool|{symbol0,symbol1,tvlUsd,tvlToken0,tvlToken1}'
{"symbol0":"ETH","symbol1":"USDC","tvlUsd":13866795.77,"tvlToken0":-5630.377995902744,"tvlToken1":29209943.22}
$ curl -sS -o page.html -w "%{http_code} %{time_total}s\n" https://unisafe.envelop.is/pool/1/0x3b1b…d5b9   → 200 1.37s
# видимый текст page.html — как в «Симптоме»
```

Тот же класс у USDC/USDT 10 (`0x8aa4e11c…`, tvlUsd −$24.9M), USDC/USDT 8 (`0x395f91b3…`, −$14.8B), DAI/USDT 68 (`0xf6e80885…`, −$2.9B): все стейбл-пары `tickSpacing 1`, у всех отрицательный `totalValueLockedToken0` — ошибка учёта в официальном mainnet-сабграфе V4 (`DiYPVdyg…`), не наша, но печатаем её мы.

## Корень

`src/lib/data/pools.ts:355–423` (`fetchPool`): `tvlUsd: Number(p.totalValueLockedUSD)`, `tvlToken0/1: Number(…)`, `days[].tvlUsd: Number(d.tvlUSD)` — без проверки знака и правдоподобия. `src/app/pool/[chainId]/[poolId]/page.tsx:216, 224–225, 257`: `fmtUsd(pool.tvlUsd)` и `toLocaleString` печатают как есть. Фолбэк на карточку шлюза (task_066/116, `poolError` → `PartialPoolCard`) срабатывает только когда сабграф **не ответил**, а не когда ответил невозможное. `fmtUsd` (`src/lib/format*`) не имеет ветки для ≥ 1e12 и для отрицательных.

## Что сделать

1. В `fetchPool` — правило правдоподобия, симметричное task_126: `totalValueLockedUSD < 0` **или** `totalValueLockedToken0 < 0` **или** `totalValueLockedToken1 < 0` → статистика **непригодна**. Вести её той же дорогой, что `poolError`/`reason` из task_116 (одна память отказа на роут и страницу), с собственным словом причины — `reason: "impossible-balance"` — и событием в durable-сток `pool.stats.rejected` (`t, chainId, poolId, reason, version`) по образцу `pool.fetch.failed`. Страница тогда рисует карточку шлюза (`task_066`) с подписью: «The index reports an impossible balance for this pool; figures below are from the explore gateway.» (`feeHistoryUnavailableCopy` уже различает «индекс сконфигурирован / упал» — добавить третью ветку). `apr` шлюза (0.71 %) уже приходит — печатать его, а не «—».
2. Дневные точки: `tvlUSD < 0` в `days[]` — печатать «—» в колонке TVL и не считать по ним `feeAprLast24h`/`feeAprPct` (сейчас они возвращают `undefined` из-за отрицательного знаменателя — молча; сделать это явным).
3. `fmtUsd`: ветки для `|v| ≥ 1e12` (`$51.5T`) и для отрицательных (`−$…`) — чтобы формат не разваливался, когда цифра настоящая (объём «$9280.24M» — тоже кандидат на `$9.28B`, тем же коммитом).
4. Тесты: `pools.test.ts` — фикстура с `totalValueLockedToken0: "-51535292681436.4"` → `reason: "impossible-balance"`, `pool: null`-путь, `apr` шлюза сохранён; `page` — snapshot без `$-`; `format` — `fmtUsd(-5.15e13)`, `fmtUsd(5.15e13)`.
5. Не делать: подменять отрицательный TVL пересчётом из `liquidity` — для стейбл-пула с `tickSpacing 1` без диапазонов позиций это не считается; пересчёт по количествам × цена здесь не поможет (количество само отрицательное).

## Как проверить

1. `curl -s https://unisafe.envelop.is/pool/1/0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9 | grep -c '\$-'` → `0`; на странице «TVL $50.2M» из шлюза с подписью про индекс, Fee APR 0.71 %.
2. `curl -s https://unisafe.envelop.is/api/pool/1/0x3b1b…d5b9 | jq '.reason, .apr.source'` → `"impossible-balance"`, `"gateway"`.
3. `/pool/1/0x21c67e77…` (ETH/USDC 0.05 %) — та же дорога (tvlToken0 < 0), несмотря на правдоподобный `tvlUsd`.
4. `docker logs`/`health.ndjson` — `pool.stats.rejected` с `poolId 0x3b1b…` после первого запроса.
5. `/pool/130/0x3258f413…` (ETH/USDC Unichain, здоровый индекс) — без изменений: TVL из сабграфа, история 14 дней.
6. `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные.

## Решение

- `pools.ts`: `impossibleBalance()` — отрицательный `tvlUsd`/`tvlToken0`/`tvlToken1`; `fetchPool` на
  нём бросает `PoolStatsRejected` (`reason: "impossible-balance"`, `detail` — какие поля и чем).
  Бросает, а не `null`: `null` — это «пула нет».
- `poolCache.ts`: отказ правдоподобия — ответ, а не авария индекса. В память отказа сети (task_116)
  не попадает — соседние пулы той же сети идут в сабграф как обычно; кэшируется на `revalidate`
  как обычный ответ (данные, не исключение) и пишет `pool.stats.rejected` {t, chainId, poolId,
  reason, detail, version} в тот же сток, что `pool.fetch.failed`.
- `poolView.ts`: `PoolView.reason` рядом с `poolError`; третья ветка `feeHistoryUnavailableCopy`
  («The index reports an impossible balance for this pool …») и `poolUnavailableCopy`;
  `fmtDayTvl` — «—» для отрицательного дня в таблице. Роут отдаёт `reason`.
- `format.ts`: `fmtUsd` — `−$…` для отрицательных, `$…B` и `$…T` (`$9280.24M` → `$9.28B`).
- APR на странице делит только на TVL, который страница готова печатать: отрицательная запись до
  `PoolCard` не доходит, дневной TVL знаменателем не служит.

Живая проверка (сабграф Ethereum, 2026-09-28, read-only): `0x3b1b…d5b9` → `PoolStatsRejected`
(`tvlUsd -51535231596431.22, tvlToken0 -51535288451763.91`), view: `pool: null`,
`reason: "impossible-balance"`, facts из шлюза `tvlUsd 50211041.6`, `apr.source: "gateway"`;
`0x21c67e77…` → то же по `tvlToken0 -5524.89` при положительном USD; Unichain `0x3258f413…` —
без изменений (TVL $20.07M из сабграфа, 14 дней, `apr.source: "subgraph"`).

Не сделано здесь: snapshot-тест страницы (для серверного компонента нет обвязки — покрыто юнитами
копий и `fmtDayTvl`); витрина/discovery — task_126.
