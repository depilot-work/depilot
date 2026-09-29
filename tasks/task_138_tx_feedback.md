# task_138 — Показ ошибок и откатов во всех потоках

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит tx-пути 2026-09 (`docs/audit-2026-09-tx.md`): **U3**, **U4**, **R1** (отрисовка в восьми
потоках), **M1** (fee-хуки).

- После task_137 наблюдатель receipt честно сообщает `reverted` и `receiptError`, но большинство
  экранов рисовали только `error`. Откат в Stable/Volatile allocate, recenter, move, claim/reinvest,
  oracle, descriptor и transfer/burn по-прежнему проходил молча: кнопка возвращалась, и ничего не
  объясняло, почему.
- Claim/Reinvest: единственная строка с ошибкой была на странице под полноэкранной модалкой. Пока
  модалка открыта, ни отказ кошелька, ни revert не видны. Старая ошибка встречала следующее открытие.
- Устаревшие ошибки: `startSequence` в withdraw сбрасывал хук только на `reverted`/`receiptError`,
  поэтому ошибка записи из прошлой попытки переживала повтор. `VolatileAllocate` не вызывал `reset`
  вообще.
- Страница менеджера монтировала `useFeeActions` и `useVolatileFeeActions` рядом и читала один из них.

## Что сделано

- `src/components/ui/TxFeedback.tsx`: `<TxFeedback status what chainId>` показывает одно
  уведомление в порядке `error` → `RevertNotice` → `ReceiptUnknownNotice`, со ссылкой на эксплорер
  сети. `hasTxFeedback` нужен тем, кто оборачивает уведомление в свои отступы.
- `TxFeedback` стоит на 15 местах: deposit, allocate (Stable), `VolatileAllocate`, operators
  (операторы, transfer, burn), `CreateManagerModal` (шаги 2 и 3), `RecenterModal`, `MoveModal`,
  `SwapIdleCard`, `OracleSection`, `DescriptorNotice`, `ClaimFeesModal` и страница менеджера
  (для исхода, который пришёл после закрытия модалки).
- `ClaimFeesModal` получает `tx` (статус записи) и рисует исход внутри себя. Кнопка различает
  «Confirm in wallet…» и «Collecting…/Reinvesting…». При выборе новой позиции страница вызывает
  `fees.reset()`, но не во время записи.
- `useWithdrawFlow.startSequence` сбрасывает оба хука безусловно.
- `VolatileAllocate` сбрасывает запись при правке суммы, диапазона, допуска цены и при Optimize,
  если висит `error` или `reverted`.
- `useVolatileFeeActions` удалён. `useFeeActions(manager, chainId, product)` выбирает ABI по продукту
  (каждый вызов типизирован по своему контракту) и никогда не шлёт `reinvest` в Volatile.
  `pendingFn` сохранён для выбора тоста.
- Тесты: `TxFeedback` (приоритеты, ссылка, пустой статус), `useFeeActions`, `ClaimFeesModal`
  (ошибка и revert внутри, подписи), revert в `RecenterModal`, безусловный сброс в
  `useWithdrawFlow`.

## Что НЕ сделано и почему

- Withdraw оставлен со своим уведомлением об откате: там показываются уже прошедшие шаги
  (`landed`), а общий `RevertNotice` этого не умеет.
- `VolatileAllocate` не сбрасывает запись в `onRowChange`. Состояние строки пересчитывается в
  эффекте при каждом обновлении цен, и сброс там стёр бы ошибку до того, как её прочтут.
  `receiptError` правкой тоже не сбрасывается: транзакция могла пройти, и предупреждение
  «проверьте эксплорер» нужно именно перед повтором.
- Для сброса в `VolatileAllocate` нет компонентного теста: у компонента нет тестовой обвязки, а
  собрать её ради одного обработчика несоразмерно дорого.
- Предсимуляция для recenter, Stable allocate/reinvest и withdraw относится к task_139.
