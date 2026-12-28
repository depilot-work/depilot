# task_325 — «Result»: менеджер, из которого вывели больше, чем внесли

Находка: `qa-workspace/quality/findings/2026-12-28-result-tile-wrong-when-more-was-withdrawn-than-deposited.md` (S3).

## Симптом

* Arbitrum `0xcd302d069307312ef0a48ee2de6c41cd9754477b`: внесли $24.49, вывели $24.95. На странице `Deposited $0.46`, `Worth now $0.00`,
  `Total +$0.46`. Вложено на самом деле −$0.46, минус потерян.
* Arbitrum `0x2281e869822894e00e5f354ec01587b89b322ef4`: внесли $73.43, вывели $106.54, менеджер пуст. На странице «Not available: no USD
  price today for a token the manager holds». Цены есть, итог +$33.11 не показан. То же у `0x60723973abf3bbc2ce7eb4400b728390d55e264b`.

## Доказательство (код `origin/master` `8bdd1fa`)

* `src/components/manager/ManagerResult.tsx:12` — `usd = (n) => "$" + Math.abs(n)…`; `:45` печатает им `rows.invested`.
* `src/lib/data/managerResult.ts:115` — `invested = deposited − withdrawn`, знак любой.
* `src/lib/data/vsHold.ts:62` — `if (!Number.isFinite(holdingsUsd) || hodlUsd <= 0) return undefined`.
* `src/lib/data/managerResult.ts:110` — `if (!hold)` → «no USD price today for a token the manager holds».

## Корень

`task_300` не учла чистый депозит ≤ 0. `vsHold` отказывается при `hodlUsd <= 0` ради процента (делить не на что), а «Result» процент не
нужен, ему нужны только суммы.

## Что делать

1. `ManagerResult.tsx`: `result-invested` печатать со знаком минус, если значение < 0 (`−$0.46`); для ≥ 0 вид прежний, без «+». Подпись
   строки не менять: подсказка `resultInvested` уже говорит «less each withdrawal», а смена текста потребует ре-бейзлайна `visual`.
2. `vsHold.ts`: возвращать `undefined` только когда нет цены или данных. При `hodlUsd <= 0` возвращать суммы и `pct: undefined`
   (тип `pct: number | undefined`).
3. `src/app/(app)/manager/[chainId]/[address]/page.tsx:274-278`: плитку «vs holding» в шапке показывать, только если `hold.pct` задан.
   Её поведение не меняется.
4. `managerResult.ts`: считать строки при любом знаке `hodlUsd`. Причину «no USD price today…» оставить для настоящего отсутствия цены.

## Как проверить

* Новые юниты (существующие переписывать не нужно):
  * `ManagerResult`: `rows.invested = -0.46, now = 0, result = 0.46` → `−$0.46`, `$0.00`, `+$0.46`;
  * `vsHold`: flows {USDC 1000e6 внесено, 1010e6 выведено}, idle 0 → не `undefined`, `hodlUsd` ≈ −10, `pct` `undefined`;
  * `managerResult` на таком `hold` → `ready`, `result = now − invested`, строки сходятся до цента.
* `npm run lint && npm run typecheck && npm run coverage` зелёные, снимки `visual` не меняются.
* После выката: `0xcd30…` показывает `−$0.46`; `0x2281…` — итог ≈ +$33.11 или другую причину, если не читаются комиссии или IL.

## Addendum (owner, 2026-12-28): fold the card
The card takes much room on the manager page. An arrow in its header (as on position cards) folds it to
the title and the total; the choice is kept in localStorage (`stablelp.resultCollapsed`, one for all
managers) and the card opens by default. Done by the session on top of the healer's fix (466162a).
