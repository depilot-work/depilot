heal: tests-rewrite

# task_268 — `visual`: снимок `pool · advanced` через раз на 2 px короче бейзлайна

Находка дежурного: `qa-workspace/quality/findings/2026-11-16-visual-pool-advanced-flakes-2px-since-footer-rebaseline.md` (S3).

## Симптом

С 11-13 джоб `visual` на master красный 5 раз: #477, #480, #483, #488, #495 (последний пайплайн, `7fe5459`, меняет только
`src/lib/server/rpcLog.test.ts`; #494 на том же коде страниц зелёный). 4 из 5 — один снимок:

```
✘ [desktop] › e2e/visual.spec.ts:128:9 › pool · advanced
  Expected an image 1280px by 1661px, received 1280px by 1659px.          # #477, #483, #495
✘ [mobile]  › … › pool · advanced
  Expected an image 390px by 2112px, received 390px by 2110px. 10398 pixels (ratio 0.02)   # #480
```

Пятое (#488, `6d9248dd`) — `[WebServer] Failed to type check.` у webServer, это не про снимок (см. «Рядом»).
Каждый красный `visual` на master шлёт 🔴 в Envelop-WatchDog (`after_script`), за неделю 5 ложных.

Проверить:
`glab api "projects/envelop%2Fprotocol-v2%2Fstablelp-ui/jobs?scope[]=failed&per_page=50" | jq -r '.[] | "\(.created_at) \(.name) \(.pipeline.iid)"'`
и `glab api "projects/envelop%2Fprotocol-v2%2Fstablelp-ui/jobs/18041742979/trace" | grep -a 'Expected an image'`.

## Корень — гипотеза

Колебание всегда в одну сторону и ровно на 2 px. Значит, один элемент страницы пула в advanced-режиме рендерится в двух
состояниях. Падения начались сразу после `87f6e51` (11-12, #250, «Rebaseline the visual snapshots for the new footer»);
до этого последний красный `visual` на master был 10-22. Кандидаты, по убыванию подозрения:

1. Футер (`src/components/footer/RelayerFooter.tsx`, `TreasuryFooter.tsx`, данные `src/lib/data/relayer.ts`): данные
   приходят не из фикстуры (`e2e/fixtures/visual-api.json`), а из живого чтения, или успевают/не успевают прийти до
   снимка.
2. Живые серверные чтения страницы пула (StateView, task_191). Джоб `visual` передаёт контейнеру `MAINNET_RPC_URL` и
   другие `*_RPC_URL` (`.gitlab-ci.yml`, джоб `visual`), так что SSR может отрисовать то значение, то прочерк.

Почему колеблется только `pool`, а не все страницы с футером, не выяснено. Начать с диффа.

## Что делать

1. Скачать артефакты красного прогона и найти полосу:
   `glab api "projects/envelop%2Fprotocol-v2%2Fstablelp-ui/jobs/18041742979/artifacts" > /tmp/v495.zip`, распаковать,
   открыть `test-results/*pool*advanced*desktop*/*-diff.png` (и `-actual`/`-expected`). Первый сверху сдвинутый блок —
   виновник.
2. Сделать его состояние детерминированным в E2E-режиме (`NEXT_PUBLIC_E2E=1`): данные из фикстуры или серверный стаб.
   Если это значение, которое меняется законно, — замаскировать элемент в `e2e/visual.spec.ts` (как `[data-chart-plot]`),
   сохранив его размер.
3. Бейзлайн `pool-advanced-*.png` не перезаписывать, если причина не в нём. Если перезапись нужна, сделать её одной
   отдельной коммит-строкой с объяснением.
4. Код страницы менять только если элемент действительно меняет высоту у пользователя (например, текст vs прочерк в
   строке разной высоты) — тогда выровнять высоту обоих состояний.

## Как проверить

1. `npx playwright test -g "pool · advanced" --repeat-each=10` — 20/20 (desktop и mobile).
2. 15 прогонов `visual` на master подряд без падения `pool · advanced`.

## Рядом

`visual` #488 (`18030127672`) упал на `next build` внутри webServer: `[WebServer] Failed to type check.` без текста
ошибки, тот же коммит прошёл `tsc` в `test`. Не чинить в этой задаче; если повторится — отдельная.

## Решение (2026-12-08)

**Причина — гонка гидрации в `TokenIcon`, а не футер и не данные.** Локально в образе CI
(`mcr.microsoft.com/playwright:v1.61.1-noble`) `pool · advanced --repeat-each=15` дал 5 падений из 30, оба вьюпорта.
Диф начинается в шапке карточки пула: в эталоне на месте иконок монет `<img>` (его закрывает маска `img`), в падающем
снимке буквенная заглушка «US», на 2 px ниже.

Страница пула (и лендинг, витрина, страница стратегии) рендерит `<img>` иконки на сервере. Харнесс абортит
`token-icons.llamao.fi`. Если ошибка загрузки приходит раньше гидрации, событие `error` уходит до того, как React повесил
`onError`, — `broken` не ставится, остаётся битая картинка. Если позже — заглушка. Отсюда флейк. Тот же дефект у
пользователя: при 404 иконки до гидрации — пустой кружок вместо букв.

Исправление: `src/components/TokenIcon.tsx` — ref-колбэк на `<img>`: `complete && naturalWidth === 0` → `setBroken(true)`.
Теперь заглушка детерминирована. Эталоны 24 снимков (лендинг, landing-start(-results), strategies, strategy, pool ×
retail/advanced × desktop/mobile) были сняты в «битом» состоянии и перезаписаны — диф каждого только в иконках
(прямоугольник маски → буквенная заглушка) и сдвиге ниже на 2–21 px.
