# task_169 — Недельный срез GA4 с разбивкой: чем отделить трафик команды от внешнего

**Статус:** open · **Severity:** S3 ·
**Ветка:** `task/169-ga4-weekly-breakdown` ·
**Находка:** `qa-workspace/quality/findings/2026-10-12-weekly-visits-threshold-fires-on-a-base-it-cannot-read.md` (weekly 2026-10-12)
**Затрагивает:** `.seo-ops/weekly.mjs` (новый файл; каталог gitignored), `.seo-ops/context.md`. Выполняет субагент
`seo-web-ops` или человек: основной цикл к ключу SA не допускается.

## Симптом

Weekly-чек-лист (`qa-workspace/quality/checklists/growth.md` §1) требует «неделю против предыдущей и разбивку по
источникам, странам, устройствам». Разбивку снять нечем. В 10-12 сессии упали с 75 до 33 (−56 %), сработал порог
«> 50 % → S2», но понять, чьи это сессии — команды (TH/GE) или внешние, — нельзя. Уже девять weekly пишут
«разбивки GA4 — не снято».

## Доказательство

* `.seo-ops/daily.mjs` (task_064) отдаёт `date × eventName` и дневной трафик, **без измерений**.
* `.seo-ops/report.mjs` даёт страну и source/medium, но за один диапазон из констант (`START = "2026-06-01"`,
  `END = "today"`), без флагов, без `deviceCategory`, без двух периодов.
* GA4 10-12 (`daily.mjs`): сессии 09-28…10-04 — 75, 10-05…10-11 — 33; `wallet_connect` 51 / 14; `create_manager`
  2 / 0, `deposit` 5 / 0. Неделя 09-21…09-27 — 49.

## Что делать

1. `.seo-ops/weekly.mjs` по образцу `daily.mjs` (тот же способ найти `sa-key.json`, тот же property):
   * аргумент `--week YYYY-MM-DD` (понедельник недели; по умолчанию — прошлая полная неделя), второй период —
     предыдущие 7 дней; оба в одном `runReport` через `dateRanges` ×2;
   * разрезы: `country`; `sessionDefaultChannelGroup` + `sessionSource`; `deviceCategory`. Метрики: `sessions`,
     `totalUsers`, `newUsers`, `screenPageViews`;
   * события воронки (`wallet_connect`, `create_manager`, `deposit`, `allocate`, `withdraw`, `swap_idle`) — `eventCount`
     по двум периодам, всего и **без стран команды**;
   * строка «внешний трафик» = всё минус страны из константы `TEAM_COUNTRIES = ["Thailand", "Georgia"]` (вынести в
     начало файла с комментарием; это эвристика, VPN её ломает — сказать прямо в выводе);
   * вывод — markdown-таблицы (как у `daily.mjs`) и `--json`.
2. `.seo-ops/context.md` — раздел «Недельный срез»: команда, что значит «внешний трафик», чем эвристика врёт.
3. Не делать: правку порогов в `qa-workspace` (решение человека), GA4 internal-traffic фильтр в Admin
   (отдельное решение: меняет данные задним числом не будет, но меняет будущие).

## Как проверить

1. `node .seo-ops/weekly.mjs --week 2026-10-05` — две недели, четыре разреза, строка «внешний трафик»; суммы `sessions`
   по разрезу `country` совпадают с `daily.mjs` за те же дни (33 и 75).
2. `node .seo-ops/weekly.mjs --week 2026-10-05 --json | jq '.ranges|length'` → 2.
3. Weekly дежурного 10-19 снимает разбивку, и в его «Не проверено» нет «разбивки GA4».
