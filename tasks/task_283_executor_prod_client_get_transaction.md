# task_283 — Исполнитель: дать прод-клиенту `getTransaction`, иначе резерв отвергнутой транзакции не возвращается

Находка: `qa-workspace/quality/findings/2026-12-07-executor-dropped-reserve-check-absent-in-prod-clients.md` (S3).
Продолжение `task_276` (пункт 2 там реализован, но в проде недостижим).

## Симптом

Облачный Исполнитель подписал операцию и записал в резерв её хэш (`guard.ts:133-136`), а узел отправку отверг
(`nonce too low`, `replacement underpriced`, нет ETH на ключе релейера). Квитанции не будет никогда. Резерв должен
вернуться как `dropped` через `releaseAfterSec` (900 с), но в проде не возвращается никогда: кредит владельца заморожен,
операция навсегда числится в `spentToday`, и при `maxOpsPerDay = N` после N таких отказов менеджер больше не
обслуживается.

## Доказательство (код `origin/master` `8b22d9b`)

* `insight/executor/service.ts:459-466`:
  ```ts
  private async isDropped(c: ExecClient, hash: Hex): Promise<boolean> {
    if (!c.getTransaction) return false;
    ...
  ```
* `insight/executor/service.ts:43` — `getTransaction?(args: { hash: Hex }): Promise<unknown>;` (опционально).
* `insight/relayer/client.ts:26-48` — `makeRelayerClient` возвращает объект **без** `getTransaction` (есть только `raw`).
* `insight/relayer.ts:51-64` и `:191-193` — Исполнитель получает именно эти клиенты (`new Executor({ clients, … })`).
* Тест `insight/executor/executor.test.ts:335` («gives back a reserve whose transaction the node does not know …»)
  зелёный только потому, что `fakeClient` (`:150`) реализует `getTransaction` сам.

## Что сделать

1. В `insight/relayer/client.ts`, в объект, который возвращает `makeRelayerClient`, добавить:
   ```ts
   getTransaction: (a) => c.getTransaction(a),
   ```
   Ошибки **не** перехватывать: `isDropped` сам отличает `TransactionNotFoundError` (транзакции нет → `dropped`) от
   прочих ошибок RPC (резерв остаётся). Тип `FullRelayerClient` / `RelayerClient` дополнить при необходимости.
2. В `insight/executor/service.ts:43` сделать `getTransaction` обязательным (убрать `?`) и убрать строку
   `if (!c.getTransaction) return false;` — тогда typecheck поймает любую фабрику клиента без метода.
3. Дописать тест (существующие не менять): Исполнитель на клиенте, который строит настоящий `makeRelayerClient` поверх
   транспорта-заглушки viem (`custom({ request })`), где `eth_getTransactionReceipt` → `null`,
   `eth_getTransactionByHash` → `null`. Резерв с хэшем, `t` старше `releaseAfterSec + 1` → после `settle()` снят с
   note `dropped`, кредит вернулся, `spentToday(...).ops` уменьшился. Второй кейс: `eth_getTransactionByHash` отвечает
   ошибкой RPC (не not-found) → резерв на месте.

## Как проверить

* `grep -n "getTransaction" insight/relayer/client.ts` — метод в возвращаемом объекте.
* `grep -n "getTransaction?" insight/executor/service.ts` — пусто.
* `npm --prefix insight run typecheck` и `npm run coverage` зелёные, новый тест проходит.
* После выката: в `executor-state.json` релейера нет `pending` с хэшем старше часа без квитанции (проверка — через
  `envelop-devops`, только чтение).
