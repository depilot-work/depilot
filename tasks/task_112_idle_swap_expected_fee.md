# task_112 — «Expected» в Convert idle не учитывает комиссию пула

> Заведена дежурным как `task_090` (ветка `quality/*`, не в `master`); номер уже был занят
> продуктовой линией, при мерже в `master` 2026-09-16 перенумерована в `task_112`.

**Найдено:** дежурным по качеству, weekly 2026-08-31.
**Находка:** `qa-workspace/quality/findings/2026-08-31-idle-swap-expected-ignores-the-pool-fee.md`
**Severity:** S3. **Ветка:** `task/090-idle-swap-expected-fee`.
**Трогает:** `src/lib/planner/idleSwap.ts`, `src/components/manager/SwapIdleCard.tsx`,
`src/lib/planner/idleSwap.test.ts`.

## Симптом

Карточка **Convert idle** на странице withdraw печатает две суммы:

```
Route                 WBTC → USDC · 0.05% pool
Expected              0.0512 USDC
You receive at least  0.0510 USDC
```

Нижняя строка верна. Верхняя — стоимость входа по спотовой цене **без комиссии пула**, то есть сумма,
которую пул не отдаст ни при каком состоянии рынка: своп v4 комиссию удерживает всегда.

## Доказательство

`origin/master` = `9a85ff40`.

`src/lib/planner/idleSwap.ts`, строки 88–96 — комиссия вычислена и применена **только** к полу:

```ts
const expectedOut = otherToStable(amountIn, sqrtP, toIsCurrency0);
// The pool's OWN fee, plus the price-limit slippage. ...
const feeBps = pool.key.fee / 100;
const minOut = haircutOther(expectedOut, Math.ceil(slip + feeBps));
```

`otherToStable` (`src/lib/planner/withdraw.ts:29`) — чистая конвертация по `sqrtPriceX96`, комиссии в
ней нет и быть не должно.

`src/components/manager/SwapIdleCard.tsx:162` печатает `plan.expectedOut` как есть.

Комментарий у поля типа фиксирует двойную роль величины, и в ней корень:

```ts
/** What the live price says the swap returns, before any haircut. */
expectedOut: bigint;
```

Внутри модуля это честная промежуточная величина. Ошибка — в том, что она вынесена в UI под словом
«Expected».

**Масштаб на живом менеджере.** `0x60723973ABF3BBC2ce7EB4400B728390D55e264b` (Arbitrum) сконфигурирован
на четыре пула, по два на пару, с комиссиями 500 и 3000. `routeForPair` берёт самый глубокий, поэтому
сегодня оба маршрута идут через 0.05 %-пулы — ошибка 5 bps. При перетоке ликвидности в 0.30 %-пул та же
карточка станет завышать на 30 bps без единой правки кода. На Stable-менеджере (пулы 0.01 %) — 1 bp.

## Корень

Одна переменная на два смысла. `expectedOut` нужен спотовым, чтобы от него считался пол
(`minOut = spot × (1 − (slip + fee))`); он же уходит в UI, где нужен нетто. Просто вычесть комиссию из
`expectedOut` **нельзя** — тогда она удвоится в полу.

## Что сделать

1. В `IdleSwapPlan` добавить поле и заполнять его в `planIdleSwap`:

   ```ts
   /** Spot value of the input — the basis for the floor, NOT a forecast: the pool fee is not in it. */
   expectedOut: bigint;
   /** What the pool can actually deliver at the live price: spot minus the pool's own fee. */
   netExpectedOut: bigint;   // = haircutOther(expectedOut, Math.ceil(feeBps))
   ```

2. `minOut` **не менять** — он по-прежнему считается от `expectedOut`.

3. В `SwapIdleCard.tsx:162` заменить `plan.expectedOut` на `plan.netExpectedOut`. Подпись строки
   оставить «Expected»: после правки она станет верной.

4. Комментарий у `expectedOut` дополнить фразой о том, что в UI он не идёт — иначе следующая правка
   вернёт всё обратно.

Альтернатива (не рекомендуется, но рассматривалась): оставить число и переподписать строку — «At the
live price, before the 0.05% pool fee». Дешевле, формально честно, но перекладывает арифметику на
пользователя там, где он пришёл за готовым числом, и не покрывает price impact.

**Не трогать** `otherToStable` и `haircutOther`: они общие с путём withdraw, там разделение спот/нетто
правильное.

## Как проверить

1. `src/lib/planner/idleSwap.test.ts`: для `fee: 3000`
   `netExpectedOut === haircutOther(expectedOut, 30)`, и **отдельным ассертом** — что `minOut` равен
   прежнему значению `spot × (1 − 55/10000)` при `slip = 25`. Второй ассерт важнее первого: он и есть
   защита от двойного вычета комиссии.
2. Те же проверки для `fee: 100` и `fee: 500` — разница 1 bps и 5 bps.
3. `npm run lint && npm run typecheck && npm run coverage` — зелено, покрытие `src/lib` не падает.
4. Руками на стенде с 0.30 %-пулом: разрыв между `Expected` и `You receive at least` равен 25 bps
   (слиппедж), а не 55.

## Чего эта задача не делает

Не трогает price impact: `Expected` останется оценкой при нулевом проскальзывании. Это осознанно —
честная оценка impact требует чтения ликвидности по тикам, а карточка уже предупреждает о крупной сделке
отдельным `Notice` (`heavy`). Если решим считать impact — это отдельная задача.

## Сделано 2026-09-16 (ветка `task/112-expected-net-of-fee`)

Ровно по «Что сделать»: `IdleSwapPlan.netExpectedOut = haircutOther(expectedOut, ceil(feeBps))`,
`minOut` по-прежнему от спота (комиссия в полу один раз), `SwapIdleCard` печатает «Expected» из
`netExpectedOut`, комментарий у `expectedOut` говорит, что в UI он не идёт. Тест: на пуле 0.3 % нетто
= спот − 30 bps, лежит между спотом и полом, пол = спот − 55 bps (25 slip + 30 fee), не −85.
