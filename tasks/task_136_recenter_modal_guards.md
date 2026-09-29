# task_136 — RecenterModal: price limit, гарды CTA, гонка `reset`

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит tx-пути 2026-09 (`docs/audit-2026-09-tx.md`): **R4** (шаг 1–2), **R8**, спот-часть **R9**.
Recenter не проходит предсимуляцию, поэтому каждая из этих дыр — платный mined revert:

- UI звал `recenterPreSwap` без `priceLimitBps`: своп владельца в тонком пуле не ограничивался,
  частично исполнялся против `swapPriceLimit` ноги и откатывался `SwapSlippage`.
- Кнопка **Recenter** игнорировала гарды, которые модалка сама выводит (`noOracle`, `offsetTooFar`),
  и была активна, пока референс грузится.
- `reset()` жил в эффекте с `centreOn`: референс, приехавший через секунду после открытия, сбрасывал
  мутацию — hash терялся, кнопка снова активна, возможен второй recenter.
- Модалки не говорили, что пул уже стоит за спот-границей оракула.

## Что сделано

- `recenterPreSwap`: гард и `priceLimitBps` в нём **обязательны** — компилятор ловит вызывающих без
  лимита (move и MCP уже передавали). `RecenterModal` передаёт `Number(slippage) || 50`.
- Текст «Capped» теперь про собственный price limit, а про оракул — только для оператора.
- `reset()`/сброс slippage — отдельный эффект по `[open, position?.salt]`; пересев диапазона по
  `centreOn` оставлен (намеренный, task_054).
- `disabled` у CTA: `|| (!isOwner && (ref.isLoading || noOracle || offsetTooFar))` — в Recenter и,
  как страховка к предсимуляции, в Move.
- `spotOffsetBps(poolTick, refTick)` (знаковый) в `lib/oracleReference.ts`; `VolatilePoolTile` берёт
  его вместо inline-формулы. Уведомление `spotBlocked` (above/below, bps, допуск) в Recenter и Move.
- Тесты: первый компонентный `RecenterModal.test.tsx` (владелец: clamp по price limit и отсутствие
  операторских гардов; оператор: загрузка, нет оракула, `offsetTooFar`, `spotBlocked`, `reset` один
  раз при приезде референса), `spotOffsetBps`, `recenter.test` под обязательный гард.

## Что НЕ сделано и почему

- `spotBlocked` только предупреждает, CTA не блокирует: своп в сторону референса может вернуть пул в
  допуск, а направленного бюджета ещё нет.
- Направленный бюджет `maxPreSwapIn` (tolerance − offset, R9) — M, отдельная задача.
- MCP `spotToleranceBps`/`oracleReference.maxSpotDeviationBps` и clamp allocate владельца (R4 шаги 3–4)
  — вне скоупа 136.
- Свежесть фида и `maxDeviationBps` (U6) не моделируются.
