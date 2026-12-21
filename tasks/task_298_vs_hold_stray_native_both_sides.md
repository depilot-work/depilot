heal: tests-rewrite

# task_298 — «vs holding»: ETH на стейбл-менеджере даёт ложную прибыль (откат серверной части task_292)

Находка: `qa-workspace/quality/findings/2026-12-21-vs-holding-false-gain-from-stray-eth-on-stable-manager.md` (S3).

## Симптом

Стейбл-менеджер USDC/USDT: владелец положил 1000 USDC, кто-то прислал 0.01 ETH (или это стартовое финансирование). «vs holding»
на странице менеджера и `get_manager_ledger` показывают **прибыль** ≈ стоимости 0.01 ETH: holdings = 1000 + ETH, «держать» = 1000.

## Доказательство (код `origin/master` `b52598c`)

* `insight/ledger/service.ts:76,86-89` — `keep = new Set(ledgerCurrencies(cfg.managed, stablecoinsFor(chainId)))`; для
  менеджера без натива в `managed` поток ETH вырезается из `flowList` и `flows`.
* `src/hooks/useManagerInfo.ts:30-37` — `extraTokens = [NATIVE_ADDRESS, ...stablecoins]`, комментарий прямо говорит, что это
  ради ETH на менеджере без нативного пула.
* `uniswap-smart-wallet/src/UniLens.sol:306-314` — `managerConfig` возвращает в `extra` любого неуправляемого кандидата с
  `balance > 0`, включая `address(0)`.
* `src/lib/managerView.ts:61,73-76` — `idleExtra` попадает в `idleView().tokens`; страница
  (`src/app/(app)/manager/[chainId]/[address]/page.tsx:110-114`) передаёт их в `vsHold` как `idleTokens`.
* `src/lib/data/vsHold.ts:33-36,57-60` — `seen` содержит `0x0` из `idleTokens`, holdings считают ETH; депозита ETH во flows
  нет → `deltaUsd` = +стоимость ETH.
* Fallback без lens (`useManagerInfo.ts:93,115`) добавляет натив в балансы так же.

Комментарий `service.ts:96-101` («on a stable manager … the holdings side never sees it») неверен. Тесты task_292 зелёные на
неверной посылке: `src/lib/data/vsHold.test.ts:55-71` передаёт `idleTokens: [USDC]` без натива (приложение так не делает),
`insight/ledger/service.currencies.test.ts` требует `not.toContain(NATIVE)`.

## Корень

`task_292` исправлял ложный убыток, считая, что holdings никогда не видят ETH стейбл-менеджера. Видят: через
`extraTokens`/`idleExtra`. Серверный фильтр натива сделал депозиты ETH невидимыми, а holdings — нет.

## Что делать

1. `insight/ledger/service.ts` — `ledgerCurrencies` всегда добавляет `NATIVE` (managed ∪ стейблы сети ∪ `NATIVE`, всё в
   lowercase, без дублей, если натив уже в `managed`). Переписать JSDoc (`:96-101`) и комментарий у фильтра (`:83-85`):
   натив оставлен, потому что приложение пробует его как `extraTokens`; адрес-«отравление» по-прежнему отсекается для
   ERC-20 вне набора.
2. `src/lib/data/vsHold.ts` — guard `seen` **оставить** как есть: он пропускает ETH, если holdings его не видят (баланс 0
   после вывода через escape hatch), и тогда депозит и вывод ETH не участвуют вовсе.
3. Тесты:
   * переписать `insight/ledger/service.currencies.test.ts`: «keeps native ETH even when the manager does not manage it»
     (`ledgerCurrencies([USDC, USDT], [USDC])` содержит `NATIVE`, нет дублей при `NATIVE` в `managed`);
   * добавить в `src/lib/data/vsHold.test.ts` случай «стейбл-менеджер с ETH в idle»: flows {USDC 1000e6 dep, ETH 1e16 dep},
     `idleTokens: [USDC, 0x0000…0000]`, `idleBalances: [1000e6, 1e16]`, `positions: []` → `|deltaUsd| < 1e-6`;
   * существующий тест `vsHold.test.ts:55-71` (holdings без натива) оставить — он проверяет guard.
4. Контракты не трогать.

## Как проверить

* `npm run lint && npm run typecheck && npm run coverage` зелёные, новые тесты выше проходят.
* После выката: `curl -s https://unisafe.envelop.is/v2/managers/<chainId>/<стейбл-менеджер>/ledger` — если на менеджер приходил
  ETH, во `flows` есть ключ `0x0000000000000000000000000000000000000000`; «vs holding» такого менеджера не сдвинут на
  стоимость ETH.
