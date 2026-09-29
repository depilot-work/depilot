# task_144 — гигиена MCP execute

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластеры **U2** (коды отказов и «залипший» intent), **U11** (один
TTL в блоках на все сети), **M6** (учёт spend в recenter/move), **M7** (тройная симуляция и оценка
газа в execute) и хвост **M10** (тест с падающей повторной симуляцией, `owner` в обвязке).

Главный симптом: если `writeContract` падал на собственной оценке газа (состояние сдвинулось после
повторной симуляции), intent оставался помеченным broadcast без hash. Следующий execute отвечал
`intent_already_broadcast` («проверь транзакцию») про транзакцию, которой не было. Сам revert приходил
как `internal_error` с сырым дампом viem.

## Что сделано

* **`intent_not_found`** в `server.ts` вместо `new Error(…)` → документированный код, а не `internal_error`.
* **Send-time revert.** `sentNothing(err, account)`: локальный аккаунт и `EstimateGasExecutionError`
  в дереве ошибки. Это доказывает, что до `sendRawTransaction` не дошло. Тогда intent удаляется,
  revert декодируется как в U1 и уходит `SimulateError` с `code: "send_reverted"`. Все прочие ошибки
  сохраняют маркер broadcast, как раньше.
* **M7:** `simulate(…, { estimate: false })` в execute; последняя проверка — оценка газа внутри
  `writeContract`.
* **Предупреждение** `warnings` в ответе propose, если симуляция прошла, а оценка газа — нет.
* **U11:** блок `createdBlock` читается до симуляции. Необязательный `chains.<id>.intentTtlBlocks`
  перекрывает глобальный. `get_status` показывает TTL по каждой сети.
* **M6:** recenter считает principal без `swapAmountIn`. Move считает освобождённые суммы источника
  (`amount × liquidity / position.liquidity`), а не add назначения плюс своп. Полный move и recenter
  одной позиции весят одинаково.
* Тесты: send-revert через настоящий viem `custom()` transport и `privateKeyToAccount`. Там же
  проверено, что ошибка после оценки (на `eth_sendRawTransaction`) сохраняет маркер. Ещё тесты:
  падающая повторная симуляция (ничего не отправлено, не помечено и не списано), отсутствие второй
  оценки газа, `sentNothing`, порядок «блок → симуляция», `warnings`, равенство spend у recenter и
  полного move, частичный move, per-chain TTL в `loadConfig`. В `moveWriter.managerConfig` добавлен `owner`.
* Скил: `errors.md`, `tools.md`, `SKILL.md`, `setup.md`, `README.md`, `CHANGELOG.md` (Unreleased).
  Версия скила **4.3.6**, запись sha256 закоммичена.

## Безопасность

Порядок «recordOp и маркер до отправки» не тронут. Маркер снимается только при доказанном
не-отправлении. Предложение аудита принимать и одиночный `ContractFunctionRevertedError` **не
принято**: viem строит его из любой internal RPC error, в том числе из ответа на уже принятую
транзакцию. Лимит операций при send_reverted остаётся списанным: это консервативно.
Spend для move теперь считается по освобождённому principal. Это ≥ суммы в add; своп продаёт часть
той же суммы.

## Что НЕ сделано и почему

* Нет серверного теста на `handle()`/`execTool`: `server.ts` поднимает stdio-сервер при импорте, и
  обвязки для него нет. Код `intent_not_found` покрыт на уровне `Writer.execute`.
* Встроенных TTL по chainId нет: глобальное значение 200 осталось по умолчанию, чтобы не менять
  поведение существующих установок. Перекрытие — только явное в конфиге.
* TTL по времени не делал (по аудиту — по желанию).
* Версия пакета `@envelop/mcp-lp` не поднята и не опубликована: это шаг релиза.
