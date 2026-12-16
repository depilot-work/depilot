# task_295 — Base: блок 0.2 с, а не 2 с, иначе ledger полминуты из каждой отвечает `scanning`

Находка: `qa-workspace/quality/findings/2026-12-16-base-ledger-scanning-half-the-time.md` (S3). Продолжение `task_289`.

## Симптом

На Base `GET /v2/managers/8453/<менеджер>/ledger` раз в минуту на ≈ 30 с отвечает `status: "scanning"`, хотя сканер исправен и
стоит у головы. Страница менеджера при `scanning` не показывает плитку «vs holding»; агент через `get_manager_ledger` видит
«история ещё читается». Задеты все 16 менеджеров Base. Остальные сети в порядке.

## Доказательство (прод `69b0bafe`, 2026-12-16)

25 опросов `https://unisafe.envelop.is/v2/managers/8453/0xde71ea33e20ea7d5bbb77d526715be85c31f440b/ledger` с шагом ≈ 7.5 с;
`behind` = `eth_blockNumber` Base минус `cursor`:

```
07:42:39Z complete behind 141
07:42:47Z scanning behind 179
07:43:09Z scanning behind 294
07:43:17Z complete behind 31
```

Итог: Base `scanning` 12 из 25; сети 1, 130 и 42161 — 0 из 25. Разница времени между блоками Base с шагом 10 000 даёт
0.2 с на блок.

## Корень

* `insight/config.ts`: `BLOCK_SECONDS[8453] = 2`, в десять раз больше факта.
* `insight/ledger/service.ts`: `maxLagBlocks(8453, LAG_SECONDS = 300) + 10` = 160 блоков, то есть ≈ 32 с вместо пяти минут. Там
  же сканер у головы ходит раз в 60 с (≈ 300 блоков Base).
* `insight/ledger/answer.ts`: `head − cursor > maxLagBlocks` → `scanning`.
* `src/app/(app)/manager/[chainId]/[address]/page.tsx`: при `scanning` `hold` не считается. `useManagerLedger` сам не
  перезапрашивает, поэтому плитки нет до обновления страницы.

## Что делать

1. `insight/config.ts`: `8453: 0.2`. Остальные значения верны (1 — 12 с, 130 — 1 с, 42161 — ≈ 0.28 с при 0.25).
2. Комментарий над `BLOCK_SECONDS` говорит, что отклонение от номинала сдвигает порог «на минуты». Дописать, что ledger
   зависит от этой константы: допуск в блоках должен быть больше того, что сеть выпускает за паузу сканера (60 с).
3. `LAG_SECONDS`, паузу сканера, `answer.ts` и страницу не трогать.

Второй потребитель `maxLagBlocks` — допуск индекса (`insight/service/reads.ts`, `insight/server.ts`, 600 с). Для Base он станет
3 000 блоков, то есть действительно десять минут. Индекс в проде есть только у сетей 1 и 130, поведение там не меняется.

## Тесты

Новый, в `insight/config.test.ts`:

* `maxLagBlocks(8453, 300)` равно `1500`;
* `maxLagBlocks(1, 300)` равно `25`, `maxLagBlocks(130, 300)` — `300`, `maxLagBlocks(42161, 300)` — `1200` (не изменились).

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage` зелёные.
2. После выката 25 опросов того же адреса с шагом 7 с: `scanning` 0 раз, `behind` по-прежнему ходит до ≈ 300.
