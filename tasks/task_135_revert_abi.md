# task_135 — Общий `REVERT_ABI` и имена ошибок в MCP

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит tx-пути 2026-09 (`docs/audit-2026-09-tx.md`), кластеры **U1** и **M11** (частично).
MCP декодировал revert только по ABI менеджера: `SpotPriceOutOfBounds`, `PositionOffReference`, ошибки
PositionMath и v4 приходили агенту как `errorName: undefined` и «Something went wrong» — ровно там, где
плейбук говорит «never retry». `Error("STF")` превращался в `errorName: "Error"`, пустой revert — в
`errorName: "execution reverted"`, селектор терялся. В UI `preflightError` выбрасывал исходную ошибку
(args, `Error(string)`, `Panic`). `/Unauthorized/` ловил OZ `OwnableUnauthorizedAccount` и советовал
подключить оператора.

## Что сделано

- `src/lib/revertAbi.ts` (без `"use client"`, MCP его инлайнит): `REVERT_ABI` — только ошибки, без
  дублей: Stable ∪ Volatile, оракул, PositionMath ×3 (`TickNotMultipleOfSpacing`, `InvalidTickRange`,
  `TickOutOfRange`), v4 `PriceLimitAlreadyExceeded` и `CurrencyNotSettled`. `decodeRevertData(data)` →
  `{errorName (кроме Error/Panic), selector, reason}`.
- `usePreflight`: декодирует через `decodeRevertData`, возвращает `new Error(…, {cause: e})`, называет
  `Error(string)` и `Panic`.
- MCP `decodeRevert` (экспортирован): `simulateContract` по-прежнему с ABI менеджера, а `revert.raw`
  декодируется заново по `REVERT_ABI`. `SimulateError` и `handle()` отдают `selector` и `revertReason`
  (`reason` в конверте уже занят кодом `simulation_reverted`).
- `FRIENDLY`: `PriceLimitAlreadyExceeded` в строке `SwapSlippage`; своя строка для `InvalidTickRange|
  TickOutOfRange`; `OwnableUnauthorizedAccount` — «только владелец контракта»; общий матчер сужен до
  `\bUnauthorized\b`. Комментарий про MCP без номеров строк, со списком намеренно не переведённых ошибок.
- `references/errors.md`: новые поля конверта, таблица оракульных проверок (`SpotPriceOutOfBounds`,
  `PositionOffReference`, `OperatorOpsPerTx`), тиковые и v4-ошибки, убран несуществующий `Unauthorized`.
  Скил 4.3.2 (+ запись `public/skills/envelop-mcp-lp-4.3.2.zip.sha256`: опубликованная версия неизменна,
  task_128).
- Тесты реальной формы: `encodeErrorResult` → `ContractFunctionRevertedError` с ABI, по которому идёт
  декодирование → `friendlyError`. Обратный тест: каждая ошибка `REVERT_ABI` либо переведена, либо в
  явном списке IGNORED. MCP: `decodeRevert` по `VolatileLPManagerAbi` даёт `SpotPriceOutOfBounds`,
  `execute` бросает `SimulateError` с именем и селектором и не шлёт транзакцию.

## Что НЕ сделано и почему

- Кодогенерация `abi/errors.ts` из `sync-abi` и перевод `FRIENDLY` на `Record<name,…>` — отклонено
  аудитом (§5): тесты выше ловят то же расхождение.
- Версия `@envelop/mcp-lp` не поднята и пакет не опубликован — это релизный шаг. До релиза сервер
  продолжает отдавать старый конверт; `errors.md` это оговаривает.
- `OwedExceedsDesired` оставлен в `FRIENDLY` (task_043), с комментарием.
- Ни одна транзакция, calldata или `computeIntentId` не меняются — только декодирование.
