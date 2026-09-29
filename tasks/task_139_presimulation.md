# task_139 — Предсимуляция для recenter, Stable allocate/reinvest и withdraw

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит tx-пути 2026-09 (`docs/audit-2026-09-tx.md`): **R7**.

- Предсимуляцию (`usePreflight`) делали только `useVolatileAllocate` и `useMove`. Recenter, Stable
  `allocate`/`allocateFrom`/`reinvest`, `withdrawTo` и вывод idle уходили в кошелёк без `eth_call`.
- Кошелёк показывает откат как «likely to fail» без имени, а после отказа приложение видит только
  «User rejected». Имя (`MinLiquidityNotMet`, `SwapSlippage`, `SpotPriceOutOfBounds`,
  `AmountNotDelivered`) терялось как раз тогда, когда оно нужно.
- Слияние статусов (`isPending || simulating`, `pre.error ?? error`, общий `reset`) было дословно
  скопировано в оба хука.

## Что сделано

- `useTxStatus` сам держит `usePreflight` и отдаёт `guard(to, data)`. В `status` добавлены
  `isSimulating`, `error` = ошибка симуляции ?? ошибка записи, и общий `reset`. `isPending` включает
  симуляцию: все кнопки уже блокируются по нему, и второй клик во время симуляции не должен
  запустить ещё одну.
- Форма «encode → guard → writeContract»: calldata собирается `encodeFunctionData` с тем же ABI,
  так что аргументы проверяются типами и в симуляции, и в записи. `simulateContract` не используется
  (tsc OOM на полном ABI менеджера).
- Раскатка: `useRecenter`, `useAllocate` (оба метода), `useFeeActions.reinvest`, `useWithdraw`
  (withdraw и конвертация idle в `SwapIdleCard`), `useWithdrawIdle`. Функции стали `async`.
  `useWithdrawFlow.fireStep` их ждёт; упавшая симуляция попадает в `error` хука, и существующий
  эффект прерывает последовательность так же, как отказ подписи.
- `useVolatileAllocate` и `useMove` перешли на общий `guard` и потеряли своё слияние.
- Кнопки Recenter, Move, Volatile/Stable allocate, Convert и Claim/Reinvest показывают «Checking…»
  во время симуляции вместо «Confirm in wallet…».
- Тесты: `src/hooks/writeGuards.test.tsx` прогоняет настоящий путь `useTxStatus → usePreflight` для
  восьми записей: симулируется тот же calldata от аккаунта и к менеджеру; упавшая симуляция не
  вызывает `writeContract`; без аккаунта запись идёт без симуляции (fail-open); ошибка именуется,
  `reset` её снимает, `isPending`/`isSimulating` держатся во время вызова. `useFeeActions.test`
  получил полную ногу (пустой объект не кодируется), мок `wagmi` в `useTxStatus.test` — `useAccount`.

## Что НЕ сделано и почему

- Claim, `setOperator`, create, deposit, oracle/descriptor, transfer/burn не симулируются: по R7 это
  «позже или никогда». Claim переносит только комиссии позиции в idle, гардов у него нет.
- Fail-open без client или account оставлен намеренно: симулировать не от кого (операторская
  проверка откатилась бы для нулевого адреса), а кошелёк всё равно попросит подключиться.
- Сама предсимуляция не делает запись безопаснее: цена может сдвинуться между `eth_call` и
  майнингом. Все гарды (`minLiquidity`, лимиты свопа, `minAmountOut`, оракул) остались как были.
- Цена: +1 `eth_call` на запись (~100–300 мс).
