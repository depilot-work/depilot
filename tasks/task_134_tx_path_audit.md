# task_134 — аудит транзакционного пути (UI + MCP)

**Статус:** done (2026-09-29, merge `171ba3f`) · **Ветка:** `task/134-tx-path-audit` · **Тип:** аудит, код не меняется

## Зачем

Путь транзакций правился точечно много раз (task_105/122/124/130/132/133): хуки записи, планировщики
allocate/recenter/move/withdraw, пре-свопы и оракульные гарды, декодирование ревёртов, MCP
`propose_*`/`execute_*`. Каждая правка закрывала один симптом в одной копии логики. Нужен сквозной
взгляд: где логика продублирована, где UI и MCP разошлись, какие дыры остались.

## Что сделано

Отчёт — [`docs/audit-2026-09-tx.md`](../docs/audit-2026-09-tx.md). Шесть срезов (write-плумбинг UI,
математика планировщиков, путь записи MCP, декодирование revert/ABI, pre-swap и оракульные гарды,
тесты tx-пути), на каждый — аналитик с uniswap-скилами и адверсариальный критик; синтез по кластерам.
Снимок: `task/133-min-liquidity-leverage` (= master + MR !110), `711ae04`.

Итог: 31 кластер — 0 money, 9 revert, 11 ux, 11 maint; план из 15 задач task_135…task_149 (§5).

Выборочно перепроверено вручную перед коммитом:
* **R1** — `@wagmi/core 2.22.1` `actions/waitForTransactionReceipt.js:9-26` бросает на
  `status === 'reverted'`, поэтому `receipt.data.status === "reverted"` в `useTxStatus` не наступает.
* **R2** — `src/lib/planner/recenter.ts:166`: `minLiquidity = est × (1 − slip)` (L-допуск, как до task_133).
* **R6** — `StableLPManager.rangeOf` публичен (`uniswap-smart-wallet/src/StableLPManager.sol:60`, есть в
  `abi/StableLPManager.ts`), а MCP Stable-лег строит диапазон вокруг тика.

## Что дальше

Задачи §5 заводятся по одной после согласования, каждая — своя ветка и MR. Первыми — дешёвые и
разблокирующие: общий `REVERT_ABI` в MCP (135), `RecenterModal` (136), наблюдатель receipt (137).
