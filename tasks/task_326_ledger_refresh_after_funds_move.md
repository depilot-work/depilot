# task_326 — «Result» и «vs holding» не должны принимать свежий депозит за прибыль

Находка: `qa-workspace/quality/findings/2026-12-28-result-counts-a-fresh-deposit-as-profit.md` (S3).
Порядок: после `task_325` (общие файлы `managerResult.ts` и страница менеджера).

## Симптом

Владелец вносит 1000 USDC и возвращается на страницу менеджера: баланс новый, депозиты в ledger старые, «Total» и «vs holding»
показывают около +$1000. После вывода — ложный убыток. Открытая страница сама не исправляется.

## Доказательство (код `origin/master` `8bdd1fa`; вживую не воспроизводилось, нужна транзакция)

* `src/hooks/useRefreshManager.ts:8,27` — сбрасывает `readContract`/`readContracts`/`balance`, но не `managerLedger`.
* `src/hooks/useManagerLedger.ts:12` — `staleTime: 60_000`, без `refetchInterval`; `src/app/(app)/providers.tsx:17` —
  `refetchOnWindowFocus: false`.
* `src/app/api/managers/[chainId]/[manager]/ledger/route.ts:44` — `max-age=30, stale-while-revalidate=120`.
* `insight/ledger/service.ts:32` — сканер у головы сети ходит раз в 60 с; `:13,83` — отставание до 5 минут остаётся `complete`.
* `src/lib/data/ledgerApi.ts:58-120` — `parseLedger` отбрасывает `cursor` из ответа insight.
* `useRefreshManager` зовут `deposit/page.tsx`, `useAllocateFlow.ts`, `VolatileAllocate.tsx`. Проверить, зовёт ли его вывод средств.

## Корень

Сравниваются два источника разной свежести. `task_297` обновила после транзакции балансы, ledger остался старым, и страница не знает,
что он старше балансов.

## Что делать

1. `ManagerLedger` получает `cursor: bigint` из ответа (нет поля — `undefined`, поведение прежнее).
2. `useRefreshManager` принимает блок подтверждённой транзакции (`receipt.blockNumber`), сбрасывает и `["managerLedger", …]` этого
   менеджера и запоминает блок в кэше react-query на время вкладки.
3. Пока `cursor` меньше этого блока: `managerResult` получает `loading: true`, «vs holding» в шапке скрыт, `useManagerLedger` опрашивает
   раз в 15 с. Догнал — опрос прекращается. Постоянного опроса не вводить: `providers.tsx` отключил его намеренно.
4. Такие запросы не должны попадать в HTTP-кэш браузера: `fetch(…, { cache: "no-store" })`, пока ждём курсор.
5. Вывод средств (в том числе «Withdraw idle») тоже должен звать `useRefreshManager`.

Чужая транзакция (депозит с другого устройства, перевод от третьего лица) остаётся неучтённой до следующего чтения. Это не цель задачи.

## Как проверить

* Юниты: сброс `managerLedger` после `useRefreshManager`; ledger с `cursor` ниже блока транзакции → `loading`, выше → `ready`; ответ без
  `cursor` работает как раньше.
* `npm run lint && npm run typecheck && npm run coverage` зелёные.
* После выката — на ближайшем живом депозите владельца плитка «Result» не прыгает на его сумму.
