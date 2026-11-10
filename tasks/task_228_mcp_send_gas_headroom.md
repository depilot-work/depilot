heal: no — нужен выпуск `envelop-mcp-lp` в npm и обновление у боевого оператора; кому: владелец / сопровождающий `mcp/`

# task_228 — mcp-lp отправляет транзакцию с лимитом газа ровно по оценке, и операторский recenter падает по газу

**Ветка:** `task/228-mcp-send-gas-headroom` · **Статус:** сделана 2026-11-10, mcp-lp 1.8.0. Оценка идёт через `publicClient` до учёта и пометки intent: сбой не-реверта оставляет id для повтора. Тест M7 переписан: одна оценка вместо нуля. Журнал движка не трогали, `gasLimit` в ответе `execute_*`
**Находка:** `qa-workspace/quality/findings/2026-11-06-operator-recenter-out-of-gas-on-exact-estimate.md`
**Severity:** S2 (домен B — on-chain), по `onchain.md` §4: «неуспешные транзакции оператора ≥ 1 → S2»

> Перенумерована 2026-11-07. Дежурный завёл эту задачу 11-06 как `task_226_mcp_send_gas_headroom.md` в ветке
> `quality/2026-11-06`, а продуктовая линия в тот же день смержила в `master` свою `task_226_strategy_extra_pools.md`.
> Действителен этот файл; `task_226_mcp_send_gas_headroom.md` из ветки `quality/2026-11-06` не мержить.

## Симптом

2026-11-05 16:08:21Z операторский `recenter` на Unichain-менеджер `0x7eA5c83Ed739316d9870a92E1F6012e2742E6c9A`
отревертил: `0x4b08892af55a1cd99c9f8594cc886b3e2c9146a3197a70e602e8a7542b7710ea`. Повтор в 16:34:48Z прошёл
(`0x8a0ede13…`). Деньги целы, транзакция атомарна, но газ попытки сгорел, а операция не случилась. Агент в ответ на
`execute_recenter` получил `reverted` с ошибкой `WrappedError(USDC, transfer, 0x, ERC20TransferFailed)`. Это выглядит
как проблема с токеном или балансом, хотя на самом деле кончился газ.

## Доказательство

Blockscout Unichain, `/api/v2/transactions/0x4b08892a…`:

```
status: error, gas_used 428113, gas_limit 453720
revert_reason: WrappedError(0x078D782b760474a361dDA0AF3839290b0EF57AD6, 0xa9059cbb, 0x, 0xf27f64e4)
```

`/api/v2/transactions/0x4b08892a…/internal-transactions`, самый глубокий кадр:

```
38 call         manager 0x7eA5… → PoolManager 0x1F98…  gas 22548  execution reverted
39 call         PoolManager     → USDC 0x078D…         gas 18279  execution reverted
40 delegatecall USDC proxy      → USDC impl 0xBE95…    gas 10947  out of gas
```

`transfer` USDC из PoolManager кончился по газу на 63/64-остатке. Соседние успешные `recenter` того же оператора идут
с тем же запасом:

| tx | gas_used | gas_limit | used / limit |
|---|---|---|---|
| Unichain `0xe2ba4af6…` 11-04 | 436 675 | 466 656 | 93.6 % |
| Unichain `0x4b08892a…` 11-05 16:08Z | 428 113 | 453 720 | 94.4 % — **OOG** |
| Unichain `0x8a0ede13…` 11-05 16:34Z | 424 196 | 453 623 | 93.5 % |
| Unichain `0x094c2f67…` 11-06 07:23Z | 424 412 | 453 844 | 93.5 % |
| Ethereum `0x700d3a3c…` 11-07 01:56Z | 451 103 | 482 955 | 93.4 % |
| Ethereum `0x58481ecd…` 11-07 01:57Z | 430 299 | 461 160 | 93.3 % |

Лимит равен голому `eth_estimateGas`. 6–7 % сверх `gas_used` — это 63/64-резерв оценки, а не запас. Когда цена пула
между оценкой и блоком сдвигается так, что пресвоп пересекает другой тик, путь по газу меняется, и глубокий
`transfer` получает меньше, чем нужно. На Arbitrum запас 7–14 %, потому что оценка включает L1-часть. На Unichain и
Ethereum запаса нет.

## Корень

`mcp/write.ts` (master; `mcp/` не менялся с `8e57b5f`, 11-01):

* `:968–970`: перед отправкой `simulate(…, { estimate: false })`. Комментарий говорит: «writeContract below estimates
  on its own, and that estimate is the last check before the send».
* `:991–999`: `signer.writeContract({ address, abi, functionName, args, chain, account, nonce })`, без `gas`. viem
  для локального аккаунта подставляет результат `estimateGas` как есть.

Это единственное место отправки транзакций в `mcp/` (остальные совпадения `writeContract` — только тесты).

## Что сделать

1. В `executeIntent` (`mcp/write.ts`), перед `signer.writeContract`, явно оценить газ:
   `const est = await this.clients.publicClient.estimateContractGas({ address: intent.manager, abi: intent.abi,
   functionName: intent.functionName, args: intent.args, account: this.account })`.
   Затем передать в `writeContract` `gas: (est * 125n) / 100n`. Запас 25 % — середина практики кошельков (20–30 %);
   неиспользованный газ не списывается, переплаты нет.
2. Реверт этой оценки — тот же класс, что сейчас ловит `sentNothing`: в сеть ничего не ушло. Ответить
   `SimulateError(…, "send_reverted")` и удалить intent, как сейчас (`:1008–1012`). Проверить, что `sentNothing`
   распознаёт ошибку `estimateContractGas` так же, как ошибку оценки внутри `writeContract`. Если нет — обернуть
   оценку своим `try` с тем же ответом.
3. Множитель вынести константой (`GAS_HEADROOM_PCT = 125`) рядом с `intentTtlBlocks`. В конфиг не выносить: это не
   политика оператора.
4. В ответ `execute_*` и в событие `send` журнала движка (`engine.act.ts`, если оно пишет поля отправки) добавить
   `gasLimit`. Тогда следующий разбор «почему OOG» не потребует Blockscout.
5. `CHANGELOG.md` пакета, минорная версия (поведение отправки поменялось), выпуск обычным путём (`ci-publish.sh`).
   Боевой оператор на этом хосте сейчас на **1.6.2**.

Тесты только дописывать, существующие не менять:

* `mcp/write.test.ts`: оценка `X` → в `writeContract` уходит `gas: X * 125n / 100n`;
* реверт оценки → `send_reverted`, intent удалён, `writeContract` не вызывался.

## Как проверить

1. `cd mcp && npm test` — новые юниты зелёные, старые не тронуты.
2. После выпуска и обновления у оператора: Blockscout Unichain/Ethereum по `0xD5228C948036eBe777b95f0124548882cbEF05d2`,
   у следующих `recenter`/`allocate` `gas_used / gas_limit` ≈ 75–80 % (было 93–94 %).
3. Дежурный (`onchain.md` §4): неделя без `error` у оператора.
