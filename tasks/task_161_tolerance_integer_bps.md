# task_161 — Дробный допуск роняет экран allocate: `clampToleranceBps` не округляет, `BigInt(12.5)` в рендере

**Статус:** open · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-05 (`/code-review high` по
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
