# task_156 — APR пула считается по строкам `poolDayData`, а не по календарю: «14d avg 5.61 %» у пула без сделок с августа 2025

**Статус:** open · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-01 (`/code-review high` по
`c2468c9b..68a1c50`) — `qa-workspace/quality/findings/2026-10-01-pool-apr-built-from-fee-days-a-year-old.md`

## Симптом

На стейбл-витрине Unichain (`/api/pools/130`, мастер создания менеджера) пул USDC/USD₮0 fee 50 (`0x1b22d0eb…`,
TVL $1 042) показывает «24h» **0.05 %** и «14d avg» **5.61 %** — лучший средний APR на витрине (у $606k-пула той же
пары — 0.25 %). Последняя сделка в пуле была **2025-08-12**: сабграф не пишет строк за дни без активности, и окно
«последние 14 строк» — это июль–август 2025-го. Настоящие значения — 0 и 0. То же поле читают страница пула,
заголовок менеджера (`src/app/manager/[chainId]/[address]/page.tsx:205`, «14d avg») и подсказка `PositionCard.tsx:224`.

## Доказательство

```bash
$ curl -sS https://unisafe.envelop.is/api/pools/130 | jq -c '.pools[]|[.fee,.poolId[0:10],(.tvlUsd|floor),.aprPct,.aprAvgPct,.aprAvgWindowDays]'
[100,"0x77ea9d2b",605984,0.4788,0.2545,14]
…
[50,"0x1b22d0eb",1042,0.0505,5.6082,14]
$ curl -sS https://unisafe.envelop.is/api/pool/130/0x1b22d0eb… | jq '.pool.indexedAt, [.pool.days[0:4][].date|todate[0:10]]'
2026-10-01T02:38:03Z
["2025-08-12","2025-08-11","2025-08-10","2025-08-09"]
```

## Корень

* `src/lib/valuation.ts:146-165` — `feeAprLast24h` берёт первую строку, чей день закончился к `indexedAt`, без
  ограничения возраста (`task_121` защитил от **замёрзшего индекса**, а здесь индекс свежий — затих **пул**).
* `src/lib/data/pools.ts:392-393` — `aprAvgPct = feeAprOverDays(d, …)`, `aprAvgWindowDays = d.length`: окно — число
  строк, а не календарные дни.
* `indexAgeNotice` смотрит на возраст индекса и молчит.

## Что сделать

1. `feeAprLast24h`: если найденный полный день старше `indexedAt − 2·86400` — вернуть `0` (пул существует и не
   платит), а не APR старого дня.
2. Среднее: окно — 14 **календарных** дней до `indexedAt`; строки старше отбросить, дни без строк считать нулём;
   `aprAvgWindowDays` — число календарных дней в окне, которые пул существовал (если создан позже — меньше 14).
   Сделать это в одном помощнике в `valuation.ts` и звать его из витрины (`pools.ts`), `fetchPool` и `poolApr.ts`.
3. Тест на фикстуре: последняя строка год назад, `indexedAt` сегодня → оба APR = 0; пул с дырой в 3 дня в окне —
   среднее делится на 14, а не на 11.

## Как проверить

1. `curl …/api/pools/130 | jq '.pools[]|select(.poolId|startswith("0x1b22d0eb"))|{aprPct,aprAvgPct}'` → `0` / `0`.
2. Регресс: `0x77ea9d2b…` (USDC/USD₮0 100) — `aprAvgPct` в ±10 % от 0.25 % (замер 10-01).
3. `npm run lint && npm run typecheck && npm run coverage`.
