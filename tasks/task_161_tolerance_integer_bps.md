# task_161 — Дробный допуск роняет экран allocate: `clampToleranceBps` не округляет, `BigInt(12.5)` в рендере

**Статус:** done · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-05 (`/code-review high` по
`68a1c50..d6c07ca`) — `qa-workspace/quality/findings/2026-10-05-fractional-tolerance-still-crashes-the-allocate-screen.md`.
Остаток класса `task_154`.

## Симптом

Владелец в Advanced вводит в «Swap slippage» (Stable allocate) или «Slippage» (Volatile allocate) дробное число —
`12.5`, или `0.5`, если думает в процентах, — и строка с балансирующим пре-свопом роняет весь маршрут менеджера в
`app/manager/[chainId]/[address]/error.tsx`. `task_154` закрыл вход «> 10 000 bps», этот вход остался.

## Доказательство

`origin/master` `d6c07ca`:

```ts
// src/lib/planner/constants.ts:35-38
export function clampToleranceBps(bps: number): number {
  if (!Number.isFinite(bps)) return 0;
  return Math.min(MAX_TOLERANCE_BPS, Math.max(0, bps));      // 12.5 → 12.5
}
// src/lib/planner/priceBand.ts:35          const bps = BigInt(sqrtBps);
// src/lib/planner/volatileAllocate.ts:85   (out * (10_000n - BigInt(p.slippageBps))) / 10_000n
```

Поля: `AllocRow.tsx:232` (`clampToleranceBps(Number(e.target.value))`; `step={1}` набор дроби не запрещает),
`VolatileAllocate.tsx:78` (`clampToleranceBps(Number(slippage)) || DEFAULT_SLIPPAGE_BPS` — `0.5` истинно).
Планировщики — в `useMemo` рендера (`AllocRow.tsx:80`, `VolatileAllocRow.tsx:92`), исключение не перехвачено.

Воспроизведение на модулях `d6c07ca` (esbuild-бандл, node; односторонний idle → нужен пре-своп):

```
typed "12.5" -> clampToleranceBps = 12.5
  AllocRow slippageBps=12.5 (idle1=0) -> THROWS RangeError: The number 12.5 cannot be converted to a BigInt because it is not an integer
  VolatileAllocRow slippageBps=12.5 (idle1=0) -> THROWS RangeError: The number 12.5 cannot be converted to a BigInt because it is not an integer
  planRecenter slippageBps=12.5 (one-sided) -> ok      # в этой конфигурации пре-свопа нет; RecenterModal → guardPreSwap не проверен
```

`MoveModal` ловит исключение (печатает «Couldn't plan this move: …»). MCP принимает `slippageBps` только целым
1–5000 — не задет.

## Корень

`clampToleranceBps` зажимает диапазон, но не целочисленность; `swapPriceLimit` и `minAmountOut` переводят допуск в
`BigInt` без округления.

## Что сделать

1. `clampToleranceBps`: `Math.round` после зажатия. Один guard — все четыре поля (`AllocRow` ×2,
   `VolatileAllocate`, `RecenterModal`) и `MoveModal`.
2. Защита в глубину: в `swapPriceLimit` и в `minAmountOut` — `BigInt(Math.round(x))`.
3. Поля `RecenterModal`, `VolatileAllocate`, `MoveModal` держат набранную строку («15000», «12.5»), а отправляют
   зажатое — показать фактическое значение (как `AllocRow`, который хранит число) или подпись у поля.

## Как проверить

1. Юнит: `clampToleranceBps(12.5)` и `(0.5)` → целые; `buildAllocLeg({… idle0: 10n ** 9n, idle1: 0n, slippageBps:
   12.5 })`, `buildVolatileAllocRow({… idle1: 0n, slippageBps: 12.5 })`, `planRecenter` на позиции, которой нужен
   пре-своп, с `12.5` — не бросают; `swapPriceLimit(sq, true, 12.5)` не бросает.
2. `npm run lint && npm run typecheck && npm run coverage`.
3. Вручную: Advanced → «Swap slippage» `0.5` на строке с пре-свопом → экран жив, значение видно целым.

## Решение (2026-10-07)

* `constants.ts`: `clampToleranceBps` округляет после зажатия — `12.5` → 13, `0.5` → 1. Один guard для всех
  полей допуска (`AllocRow` ×2, `VolatileAllocate`, `RecenterModal`, `MoveModal`).
* Защита в глубину: `swapPriceLimit` (`priceBand.ts`) и `minAmountOut` пре-свопа (`volatileAllocate.ts`) берут
  `BigInt(Math.round(…))` — планировщик, позванный мимо поля, тоже не бросает.
* Поля `RecenterModal`, `MoveModal`, `VolatileAllocate` держат набранную строку; на `onBlur` она заменяется
  отправляемым значением (`15000` → `1000`, `12.5` → `13`, пусто → дефолт). `AllocRow` и так хранил число.
* Тесты: `clampToleranceBps(12.5 / 0.5 / 0.4 / 999.7)` → целые; `buildAllocLeg` с пре-свопом и `12.5` — лимит на
  13 bps; `buildVolatileAllocRow` с `12.5` и `0.5` по обе стороны; `planRecenter` с пре-свопом и `12.5`. Все четыре
  на коде без фикса падают — в том числе `planRecenter`, т.е. `RecenterModal` с пре-свопом был задет тоже
  (в находке это стояло «не проверено»).
