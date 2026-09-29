# task_140 — нижняя граница ликвидности по полосе цен в recenter и Stable

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластер **R2** (и M2 без числовых изменений). `minLiquidity` в
`planRecenter` и в Stable `planAllocLeg` считался как «L × (1 − slippage)», а L рычажно зависит от цены
(task_133). Итог:

* recenter без свопа откатывался `MinLiquidityNotMet` на 1–2 тиках дрейфа (`[-200,200] → [-400,400]`,
  `[0,2000]@1990 → [1000,3000]` на +1 bps);
* recenter со свопом считал оценку по суммам **до** свопа — у односторонней позиции `min(L0, 0) = 0`,
  то есть нижней границы не было вовсе;
* Stable top-up и reinvest в известный диапазон (±100 тиков) откатывались на сдвиге цены в один тик.

## Что сделано

* **`src/lib/planner/priceBand.ts`** — одно место для трёх прочтений одного числа слиппеджа:
  `shiftSqrtPrice` и `minLiquidityForPriceBand` (перенесены из `volatileAllocate.ts` без изменений),
  `swapPriceLimit` (параметр переименован в `sqrtBps`, из `allocate.ts` реэкспортируется) и
  `marginalPriceMoveBps(s) = 2·s` вместо литерала `2 *` в `recenterPreSwap`. Числа не менялись.
* **`planRecenter`** моделирует контракт (`_handleRecenter`): снять старую позицию по цене момента →
  своп (−`swapAmountIn`, +`minAmountOut`) → добавить в новый диапазон. `RecenterInput` расширен до
  `tickLower/tickUpper/liquidity` (оба вызывающих уже держат `PositionView`). Цена добавления — между
  ценой снятия и прицелом свопа (`sqrtPriceAfterSwap` по `poolLiquidity`, без неё — лимит свопа).
  Полоса ±tolerance обходится по цене снятия. Если полоса задевает край старого диапазона и честный
  пол становится 0, допуск делится пополам, пока пол не станет положительным: нулевой пол — это
  отсутствие ценового гарда на add, хуже прежнего.
* `RecenterModal` и MCP `proposeRecenter` передают `poolLiquidity`.
* **`planAllocLeg`** (а с ним `planReinvestLeg` и MCP Stable allocate) — `minLiquidityForPriceBand`
  по `[spot]`. Неизвестный диапазон по-прежнему даёт 0. Ветка с пре-свопом (пол = 0) не тронута.
* Подписи: «Price tolerance» в Stable `AllocRow` и в reinvest `ClaimFeesModal`, «price tolerance» в
  Advanced у Recenter.
* Тесты: `recenterFloor.test.ts` — модель контракта на геометриях аудита (без свопа, весь допуск),
  край диапазона (пол > 0, старый пол падал на +1 bps), односторонний recenter со свопом
  (`minLiquidity > 0` и он проходит), своп без чтения ликвидности; `marginalPriceMoveBps`;
  в `allocate.test.ts` — property-тест Stable (±10…±500 тиков, цены вне центра, допуск 5–100 bps) и
  вектор «один тик на ±100». Два теста, которые пинили «est × (1 − bps)», переписаны под полосу.

## Что НЕ сделано и почему

* **Безопасность.** Пол теперь защищает ровно заявленный допуск по цене (по умолчанию 50 bps), а не
  случайные ~0,5 bps. Это ослабление в пределах того, что пользователь ввёл, как и в task_133; money-путь
  не меняется — add считается из фактических дельт, своп ограничен limit/minOut. Stable с пре-свопом
  по-прежнему без пола (как было).
* Прицел `planVolatileAllocLeg` на пост-своп цену в move и MCP allocate, `preSwapLimit`/`guardPreSwap`,
  `DEFAULT_SLIPPAGE_BPS` — task_141 (R3, R4, M3).
* Реальный Stable-диапазон в MCP (`stableRange`) и `useStableRanges` в UI — task_143; до него Stable
  allocate без известного диапазона остаётся без пола.
* Описание `MinLiquidityNotMet` в skill-доках MCP не менялось: оно уже говорит о движении цены и не
  требует нового релиза скила.
