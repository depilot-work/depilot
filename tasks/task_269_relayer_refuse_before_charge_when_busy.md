# task_269 — релейер: не брать оплату, пока воркер сети занят

Находка дежурного: `qa-workspace/quality/findings/2026-11-16-relayer-charges-while-the-chain-nonce-is-stuck.md` (S3).

## Симптом

`POST /v2/agent/create/<quote>` (task_249) списывает USDC до того, как узнаёт, может ли воркер сети отправить
транзакцию. Если прошлая транзакция релейера на этой сети висит дольше `watchMs` (10 мин), новый покупатель платит, а
его операция становится `failed` с `refund: "manual"` и ошибкой «an earlier transaction is still pending on this chain;
try again shortly». Так — для каждого следующего покупателя, пока висящая не разрешится.

## Доказательство (код `master` `7fe5459`)

* `insight/relayer/service.ts:441–445` — перед оплатой проверяются баланс и ёмкость, занятость воркера — нет.
* `insight/relayer/service.ts:451` — `this.d.gate.charge(…)`: деньги списаны.
* `insight/relayer/service.ts:472` — `worker.send(…)`.
* `insight/relayer/worker.ts:83–86` — при `inflight[chain]` воркер ждёт `watch(prior)` до `watchMs` (стр. 159, 10 мин),
  при `pending` завершает **новую** задачу как `error`.
* `insight/relayer/service.ts:498–502` — `error` → `status: "failed"`, `refund: "manual"`.
* `NonceWorker.busy` (`worker.ts:76`) есть, но путь `create` его не читает (`grep -rn "\.busy\b" insight` — только
  `relayer.ts:185` и `relayer/api.ts:71`).
* `inflight` выставляется в `signAndRecord` (`worker.ts:126`), то есть после оплаты. Поэтому два одновременных
  `create` разных котировок на одной сети оба проходят до списания, и второй ждёт первого в очереди воркера.

Триггер — транзакция дольше 10 мин: комиссия на потолке `maxFeeCeiling` (бампы прекращаются, `worker.ts:194,208`) или
отставание RPC.

## Что делать

1. В `RelayerService` завести синхронную резервацию сети: `private sending = new Set<number>()`.
2. В `createLocked` после проверки ёмкости (стр. 443) и **до** `demand` (стр. 445):
   ```ts
   if (worker.busy || this.sending.has(chainId))
     return { status: 503, body: { error: `the relayer is still finishing an earlier creation on ${CHAIN_BY_ID[chainId].name}; try again in a few minutes (nothing was charged)` } };
   ```
3. Непосредственно перед `await this.d.gate.charge(…)` (синхронно, без `await` между проверкой и установкой) —
   `this.sending.add(chainId)`. Снимать в `onOutcome` по любому исходу этой операции, а также если `charge` вернул
   `!paid.ok` или бросил (`try/finally` вокруг charge — только для ветки неуспеха).
4. Котировку (`quote`, стр. ~291) не трогать: 503 при `create` достаточно; при желании добавить в ответ `quote`
   поле `busy: true`, но без отказа.
5. `get_operation` и статус релейера не менять.

## Как проверить

1. Юнит `insight/relayer/service.test.ts`: в состоянии `inflight[42161]` есть запись → `create` отвечает 503,
   `s.gate.charges` пуст.
2. Юнит: два `create` разных котировок одной сети запущены одновременно (`Promise.all`), `gate.charge` медленный →
   ровно одно списание, второй ответ 503 «nothing was charged».
3. Юнит: `charge` вернул `ok: false` → следующий `create` на этой сети не получает 503 из-за резервации.
4. Существующие тесты `service.test.ts`, `worker.test.ts` зелёные.
