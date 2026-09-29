# task_137 — Наблюдатель receipt: revert действительно виден

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит tx-пути 2026-09 (`docs/audit-2026-09-tx.md`): **R1**, **M1** (частично), **U5**.

- `useTxStatus` читал receipt через wagmi `useWaitForTransactionReceipt`. Action wagmi на
  `status: "reverted"` **бросает** (реплей `call` на latest-блоке → `new Error(hexToString(...))`),
  поэтому `reverted` никогда не становился `true`: откат проходил молча, `RevertNotice` не
  рендерился нигде, а в `useWithdrawFlow` эффект прерывания не срабатывал и форма висела «busy» до
  перезагрузки (это и был симптом task_050, механизм там описан неверно). Тест мокал форму ответа,
  которую настоящий action выдать не может.
- `useDeposit`, `useCreateManagerBase`, `useOperators` держали собственные копии той же обвязки.
- `createdAddress` в create брался из предсказанного адреса, а не из receipt.

## Что сделано

- `useReceipt(hash, chainId)` в `src/hooks/useTxStatus.ts`: `useQuery` поверх
  `usePublicClient({chainId}).waitForTransactionReceipt` (viem резолвит revert), `staleTime: Infinity`,
  таймаут 10 мин, свой `retry` (2 раза, таймаут не повторяется). Новое поле `receiptError` — receipt
  не удалось прочитать; это **не** revert. `useTxStatus` строится на нём, форма `status` та же
  плюс `receiptError`.
- `useCreateManagerBase` и `useOperators` переведены на `useTxStatus`; `useDeposit` — на `useReceipt`
  поверх своих двух write-хуков, каждый депозит сбрасывает «чужой» хук (устаревший hash/ошибка ERC-20
  больше не перекрывает нативный депозит).
- `createdAddress` = `proxy` из `EnvelopV2Deployment`, эмитнутого именно фабрикой
  (`createdManagerFromLogs` в `lib/data/managers.ts`); предсказанный адрес — только превью. Если
  событие не найдено, модалка говорит об этом и не даёт задеплоить второй раз.
- `useAllocateFlow` отдаёт весь `status` (в т.ч. `reverted`, `receiptError`); `usePublicClient({chainId})`
  в обоих сборщиках результатов (allocate, withdraw).
- `useWithdrawFlow` прерывает последовательность и на `receiptError`, отдаёт `receiptError` и
  `unconfirmedHash`; страница withdraw показывает `ReceiptUnknownNotice`. Deposit, operators и
  create тоже показывают его и ссылку на транзакцию в `RevertNotice`.
- Текст `RevertNotice`: «повторить один раз; если снова revert — откройте транзакцию».
- Тесты: `useTxStatus.test` гоняет настоящий viem action через `custom()`-транспорт (success,
  revert, сбой RPC → `receiptError`, политика retry) и фиксирует, что action wagmi бросает на
  revert; revert/`receiptError`-кейсы `useWithdrawFlow`; `createdManagerFromLogs`; взаимный `reset`
  в `useDeposit`.
- Поправка дописана в `tasks/task_050_withdraw_revert.md`.

## Что НЕ сделано и почему

- Отрисовка `reverted`/`receiptError` в остальных потоках (Stable/Volatile allocate, recenter, move,
  claim/reinvest, oracle, descriptor, transfer/burn) и общий `<TxFeedback>` — task_138.
  `useAllocateFlow` уже отдаёт `reverted`, но страница allocate его пока не рисует.
- `useDeposit` не переведён на `sendTransaction`-обёртку внутри `useTxStatus`: нативный депозит — не
  `writeContract`, а обобщение обёртки стёрло бы типизацию аргументов у денежных вызовов.
  Общий у них только наблюдатель receipt (`useReceipt`).
- Сборщики результатов по-прежнему делают `getTransactionReceipt` сами, а не берут `logs` из
  `useTxStatus`: ради этого пришлось бы протащить receipt через `useAllocate`/`useWithdraw`; выигрыш —
  один RPC-вызов, отложено.
- После таймаута receipt хук больше не ждёт: экран честно говорит «не подтверждено, проверьте
  эксплорер», повторной проверки по кнопке нет.
