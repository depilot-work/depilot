# task_292 — «vs holding»: не считать натив депозитом у менеджеров, где он не входит в holdings

Находка: `qa-workspace/quality/findings/2026-12-14-vs-holding-counts-native-it-does-not-hold.md` (S3).
Соседняя задача — `task_290` (те же файлы). Если обе берутся подряд, делать после неё.

## Симптом

На стейбл-менеджер (USDC/USDT, натив не управляемая валюта) приходит ETH: от любого отправителя или стартовым
финансированием. «vs holding» уменьшается на его стоимость: ETH посчитан как депозит, а в holdings его нет. Посторонний может
сдвинуть чужую цифру переводом.

## Доказательство (код `origin/master` `150d27e`)

* `insight/ledger/scanner.ts:310-314` — каждый `EtherReceived` не от PoolManager → `deposit`, `currency: NATIVE`.
* `insight/ledger/service.ts:79` — `const keep = new Set([...currencies, NATIVE]);`: натив во `flows` всегда, при этом
  `currencies` (стр. 68) — управляемые валюты плюс стейблы сети, то есть множество idle приложения.
* `src/lib/managerView.ts:73-76` — `idleView`: `managedStables + idleExtra`. Натив есть, только если он управляемая
  валюта.
* `src/lib/data/vsHold.ts:31-36` против `50-53` — `hodlUsd` по всем flows, `holdingsUsd` только по `idleTokens` и позициям.

## Что делать

1. `insight/ledger/service.ts`: `keep = new Set(currencies)`. Натив оставлять, только если нулевой адрес есть в
   `cfg.managed` (у Volatile с ETH-пулами он там есть). Сделать отдельной функцией, чтобы протестировать.
2. `src/lib/data/vsHold.ts`: защитный инвариант. Flow по валюте, которой нет ни в `idleTokens`, ни в валютах позиций,
   не участвует в `hodlUsd`. Деньги, которых сторона holdings не видит, не должны попадать и в сторону hold.
3. Описание `get_manager_ledger` (`insight/server.ts:236-249`) не трогать, если формат `flows` не меняется.

## Тесты (дописать)

* `src/lib/data/vsHold.test.ts`: flows `{USDC: 1000e6 deposited, 0x000…0: 1e17 deposited}`, позиций нет, idle USDC 1000e6,
  `idleTokens` без натива → `deltaUsd ≈ 0`.
* Тест на функцию отбора валют из п.1: без натива в `managed` ключа нулевого адреса нет; с нативом — есть.

## Как проверить

Тесты зелёные, `npm run lint && npm run typecheck && npm run coverage` зелёные. После выката у стейбл-менеджера, получавшего
ETH, `curl -s https://unisafe.envelop.is/v2/managers/<chain>/<manager>/ledger | jq '.flows | keys'` не содержит нулевой адрес.
