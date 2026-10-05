# task_162 — Volatile allocate не шлёт `allocate` в GA4: ранний `return` страницы обходит инструментированный хук

**Статус:** open · **Severity:** S3 · **Источник:** дежурный, weekly 2026-10-05 (груминг: `allocate` молчит в GA4
68 суток) — `qa-workspace/quality/findings/2026-10-05-volatile-allocate-is-invisible-to-analytics.md`

## Симптом

Событие `allocate` в GA4 — ноль с 2026-07-29 (68 суток на 10-05), при 15+ `deposit` за то же время. Для
Volatile-менеджеров интерфейс не шлёт `allocate` вообще, с самого появления Volatile-allocate (Phase 7b,
2026-07-21): шаг воронки `deposit → allocate` для половины продукта невидим.

## Доказательство

`origin/master` `d6c07ca`:

* `src/app/manager/[chainId]/[address]/allocate/page.tsx:155` — Stable-путь: `useAllocateFlow(…)`, в нём
  `track("allocate", { chain_id, positions, usd_total, mode })` (`src/hooks/useAllocateFlow.ts:72`).
* `…/allocate/page.tsx:207-215` — `if (isVol) return (… <VolatileAllocate … />)`: Volatile до `useAllocateFlow`
  не доходит.
* `src/components/manager/VolatileAllocate.tsx:149-151` — `useVolatileAllocate(manager, chainId)` и
  `useOnConfirmed(isConfirmed, () => router.push(base))` — события нет.
* `grep -rn "track(" src` — `allocate` только в `useAllocateFlow.ts:72`; `withdraw` (`useWithdrawFlow.ts:116`) и
  `deposit` общие для обоих типов.
* `git log -S'track(' -- src/components/manager/VolatileAllocate.tsx src/hooks/useVolatileAllocate.ts` — пусто:
  в Volatile-путь событие не добавлялось никогда (файлы созданы `5db9521`/`fc68816` 2026-07-21; инструментирование
  — `dcc6180` 2026-07-05).

## Корень

Инструментирование жило в Stable-хуке; Phase 7b развела allocate на два компонента, и Volatile-ветка его не
получила.

## Что сделать

1. `VolatileAllocate.tsx`, `useOnConfirmed`: до `router.push(base)` — `track("allocate", { chain_id: chainId,
   positions: <число ног плана>, usd_total: <сумма USD плана>, mode: "volatile" })`. Значения снять на момент
   отправки (как `tracking` в Stable), а не после перерендера.
2. Проверить, что набор параметров и значение `mode: "volatile"` проходят через `analytics/config.mjs` / GTM
   (`src/lib/analytics.ts:34` — прецедент, когда событие было в типе, но не в конфиге).
3. Пройтись по прочим Volatile-веткам с ранним `return` (deposit/withdraw/move/recenter) — нет ли такого же
   обхода.

## Как проверить

1. Тест компонента: после `isConfirmed` вызван `track("allocate", …)` с `mode: "volatile"`.
2. `npm run lint && npm run typecheck && npm run coverage`.
3. После деплоя: Volatile-allocate из UI → событие в GTM Preview / GA4 DebugView, на следующий день — в
   `.seo-ops/daily.mjs` (колонка `allocate`).
