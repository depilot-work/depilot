# task_146 — уборка в планировщиках

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластеры **M4** (haircut withdraw с плоскими +15 bps «под пул 0,3%»,
`otherToStable` — копия `estimateSwapOut`), **U8** (move срезает освобождённое на 50 bps — цифру
проскальзывания цены, а withdraw для того же устаревшего чтения держит 150 bps дрейфа состава),
**M8** (мёртвый код планировщиков) и **M9** (`tickFromSqrtPriceX96` на float ошибается на тик ровно на
границах тиков).

## Что сделано

* **M4.** `withdrawHaircutBps(slip, feePips)` = slip + `ceil(fee/100)` своего пула; `planWithdrawPositions`
  и `valueInRequested` берут haircut по ключу каждой позиции, превью пыли на странице withdraw — по
  самому широкому из источников. Старые 15 bps остались **полом** (`HAIRCUT_FEE_FLOOR_BPS`), см. ниже.
  `haircutOther` при ≥100% отдаёт 0, а не отрицательное. `otherToStable` теперь
  `estimateSwapOut(sqrtP, !sIs0, x, 0)` (фолбэк 1:1 без цены сохранён).
* **Dynamic fee.** `DYNAMIC_FEE_FLAG` и `poolFeeBps` переехали в `planner/constants.ts` (spotGuard берёт
  флаг оттуда). `planIdleSwap` на dynamic-fee пуле раньше читал флаг как 83 886 bps и отвечал «слишком
  мало для свопа» — теперь говорит, что комиссия динамическая.
* **U8.** `COMPOSITION_DRIFT_BPS = 150` с обоснованием в `constants.ts`; `WITHDRAW_DRIFT_BPS` — это он же,
  `planMove` шейдит заявленные суммы на него вместо 50 bps.
* **M8.** Удалены `planWithdrawSimple`, `sumSide`, `rangeMatchesPosition` с тестами; аргумент `dec` убран
  из `planWithdrawPositions` и двух вызовов в `withdraw/page.tsx`.
* **M9.** `getTickAtSqrtRatio` в `planner/allocate.ts`: float даёт затравку, точный bigint
  `getSqrtRatioAtTick` доводит до `slot0.tick`. `tickFromSqrtPriceX96` (и `inRange`) идут через него;
  страница allocate по-прежнему предпочитает `slot0.tick` из StateView.
* Тесты: haircut по комиссии/пол/dynamic/≥100%, MAX на пуле 1% ровно планируется, эквивалентность
  `otherToStable` и `estimateSwapOut`, точный тик на границах и `inRange` на нижней границе, отказ
  idle-свопа на dynamic fee, точный шейд move.

## Что НЕ сделано и почему

* **Haircut на дешёвых пулах не уменьшен.** Предложение аудита (slip + ceil(fee)) на пулах 0,01%/0,05%
  сузило бы запас с 15 до 1–5 bps. Это запас против `AmountNotDelivered`, а не защита денег, но правило
  «не слабее, чем было» — пол 15 bps оставлен. На 0,3% и 1% запас вырос на 15 и 85 bps (MAX/Available там
  меньше — ожидаемо, см. риск в M4).
* **Move стал оставлять больше в idle** (1,5% вместо 0,5% при переносе). Цена — пыль, которую подберёт
  следующий allocate; взамен меньше тихих доплат из idle (H-6) и откатов settle.
* Точный вариант U8 — минимум `getAmountsForLiquidity` по полосе с тиками источника в `MoveSource` (M) —
  не делался. In-tick quote для withdraw (M4) — отдельная фича.
* Денежные гарды (price limit, `minAmountOut`, `minLiquidity`) не тронуты. MCP не затронут (эти
  планировщики он не использует, кроме `planMove` — там только шейд), версия скила не менялась.
