# task_241: Сторож берёт оплату там, где у кошелька есть USDC, а нехватку называет до проводки

Продолжение task_232/234. Владелец, 2026-11-10.

## Симптом

На `42161/0xd9c9…` подпись «Turn on the Watcher», потом «Pay 2 USDC». Подпись платежа в Arbitrum вернула
**HTTP 502** «the payment could not be settled». Деньги не ушли: на 2026-11-10 сегодняшних переводов USDC с
`0xB729…93B2` в Arbitrum нет, подписка пуста.

## Причина

- **Пустой кошелёк в сети оплаты.** Баланс USDC `0xB729…93B2` в Arbitrum — 0.000062: 08.11 12:02Z 5 USDC ушли
  мостом (`depositV3`). На Base USDC есть.
- **Сеть выбиралась без баланса.** Приложение платило в той сети, где стоит кошелёк, а перед этим подпись
  `Watch` переключала его на сеть менеджера, то есть в Arbitrum. Баланс никто не смотрел.
- **Нехватку не ловил сервер.** Проверка у facilitator прошла, проводка упала, и `x402Gate` ответил на это как
  на неопределённый исход: 502.

## Что сделано

- **Сервер (`insight/watch/payment.ts`, `insight/monitor.ts`).** Перед проводкой проверяется
  `USDC.balanceOf(from)` в сети платежа. Если не хватает, ответ 402 с текстом «not enough USDC on Arbitrum: the
  wallet holds 0, the price is 2 — top it up or pay on another network». Баланс не прочитался — ничего не
  меняется, решает проводка, как раньше. Добавлены `shortOfFunds` и `BALANCE_OF_ABI`.
- **Приложение (`watchApi.ts`, `WatchPanel.tsx`):**
  - когда пришёл 402, приложение читает баланс USDC кошелька во всех сетях, которые предлагает 402
    (`payOptions`);
  - сеть выбирает `pickPayChain`. Сначала сеть менеджера, потом сеть кошелька, потом остальные — первая, где
    баланс покрывает цену;
  - кнопка теперь «Pay 2 USDC on Base»;
  - если не хватает нигде, кнопки нет, вместо неё текст «Not enough USDC: 0.00 on Arbitrum, 0.50 on Base; 2
    needed on one of them». Если ни один баланс не прочитался, берётся первая сеть, как раньше.

## Проверка

- `insight/watch/payment.test.ts` (`shortOfFunds`), `src/lib/watchApi.test.ts` (`pickPayChain`, `payOptions`).
- Вживую: на `0xd9c9` при пустом Arbitrum и USDC на Base кнопка «Pay 2 USDC on Base», и оплата проходит в Base.
