# task_290 — Ledger: учитывать выводы через `executeEncodedTxBatch`, иначе «vs holding» показывает ложный убыток

Находка: `qa-workspace/quality/findings/2026-12-14-vs-holding-false-loss-after-withdraw-idle.md` (S2).
Продолжение `task_289`.

## Симптом

Владелец кладёт 1000 USDC и выводит 400 USDC idle кнопкой «Withdraw idle». После этого плитка «vs holding» на странице
менеджера показывает **−$400 (−40 %)**, хотя деньги просто ушли владельцу. То же неверное сравнение получает агент через
`get_manager_ledger`: описание инструмента велит сравнивать holdings с `flows`.

## Доказательство (код `origin/master` `150d27e` = прод `150d27e9`)

* `insight/ledger/scanner.ts:294` читает ERC-20 `Transfer` только **в** менеджер (`topics: [T_TRANSFER, null, batch]`).
* `insight/ledger/scanner.ts:307-317`: вывод — только событие `WithdrawnTo`.
* `WithdrawnTo` эмитит только `withdrawTo` (`uniswap-smart-wallet/src/BaseLPManager.sol:560`).
* Вывод idle в приложении — `executeEncodedTxBatch` (`src/hooks/useWithdrawIdle.ts:30-35`, `src/lib/withdrawIdle.ts:23`).
  Это сырой `call` (`BaseLPManager.sol:634-656`): ERC-20 `transfer(recipient, amount)` на токене или натив через
  `value`, без `WithdrawnTo`. Хук вызывает и мастер вывода (`useWithdrawFlow`, idle-часть плана).
* `src/lib/data/vsHold.ts:31-36`: `hodlUsd = Σ(deposited − withdrawn)`. Невидимый вывод остаётся в `hodlUsd` и исчезает
  из `holdingsUsd`.

## Корень

`task_289` учёл выводы через `withdrawTo` и натив через `EtherReceived`. Путь аварийного выхода владельца, которым пользуется
само приложение, не учтён.

## Что делать

В `LedgerScanner` (шаг 3/4 `scan`) добавить выводы, которые не несут `WithdrawnTo`:

1. **ERC-20.** Читать `Transfer(from = менеджер)`: `topics: [T_TRANSFER, batch]`, только 3 топика, как в шаге 3.
   Выводом считать перевод, если:
   * получатель ≠ PoolManager (это расчёт свопа или ликвидности);
   * в той же транзакции нет `ProtocolFeeTaken` на эту валюту и сумму (это комиссия протокола, её потеря честная и должна
     остаться в «vs holding»);
   * в той же транзакции нет `WithdrawnTo` (иначе вывод посчитается дважды: `withdrawTo` тоже делает `transfer`).

   Если исключения по комиссии ненадёжны, допустимо сузить: выводом считать только транзакции, где `tx.to` — менеджер и
   селектор `executeEncodedTxBatch`. Это `getTransaction` на каждую такую транзакцию, их единицы.
2. **Натив.** `executeEncodedTxBatch` под `fixEtherBalance` эмитит
   `EtherBalanceChanged(balanceBefore, balanceAfter, txValue, txSender)` (`BaseLPManager.sol:463-491`). Уменьшение
   `balanceBefore + txValue − balanceAfter` в транзакции без `Allocated`/`WithdrawnTo`/`Reinvested` записывать как
   `kind: "withdraw"`, `currency: NATIVE`. Если отличить аварийный выход по событиям нельзя, взять селектор транзакции,
   как в п.1.
3. Дедупликация через существующий `addFlow` (tx + kind + currency + amount).
4. Перескан: ledger хранится в `/data/ledger`, курсоры уже прошли блоки с такими выводами. Нужно поднять версию формата
   состояния (или сбросить курсор), чтобы сканер прошёл историю заново, тем же путём, что первый бэкфилл.

Контракт не менять.

## Тесты (дописать, существующие не трогать)

* `insight/ledger/scanner.test.ts`: депозит 1000 USDC, затем `Transfer` 400 USDC от менеджера владельцу без
  `WithdrawnTo` дают `withdrawn = 400e6`. Перевод менеджер → PoolManager выводом не считается. `withdrawTo`
  (`WithdrawnTo` + `Transfer` в одной tx) считается один раз. `ProtocolFeeTaken` + `Transfer` трежери выводом не
  считается.
* `src/lib/data/vsHold.test.ts`: `flows { deposited 1000, withdrawn 400 }`, idle 600 → `deltaUsd ≈ 0`.

## Как проверить

1. Тесты выше зелёные, `npm run lint && npm run typecheck && npm run coverage` зелёные.
2. После выката и перескана у менеджера с выводом idle
   `curl -s https://unisafe.envelop.is/v2/managers/<chain>/<manager>/ledger | jq '.flowList[] | select(.kind=="withdraw")'`
   показывает этот вывод, а «vs holding» на странице не уходит в минус на сумму вывода.
