# task_107 — подпись «откуда цифры» путает браузерный скан со сканом сервиса

**Репозиторий:** `stablelp-ui` · **Ветка:** `task/107-history-source-label` · **Заведена:** 2026-09-14
дежурным по качеству (`qa-workspace/quality/findings/2026-09-14-history-source-label-misattributes-the-browser-scan.md`).
**Severity:** S3 (домен C).

## Симптом

На сети без индекса истории (сегодня — Base, а также любой менеджер, чей `salt` индекс не знает)
страница менеджера говорит две противоположные вещи об одном источнике:

* шапка: пилюля «Data · on-chain», подсказка «Read from chain logs in your browser — earlier
  history may be missing» — при том что страница ничего не сканирует, её числа из линзы;
* карточка позиции под ней: «Read from chain logs by the history service» — при том что это скан
  **браузера**, ограниченный временем жизни вкладки.

Подпись про неполноту («earlier history may be missing») — единственная, ради которой затея и
стоит, — из карточки недостижима.

## Доказательство

* `src/hooks/usePositionHistory.ts:70` — результат браузерного скана помечен тегом `"chain"`
  (комментарий над строкой различает «`scan` — скан lp-insight» и «`chain` — этот браузер», но
  значения `"scan"` в типе `HistorySource` нет: `src/lib/data/positionHistoryApi.ts:25`).
* `insight/sources/chainHistory.ts:28` — серверный скан сервиса тоже `name: "chain"`. Один тег —
  два сканера.
* `src/lib/data/historySource.ts:21–24` — `"chain"` → «by the history service»; ветка `else` →
  «in your browser». Комментарий там же объясняет, что сканы различать надо; код различить не может.
* `src/app/api/managers/[chainId]/[manager]/history/route.ts:136` отдаёт `source: "unsupported"`;
  `src/hooks/useHistorySource.ts:24` пробрасывает его в шапку; `page.tsx:139–143` печатает для него
  `historySourceShort` («on-chain») и подсказку из `else`.
* Живой ответ: `GET /api/managers/8453/0x…01/history` → `source: "unsupported"`.
* `src/lib/data/historySource.ts` — 0 % покрытия (`vitest --coverage`, 09-14).

## Корень

Тег `"chain"` перегружен: сервис ставит его на свой скан, браузер — на свой, а подпись написана в
предположении, что `"chain"` — только сервис. Для `"unsupported"` в шапке нет отдельной ветки, и он
проваливается в подпись про браузер.

## Что делать

1. Ввести значение `"browser"` в `HistorySource`; в `usePositionHistory.ts:70` помечать им скан
   браузера; `"chain"` оставить сервису.
2. `historySourceLabel("browser")` → «Read from chain logs in your browser — earlier history may be
   missing»; `historySourceShort("browser")` → «browser».
3. В шапке для `"unsupported"` либо не показывать пилюлю, либо подписать «Read straight from the
   contract» (то, что есть на самом деле: `lens`). Не оставлять проваливание в `else`.
4. Тест `historySource.test.ts`: по ожиданию на каждое значение, включая `"browser"` и `"unsupported"`.

## Как проверить

1. На менеджере с `source: "unsupported"` карточка позиции печатает «…in your browser…», шапка не
   говорит «в вашем браузере».
2. На chain 1 / 130 (`graph`) и 42161 (`oracle`) подписи не изменились.
3. `historySource.ts` в отчёте покрытия — не 0 %.

## Сделано 2026-09-16 (ветка `task/107-history-source-label`)

`DisplayedSource = HistorySource | "browser" | "unsupported"` в `historySource.ts`; `"browser"` ставит
`usePositionHistory` на скан браузера, `"chain"` остаётся сервису; `"unsupported"` подписан честно —
«No history service for this manager — showing what the contract reports now» / пилюля `contract`,
проваливания в `else` больше нет (`switch` исчерпывающий, TS не даст добавить значение без подписи).
`historySource.test.ts` — по ожиданию на каждое из шести значений, плюс «браузер ≠ сервис,
unsupported ≠ браузер»; покрытие файла 100 %.
