# task_294 — Ledger: `WithdrawnTo` на сам менеджер — не вывод, иначе «vs holding» показывает ложную прибыль

Находка: `qa-workspace/quality/findings/2026-12-15-vs-holding-false-gain-after-withdraw-to-manager.md` (S2).
Продолжение `task_289` и `task_290`.

heal: tests-rewrite

## Симптом

Владелец закрывает позицию с получателем «Manager» или меняет idle кнопкой «Swap idle». Деньги остаются в менеджере, а ledger
записывает вывод. «vs holding» на странице менеджера завышен на эту сумму, то же получает агент через `get_manager_ledger`.
Если потом забрать деньги из idle, они считаются выводом второй раз (с `task_290`).

## Доказательство (прод `c894434a`, 2026-12-15)

Base `0xde71ea33e20ea7d5bbb77d526715be85c31f440b`,
`curl -s https://unisafe.envelop.is/v2/managers/8453/0xde71ea33e20ea7d5bbb77d526715be85c31f440b/ledger`:

```
deposit  ETH  12000000000000000   0x3c738be7…
withdraw ETH  11401970569040498   0xe519e0a033eea68fd968ae61f98d808052d8f44860e920399d83764763d8b5c2
deposit  USDC 24000000            0xcec77ff4…
```

В receipt `0xe519e0a0…`: `WithdrawnTo(recipient = 0xde71…440b, …)`, то есть сам менеджер. Плитка получается ≈ +54 % вместо
≈ −6 %.

Двойной счёт: Base `0x33ff78b1712ca3611a3184d51c31a6a65dda5f7e`, внесено 25000000 USDC, «выведено» 47396043 = 23329959
(`0xa90d78ca…`, `WithdrawnTo` на себя) + 24066084 (`0xd4d119bd…`, настоящий вывод владельцу).

Всего таких событий 33 из 74 `WithdrawnTo`, у 18 менеджеров из 63.

## Корень

`insight/ledger/scanner.ts`, шаг 4 `readChunk`: любой `WithdrawnTo` → `addFlow(… kind: "withdraw" …)`, `d.args.recipient` не
проверяется. `recipient == менеджер` — обычный путь приложения:

* `src/app/(app)/manager/[chainId]/[address]/withdraw/page.tsx:99` — `dest === "manager" ? manager`;
* `src/lib/planner/idleSwap.ts:113` — `recipient: manager`.

## Что делать

1. **Шаг 4 сканера:** если `recipient` из `WithdrawnTo` (в нижнем регистре) равен адресу самого менеджера `m`, flow не
   записывать. Вывод на **другой** менеджер остаётся выводом: у получателя он считается депозитом (шаг 3).
2. **`outflowsFromReceipt` (шаг 5) не менять:** транзакция с `WithdrawnTo`, в том числе на себя, пропускается целиком, и это
   верно. `withdrawTo` и `executeEncodedTxBatch` — разные вызовы.
3. **Миграция состояния.** Поднять `LEDGER_VERSION` до 3. Ложные выводы уже лежат в `flows` файлов `/data/ledger/*.json`,
   поэтому для версий 1 и 2 нужно сбросить `flows: {}` и поставить курсор на `startBlock − 1`. `managers` и `changes`
   сохранить: они верны, а повторная оценка изменений дорогая. Миграция `task_290` (`{ ...s, version, cursor }`) сохраняла
   `flows`; повторить её как есть нельзя, перескан не удаляет записи.
   На время перескана `status` — `scanning` (курсор далеко от головы), так что неполные `flows` готовым ответом не
   выглядят.
4. Поправить комментарии в шапке файла и у `LEDGER_VERSION`.

Контракты, `src/lib/data/vsHold.ts` и формат ответа не трогать.

## Тесты

Новые, в `insight/ledger/scanner.withdrawals.test.ts` (харнесс `scan()` там уже есть):

* депозит 1000 USDC, затем `WithdrawnTo(recipient = M, USDC, 400)` → `sum("withdraw", USDC) === 0n`;
* то же плюс `Transfer` 400 USDC M → OWNER в другой транзакции → `400_000000n`, не 800;
* `WithdrawnTo(recipient = OWNER)` по-прежнему считается один раз (тест уже есть, должен остаться зелёным);
* `loadChainLedger` для файла версии 2: `version 3`, курсор на старте, `flows` пуст, `managers` и `changes` на месте.

**Внимание:** существующий тест «re-reads the history of a version-1 ledger, keeping what it already holds» проверяет
`version === 2` и сохранённые `flows`. С новой миграцией эти два ожидания устаревают, их нужно заменить на `version 3` и пустые
`flows`.

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage` зелёные.
2. После выката дождаться перескана (`status: complete`), затем:
   * Base `0xde71…440b`: в `flowList` нет tx `0xe519e0a0…`, `flows` ETH — `deposited 12000000000000000`, `withdrawn 0`;
   * Base `0x33ff…5f7e`: `withdrawn` USDC = `24066084`;
   * Ethereum `0x8330c4bfb80a4016246ece8120668aae230577d0` не изменился: `withdrawn` USD₮ `78648239`, USDC `20069000`.
