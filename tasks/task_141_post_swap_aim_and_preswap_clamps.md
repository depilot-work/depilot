# task_141 — прицел на цену после свопа и единые clamp'ы pre-swap

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластеры **R3**, **R4** (шаги 2–4) и **M3**.

* **R3:** `planMove` и MCP `buildLeg` строили `minLiquidity` только вокруг спота, а контракт считает L по
  цене **после** собственного pre-swap ноги. В тонком пуле move/allocate откатывались
  `MinLiquidityNotMet` от своего же свопа (воспроизведено: −62…−89 bps при пороге ±50).
* **R4:** гарды pre-swap собирались вручную и везде разные: allocate владельца в UI без clamp
  (−170…−338 bps против лимита ~100 → `SwapSlippage`), MCP recenter/move без спот-допуска оператора,
  MCP allocate без обоих.
* **M3:** `?? 50` в пяти планировщиках, `"50"` в четырёх формах, блок `priceLimit + minAmountOut`
  дословно в двух местах.

## Что сделано

* `planner/constants.ts` — `DEFAULT_SLIPPAGE_BPS`; им заменены литералы в планировщиках и в формах
  Recenter/Move/VolatileAllocate/ClaimFees.
* `spotGuard.preSwapLimit(guard)` — одна функция на оба предела: лимит цены свопа (для всех,
  `marginalPriceMoveBps`, use 0.9) и спот-допуск (только оператор, use 0.5). `recenterPreSwap` на ней.
* `volatileAllocate.guardPreSwap` — общий хвост `swapPriceLimit + minAmountOut`; на нём
  `planVolatileAllocLeg`, `planRecenter`, Stable `buildAllocLeg` и Stable-нога MCP (только лимит — у
  Stable-ноги нет `minAmountOut`). `sqrtPriceAfterPreSwap` — прицел с учётом комиссии.
* `planVolatileAllocLeg` принимает `poolLiquidity` и сам выводит `sqrtPriceAtAdd`. Передают: `planMove`
  (`destination.liquidity`) и MCP `buildLeg` (`price.liquidity`). UI-строка по-прежнему передаёт свой
  `sqrtAdd`.
* `buildVolatileAllocRow` ограничивает своп **всегда** (у владельца — лимитом цены), оператора — ещё и
  спотом. Текст «(capped)» в строке больше не говорит про оракул владельцу.
* `planMove` возвращает `swapClamped`; MoveModal показывает пояснение про урезанный своп.
* MCP: `Reader.oracleReference` отдаёт `maxSpotDeviationBps`/`maxDeviationBps`; `rangeFor` несёт
  `spotToleranceBps` оператора; recenter и move с `autoBalance` его применяют; в summary — `swapClamped`.
  Явный `preSwap` агента (allocate, recenter, move) не режется молча, а отклоняется
  `pre_swap_too_large`, если по однотиковой модели он выходит за лимит цены или спот-допуск на **полной**
  ширине (без запаса) — сообщение называет размер, который выбрал бы планировщик. `errors.md`/`tools.md`
  обновлены, скил 4.3.3 (+ `public/skills/envelop-mcp-lp-4.3.3.zip.sha256`).
* Тесты: `preSwapLimit`, `guardPreSwap`, прицел `planVolatileAllocLeg`, clamp владельца в строке,
  R3 для `planMove` (старый пол выше того, что минтится после свопа; новый — ниже), MCP — clamp у
  владельца и оператора в recenter/move, отказ явного свопа, спот оператора в allocate.

## Безопасность

Пол `minLiquidity` с прицелом может только опуститься — до минимума по полосе вокруг цены, куда ногу
ведёт её же своп (а он ограничен `swapPriceLimit`). Это то ослабление, которое аудит (R3) явно
допускает. Всё остальное ужесточает: своп владельца теперь ограничен, оператор в MCP учитывает спот,
явный слишком большой своп отклоняется до симуляции.

## Что НЕ сделано и почему

* Stable pre-swap в UI (`buildAllocLeg`) не режется: своп там покрывает всю потребность стороны, и
  урезанный своп оставил бы add с недостачей (settle-revert). Нужен своп только дефицита — это общий
  `planBalancingSwap` (M3, «позже и по желанию», L).
* Балансировка сумм по цене после свопа в move (а не по споту) — отдельный шаг (R3, последний пункт).
* Направленный бюджет спота (R9), свежесть фида (U6) — task_145. Центр диапазона оператора в allocate —
  task_142.
* Версия `@envelop/mcp-lp` не поднималась и не публиковалась — это шаг релиза.
