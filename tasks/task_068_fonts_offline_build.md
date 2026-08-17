# task_068 — Сборка тянет шрифты из интернета, и один 404 у Google её останавливает

**Ветка:** `task/068-fonts-offline-build`
**Находка:** `qa-workspace/quality/findings/2026-08-17-visual-net-dies-on-a-build-time-font-fetch.md`
**Severity:** S3 (домен D). Почему не S2 — в находке.

## Симптом

Джоб `visual` в пайплайне **2750869568** — том самом, который выкатил на прод текущую ревизию
`377dd821`, — упал. Упал **не на диффе снимков**: сборка приложения внутри джоба вообще не
поднялась, потому что `next/font/google` не смог скачать `.woff2` с `fonts.gstatic.com` и Turbopack
превратил 404 в `Module not found`.

Пайплайн при этом показан как `success` (`allow_failure: true`), `deploy` отработал, прод уехал.
С 2026-08-11 14:27 пайплайнов на `master` не было вовсе — значит **последнее, что контур знает о
визуальном сьюте, это что он красный**, шестые сутки.

## Доказательство

Джоб `visual` = `15834179849`, пайплайн `2750869568`, коммит `377dd821`, 2026-08-11.

    $ glab api "projects/83757781/pipelines/2750869568/jobs?per_page=100" \
        | jq -r '.[] | "\(.id) \(.name) \(.status) allow_failure=\(.allow_failure)"'
    15834179851 deploy        success allow_failure=false
    15834179850 mcp-typecheck success allow_failure=false
    15834179849 visual        failed  allow_failure=true
    15834179848 test          success allow_failure=false

Из `glab api projects/83757781/jobs/15834179849/trace` — сначала шесть неудачных загрузок шрифта:

    [WebServer] Turbopack build encountered 6 warnings:
    [WebServer] [next]/internal/font/google/3347d517adb2ed7b-s.woff2
    [WebServer] Error while requesting resource
    [WebServer] Received response with status 404 when requesting
                https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYUjKPxTcwgknk-6nFg.woff2
    … (ещё пять таких же, все jetbrainsmono v24)

затем предупреждение превращается в остановленную сборку:

    [WebServer] > Build error occurred
    [WebServer] Error: Turbopack build failed with 18 errors:
    [WebServer] [next]/internal/font/google/jetbrains_mono_5f4be7c1.module.css:7:8
    [WebServer] Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'
    [WebServer] >  7 |   src: url(@vercel/turbopack-next/internal/font/google/font?{%22url%22:%22https://fonts.gs...
    …
    Error: Process from config.webServer was not able to start. Exit code: 1
    ERROR: Job failed: exit status 1

**Ни один снимок сравнён не был** — playwright не дождался `http://localhost:3210`.

**Это не отказ сети целиком.** В том же пайплайне, на том же shell-раннере, минутой раньше джоб
`test` выполнил `npm run build` (тот же `next build`, тот же `next/font/google`) и прошёл за 204 с.
То есть `fonts.gstatic.com` отдал 404 на конкретные URL в конкретный момент, а не был недоступен.

## Корень

`src/app/layout.tsx` подключает три семейства через `next/font/google` — Space Grotesk (display),
Hanken Grotesk (body), JetBrains Mono (data). `next/font/google` скачивает файлы **на этапе сборки**.

У Turbopack (сборщик Next 16 по умолчанию) недоставленный `.woff2` деградирует не в предупреждение,
а в `Module not found` по сгенерированному `@vercel/turbopack-next/internal/font/google/font` — один
404 у Google превращается в 18 ошибок и остановленную сборку.

Путь, по которому это бьёт по сьюту, — `playwright.config.ts:34-41`:

    webServer: {
      command: "npm run build:e2e && npm run start:e2e",
      …
    }

`build:e2e` (`package.json:24`) — это `next build`, то есть полная прод-сборка внутри контейнера
`mcr.microsoft.com/playwright:v1.61.1-noble`, с выходом в интернет и без кэша шрифтов.

Почему именно 404, а не 5xx или таймаут — снаружи не видно; вероятнее всего гонка в CDN Google при
смене ревизии семейства (`jetbrainsmono/v24`). И это не важно: важно, что **успех сборки зависит от
доступности внешнего хоста**.

Показательно, что решение уже есть **в этом же репозитории**: слайд-дека, добавленная на той же
неделе, шрифты вендорит — `deck/src/fonts/hanken-grotesk-latin.woff2`,
`jetbrains-mono-latin.woff2`, `space-grotesk-latin.woff2`. Приложение продолжает ходить в интернет.

## Почему это не только про визуальный сьют

Прод собирается на хосте (`docker compose up -d --build`), и Dockerfile выполняет тот же
`next build` с тем же `next/font/google`. Прилетевший 404 остановит сборку образа и уронит джоб
`deploy`. Катастрофы не будет — старый контейнер продолжит работать, `restart: always`, — но деплой
упадёт с диагностикой, которая выглядит как «что-то со шрифтами», а не как «gstatic моргнул». Это
ровно тот класс отказа, ради которого `npm run build` вообще добавили в CI.

Плюс дедлайн, о котором никто не помнит: `allow_failure: true` объявлен в `.gitlab-ci.yml` как
«deliberate two-week probation» с 2026-08-10, то есть примерно до **2026-08-24**. Тот, кто придёт
его снимать, обнаружит красный сьют и почти наверняка решит, что виноваты снимки.

## Что делать

Убрать сеть из пути сборки: перевести три семейства на `next/font/local` с `.woff2` в репозитории
(`src/app/fonts/`), ровно как уже сделано в `deck/`.

Практически:

1. положить шесть файлов (три семейства, латиница; для display и body нужны используемые веса —
   сейчас `Space_Grotesk` объявлен с `weight: ["500","600","700"]`);
2. в `src/app/layout.tsx` заменить импорты `next/font/google` на `next/font/local`, сохранив те же
   имена CSS-переменных (`--font-display`, и далее по файлу) — иначе поедет вся вёрстка;
3. `display: "swap"` и `subsets` перенести один в один, чтобы поведение загрузки не изменилось.

Чего делать **не** надо:

* **поднимать `allow_failure` в блокирующий режим, пока сьют падает по этой причине** — это
  заблокирует деплой на чужом 404;
* **ретраить джоб как «флап»** — ретрай маскирует зависимость, но не убирает её, и следующий отказ
  случится в `deploy`, где ретрай стоит дороже;
* **заодно править бейзлайны.** Пока сборка не поднимается, о состоянии снимков **ничего не
  известно** — сравнения не было ни разу с 08-11. Ре-бейзлайн вслепую — это как раз то, чем убивают
  визуальный сьют, и это уже было: 30 из 44 бейзлайнов успели устареть до `task_059` именно так.

## Как проверить, что починено

1. Собрать **без сети** — то же, что делает CI, но с отрезанным интернетом:

       docker run --rm --network none -u "$(id -u):$(id -g)" -e HOME=/tmp \
         -v "$PWD":/app -w /app node:20-alpine sh -c "npm run build"

   Ожидание: сборка проходит. **До** починки она обязана падать на `next/font/google` — прогнать
   этот же контроль до правки, чтобы убедиться, что проверка вообще что-то ловит.
2. `grep -rn "next/font/google" src/` → пусто.
3. Прогнать `visual` на ветке. Джоб обязан **дойти до сравнения снимков** (строка вида
   `N passed / M failed`), а не умереть на `Process from config.webServer was not able to start`.
   Сколько снимков разойдётся — вопрос отдельный и в эту задачу не входит; если разойдутся, завести
   на это отдельную задачу с приложенными диффами из артефакта `test-results/`.
4. Визуально сверить рендер: `next/font/local` не должен изменить метрики шрифта. Если снимки
   поедут — значит подложены не те начертания или не те веса, и это надо чинить, а не
   ре-бейзлайнить.

## Порядок относительно других задач

Делать **до** `task_067` (бамп Next 16.2.10 → 16.3.1). Причина: пока сьют не поднимается, проверить,
что минорная Next не сдвинула вёрстку, нечем.
