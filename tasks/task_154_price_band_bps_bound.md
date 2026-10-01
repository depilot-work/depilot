# task_154 — Допуск > 10 000 bps роняет экраны allocate / recenter: `shiftSqrtPrice` → `BigInt(NaN)` в рендере

**Статус:** done · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-01 (`/code-review high` по
`c2468c9b..68a1c50`) — `qa-workspace/quality/findings/2026-10-01-tolerance-above-10000-bps-crashes-the-allocate-and-recenter-screens.md`

## Симптом

Владелец вводит в Advanced допуск больше 10 000 bps — Stable allocate («Price tolerance», «Swap slippage»), Volatile
allocate («Slippage») или Recenter — и весь маршрут менеджера проваливается в
`app/manager/[chainId]/[address]/error.tsx`. Достаточно набрать `15000` (или `10001`): падение — на пятой цифре.

## Доказательство

`src/lib/planner/priceBand.ts:18-21` (новый с `task_140/141`):

```ts
export function shiftSqrtPrice(sqrtPriceX96: bigint, bps: number): bigint {
  const factor = BigInt(Math.round(Math.sqrt(1 + bps / 10_000) * Number(SQRT_SCALE)));
```

При `bps < −10000` — `√(отрицательное) = NaN`, `BigInt(NaN)` бросает `RangeError`. `minLiquidityForPriceBand`
(`priceBand.ts:62-63`) перебирает `[0, -slippageBps, slippageBps]`, значит любое `slippageBps > 10000` даёт
отрицательную сторону.

Поля без верхней границы: `AllocRow.tsx:216`, `:230` (`Math.max(0, …)`), `VolatileAllocate.tsx:266`,
`RecenterModal.tsx:204` (строка как есть). Планировщики зовутся в `useMemo` рендера (`AllocRow.tsx:80`,
`VolatileAllocRow.tsx`, `RecenterModal.tsx:91-105`). Для сравнения: `SwapIdleCard.tsx:205` — `Math.min(1000, …)`,
`ClaimFeesModal` — проверка 0–10000, `MoveModal.tsx:120-143` — `try/catch` (но причина подменяется на «zero-liquidity»).

Воспроизведение на модулях `origin/master` (esbuild-бандл, node):

```
AllocRow floorBps=50 -> ok
VolatileAllocRow slippageBps=50 -> ok
planRecenter slippageBps=50 -> ok
AllocRow floorBps=15000 -> THROWS RangeError: The number NaN cannot be converted to a BigInt because it is not an integer
VolatileAllocRow slippageBps=15000 -> THROWS RangeError: …
planRecenter slippageBps=15000 -> THROWS RangeError: …
```

`minLiquidityForPriceBand(…, 10000)` работает, `10001` — бросает.

## Корень

`shiftSqrtPrice` не определена для `bps < −10000`, поля допуска не ограничены сверху, исключение в рендере не
перехвачено.

## Что сделать

1. `priceBand.ts`: guard внутри — `bps` зажать в `[-9999, 9999]` (или для отрицательной стороны за −10000 вернуть
   `0n` пола: «цена может упасть до нуля» = пол 0). Один guard закрывает все пять полей и будущие вызовы.
2. Поля допуска в `AllocRow`, `VolatileAllocate`, `RecenterModal`: верхняя граница как в `SwapIdleCard`
   (`Math.min(1000, …)` для LP-пола; для свопового слиппеджа — 1000 или 5000 по продуктовому решению) и отказ от
   отрицательных (`hygiene` п.31.3 контура: `Number("-50")` в `VolatileAllocate` даёт price limit не с той стороны).
3. `MoveModal`: в `catch` — настоящая причина, а не «zero-liquidity».

## Как проверить

1. Юнит-тесты: `minLiquidityForPriceBand(est, [sq], 15000)`, `buildAllocLeg({… floorBps: 15000})`,
   `buildVolatileAllocRow({… slippageBps: 15000})`, `planRecenter(…, { slippageBps: 15000 })` — не бросают; отрицательный
   допуск в Volatile — отклоняется или зажимается в 0.
2. `npm run lint && npm run typecheck && npm run coverage`.
3. Вручную: Advanced → «Price tolerance» `15000` → экран жив, значение зажато или поле подсвечено.

## Решение (2026-10-01)

* `priceBand.ts`: `shiftSqrtPrice` зажимает отрицательную сторону на −9999 bps (сотая часть цены — пол
  практически нулевой, как и просил пользователь), не-конечный `bps` → 0. Один guard закрывает и
  `minLiquidityForPriceBand`, и все планировщики, которые его зовут.
* `constants.ts`: `MAX_TOLERANCE_BPS = 1000` (та же граница, что у `SwapIdleCard`) и `clampToleranceBps` —
  не-число и отрицательное → 0, выше потолка → потолок. Применено во всех полях допуска: `AllocRow` (оба
  поля, плюс `max` на `<input>`), `VolatileAllocate`, `RecenterModal`, `MoveModal`; у модалок и Volatile
  пустое/нулевое поле по-прежнему уходит в `DEFAULT_SLIPPAGE_BPS`. Отрицательный допуск в Volatile больше
  не доходит до price limit.
* `MoveModal`: `catch` различает `MoveRefused` и прочие исключения; последние показываются как
  «Couldn't plan this move: <сообщение>», а не подменяются на «zero-liquidity».
* Тесты: `shiftSqrtPrice(-15000)`, `minLiquidityForPriceBand(…, 10001/15000)`, `buildAllocLeg({floorBps:
  15000})`, `buildVolatileAllocRow({slippageBps: 15000})`, `planRecenter(…, {slippageBps: 15000})` — не
  бросают; `clampToleranceBps` на 50 / 15000 / −50 / NaN.
* Не сделано: `swapPriceLimit` сам по себе не зажат (при `sqrtBps ≥ 10000` даёт лимит ≤ 0 — revert, а не
  падение рендера); теперь до него из UI не доходит больше 1000. Ручная проверка в браузере не
  проводилась — закрыта юнит-тестами планировщиков.
