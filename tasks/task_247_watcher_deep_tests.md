# task_247 — глубокое тестирование Сторожа: оплату можно было обойти, параллельные включения списывали дважды

Владелец, 2026-11-12: «посмотри новые фичи серверного MCP и предложи план глубокого тестирования». Объём — Сторож
и всё вокруг него (task_232–241). Реальная оплата в проде разрешена.

## Симптомы

1. **Оплату Сторожа можно было обойти — и повтором, и подделкой.** Один уже проведённый платёж x402 покупал период
   повторно, на любой менеджер. Хватало и чужого: `from`/`nonce` любого прошлого платежа публичны (событие
   `AuthorizationUsed` USDC), подпись при этом могла быть мусором.
2. **Два одновременных «Turn on» на одном менеджере списывали 2 USDC дважды** (двойной клик, ретрай клиента, две
   стратегии сразу) и давали один период.
3. Дубли salt'ов в `Watch.positions` сохранялись как есть.
4. Если оба файла состояния (`watch-state.json` и `.prev`) не читаются, Сторож молча стартовал пустым, а следующие
   две записи затирали обе копии — оплаченные подписки пропадали без следа.

## Доказательство

`insight/watch/payment.gate.test.ts` — настоящий `x402ResourceServer` и настоящий клиент приложения
(`payHeaders`), заглушен только HTTP facilitator'а. До исправления (master `83a581c`):

```
× refuses a replayed authorization            → { ok: true }   (второй период за тот же платёж)
× buys one period with one authorization even when it is sent twice at once → 2 из 2 ok
× answers a facilitator that rejects verify … → { ok: true }   (/verify не вызывается вовсе)
```

`insight/watch/watch.test.ts`, новые кейсы: `charges once when two Turn-ons … race` → `charged = 2`;
`stores each position once` → два одинаковых salt'а; `keeps a torn state file aside` → копий нет.

## Причина

* `@x402/core` 2.30.0, `x402ResourceServer.verifyPayment`: «Facilitator `/verify` runs only when the scheme's payment
  flow has `verifyBeforeHandler`… For `upfront` / `escrow`, payment validity is established by settle»
  (`chunk-U5TAZTKB.mjs:1289`). У нас `paymentFlow: "upfront"` — подпись EIP-3009 до settle никто не проверял.
* `payment.ts`: если settle бросил (а не вернул `success:false`), платёж считался проведённым по одному
  `authorizationState(from, nonce)`. Повтор и подделка с потраченным nonce проходят ровно этим путём. Срабатывает
  ли он в проде, решает ответ CDP на повторный settle: HTTP-ошибка — уязвимо, `200 {success:false}` — нет.
  Проверяется живым прогоном (ниже).
* `service.ts` `subscribe`: оплаченный срок читался до `await charge()` (секунды на settle), запись — после;
  блокировки нет.

## Что сделано

* **`payment.ts`.** `authorizationProblem()` до settle: `to == payTo`, `value == цена`, окно `validAfter/validBefore`,
  EIP-712-подпись `TransferWithAuthorization` под доменом USDC сети. Плательщик-контракт (ERC-1271/6492)
  проверяется через клиент сети (`verifyTypedData` в `X402Config`, в `monitor.ts` — сначала офлайн, потом RPC).
  Одна авторизация в работе один раз (`inFlight` → 409). Квитанция несёт `nonce` = `network:from:nonce`.
* **`service.ts`.** Запросы `subscribe`/`cancel` по одному менеджеру идут по очереди (`serial`). Авторизация,
  уже купившая период какой-либо подписки, отклоняется 409 «this payment was already used». `payments[].nonce`
  пишется. Позиции без дублей.
* **`store.ts`.** Нечитаемые копии откладываются в `<file>.corrupt-<ts>[-prev]` с `console.error` до того, как
  их затрёт запись.
* **Тесты.** `payment.gate.test.ts` (9: 402 по всем сетям, проводка, мусор/несовпадение цены, нехватка, повтор,
  подделка ×4 без единого settle, одновременный повтор, facilitator лежит, неопределённый settle),
  `api.test.ts` (5: маршруты, 404, тело >16 KiB и не-JSON → 400 до сервиса, CORS только для dev-origin),
  `watch.test.ts` +6 (гонка, повтор квитанции, дубли, подпись другой сети и другого типа, нечитаемый менеджер,
  порванный файл).

## Проверка

* insight: typecheck, eslint, vitest 22 файла / 214 тестов, `npm run build` + secret scan — зелёные.
* **Живой прогон в проде (после выката, нужен кошелёк-владелец с USDC на Base):**
  1. включить Сторожа на тестовом менеджере, оплатить 2 USDC на Base — 201, `PAYMENT-RESPONSE`, перевод в Base;
  2. тот же `PAYMENT-SIGNATURE` повторно на другой менеджер/с `extend` — должен быть 409 или 402, не период;
  3. одновременная пара включений — одно списание;
  4. Telegram: `/start <token>`, сообщение «вне диапазона» после `dwellMin`, снятие после recenter;
  5. «Turn off» → «Turn on» в периоде — без оплаты (регрессия task_239).

## Осталось (план, не сделано здесь)

* Цикл Сторожа на форке (время и цена двигаются): напоминание раз в 12 ч, предупреждение за 3 дня, смена владельца
  на живом `transferFrom`, стратегия снята с витрины, sha256 не совпал.
* Новый владелец, подписавшийся на тот же `chain:manager:strategy`, перезаписывает запись прежнего вместе с её
  `payments` — если прежний владелец вернёт себе менеджер в периоде, период потерян. Малый случай, не чинил.
* `notify()` при истечении/смене владельца не повторяет недоставленное в Telegram сообщение.
* Раздел «Сторож» в `qa-workspace/quality/checklists/prod.md` и проба `/v2/watch/terms|strategy|owned`.
