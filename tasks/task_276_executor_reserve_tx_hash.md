# task_276 — cloud executor: tie each reserve to its transaction at signing, and release a reserve whose transaction is gone

Заведено дежурным: `quality/findings/2026-11-30-executor-reserve-not-tied-to-the-sent-transaction.md` (qa-workspace), S3.
Код целиком в `insight/executor/` (task_273); правка — только там, плюс тесты рядом.

## Симптом

Облачный Исполнитель (task_273) перед каждой операцией резервирует у владельца предоплату (`reserveFor`,
`state.pending[id]`), а после квитанции списывает фактическую стоимость газа (`settle` → `settlePending`). Связь
«резерв ↔ транзакция» держится на `p.hash`, и в ней две дыры:

1. **Резерв без хэша снимается как «never sent», даже если транзакция ушла и смайнилась.** Хэш привязывается только
   после того, как `writeContract` вернулся без исключения. Если узел принял транзакцию, а ответ потерялся (5xx, обрыв
   сокета, таймаут), или процесс перезапустился между отправкой и `save()`, резерв остаётся без хэша, и через 900 с
   `settle` возвращает его на кредит. Операция выполнена, денег не списано. В `spentToday` она не попадает, поэтому
   `maxOpsPerDay` превышается на одну операцию за каждую такую потерю.
2. **Резерв с хэшем, у которого никогда не будет квитанции, висит вечно.** Транзакция выпала из мемпула или её nonce
   заняла другая. Релейер берёт nonce как `pending` у узла (`nextNonce: … => pending`), так что выпавший nonce
   переиспользуется. `settle` пропускает такой резерв на каждом проходе, а `spentToday` считает каждый pending-резерв
   операцией **без окна по времени**. Итог: кредит заморожен навсегда, а при `maxOpsPerDay = 1` менеджер больше никогда
   не будет обслужен.

Чинить только п.1 нельзя: хэш появится у каждой подписанной транзакции, в том числе у отвергнутой на
`sendRawTransaction`, и все такие резервы уйдут в дыру п.2.

## Доказательство (код `origin/master` `092d5b5`)

* `insight/executor/guard.ts:117-122`: `signTransaction` получает `raw` и отдаёт его в `onReserved(p, raw)`.
* `insight/executor/service.ts:596`: `guardedAccount(this.d.account, this.guardCtx, (p) => this.signed.push(p.id))` —
  `raw` выбрасывается, `signed` — массив в памяти процесса.
* `mcp/write.ts:1052-1056`: `this.guard.sent({… hash })` вызывается только после успешного возврата `writeContract`. В
  `catch` (`:1037-1051`) `sent` не вызывается, кроме случая `sentNothing`.
* `insight/executor/service.ts:533-541`: `sent` привязывает хэш к **первому** резерву этого менеджера без хэша. После
  потерянного ответа хэш следующей транзакции приклеивается к старому резерву.
* `insight/executor/service.ts:416-424`:
  ```ts
  if (!p.hash) {
    if (now - p.t > this.limits.releaseAfterSec) releasePending(this.state, p.id, "never sent", now);
    continue;
  }
  …
  const r = await c.getTransactionReceipt({ hash: p.hash }).catch(() => null);
  if (!r) continue;            // ← нет выхода для резерва, чья транзакция никогда не смайнится
  ```
* `insight/executor/store.ts:129-134`: каждый pending-резерв даёт `ops++` и `usdc += reserved` без проверки `p.t`.
* `releaseAfterSec: 900` (`service.ts:62`).

Субагент-ревьюер и дежурный прочитали код независимо. Тестом сценарий не воспроизводился.

## Причина

Резерв привязывается к транзакции поздно — по ответу RPC, а не в момент подписи. Для привязанного резерва нет пути
«транзакции больше нет».

## Что делать

1. **Хэш в момент подписи.** В `service.ts:596` считать `keccak256(raw)` (viem) и сразу писать его в
   `this.state.pending[p.id].hash`, затем `this.d.save()`. Хэш подписанной транзакции детерминирован, так что `sent` его
   только подтверждает. Массив `signed` и сопоставление «первый без хэша» в `sent` убрать. Если `sent` пришёл с хэшем,
   которого нет ни у одного pending-резерва, — строка в `this.log`, состояние не меняется.
2. **Выход для резерва с хэшем без квитанции.** В `settle`, когда квитанции нет:
   * `getTransaction({ hash })` вернул транзакцию (она в мемпуле) — ждать дальше;
   * узел транзакцию не знает (`TransactionNotFoundError`) и с `p.t` прошло больше `releaseAfterSec` —
     `releasePending(…, "dropped")`;
   * любая другая ошибка RPC — ждать. Лучше подержать кредит лишний проход, чем вернуть деньги за смайненную
     транзакцию.
   Если удобно, дополнительно сверять nonce (`getTransactionCount(address, "latest")` > nonce транзакции → nonce занят).
   Для этого nonce надо хранить в `Pending` (из `tx.nonce` в `reserveFor`). Это необязательно.
3. **`spentToday`** (`store.ts:129-134`) оставить как есть: после п.2 pending-резервы больше не живут вечно.
4. Тесты **дописать** в `insight/executor/executor.test.ts`, существующие не менять:
   * после подписи в `pending` сразу есть `hash === keccak256(raw)`, ещё до `sent`;
   * `writeContract` бросает после отправки (мок принимает raw и роняет ответ) → после `releaseAfterSec` резерв **не**
     снят, а после появления квитанции списан (`charge` в ledger);
   * хэш есть, квитанции нет, `getTransaction` → not found, прошло `releaseAfterSec + 1` → резерв снят с note
     `dropped`, кредит вернулся, `spentToday(...).ops` уменьшился;
   * хэш есть, квитанции нет, `getTransaction` бросает ошибку RPC → резерв на месте.

## Как проверить

* `npm run lint && npm run typecheck && npm run coverage` зелёные, четыре новых теста в отчёте.
* `grep -n "signed" insight/executor/service.ts` — массива `signed` нет.
* После выката: `lp_relayer_prod` стартовал без ошибок, `/v2/agent/executor/<chain>/<manager>` отвечает 200 (снимает
  дежурный).

## Done (2026-11-30, by hand after the healer gave up twice)

- `guard.ts guardedAccount`: right after signing, `pending[id].hash = keccak256(raw)` and `save()`, before the raw
  transaction can leave the process. `onReserved` is optional now.
- `service.ts`: the `signed` array and the "first hashless reserve" matching in `sent` are gone. `sent` only logs a
  hash that no reserve carries and changes nothing.
- `settle`: a hashed reserve with no receipt is returned as `dropped` only when the node answers
  `TransactionNotFoundError` (or `null`) and `releaseAfterSec` has passed. While the tx is in the mempool, or on any
  RPC error, the reserve stays. The owner gets a note `↩️ … reserve … returned`. `ExecClient.getTransaction` is
  optional: without it the reserve is never dropped.
- `spentToday` is unchanged, as the task asked.
- Four tests in `executor.test.ts`: hash at signing (and before `save`), a lost answer → not released after
  900 s → charged by the receipt, not-found → `dropped` + credit back + `ops` down, RPC error / mempool → reserve
  stays. Existing tests unchanged; the `fakeClient` helper gained `getTransaction`.
- lint, typecheck, coverage (2700), build, mcp, insight are green.
