# task_069 — Дека на GitLab Pages индексируема и дублирует лендинг без canonical

**Ветка:** `task/069-deck-canonical-noindex`
**Находка:** `qa-workspace/quality/findings/2026-08-17-deck-duplicates-the-landing-without-canonical.md`
**Severity:** S3 (домен E). Почему не S2 — в находке.

## Симптом

Коммит `4fb7531` «Publish the product deck on GitLab Pages» поднял второй публичный origin —
`https://stablelp-ui-4fbcf0.gitlab.io/` — с маркетинговой копией про тот же продукт, тем же
`<title>` бренда и той же лендинговой формулировкой.

У этого origin **нет** ни `<link rel="canonical">`, ни `<meta name="robots">`, ни `robots.txt`, ни
заголовка `X-Robots-Tag`. Для поисковика это полноценная, разрешённая к индексации копия нашего
лендинга на чужом домене — то есть заготовленная каннибализация брендового запроса.

## Доказательство

Снято 2026-08-17, перепроверено дважды.

    $ curl -sSI https://stablelp-ui-4fbcf0.gitlab.io/
    HTTP/2 200
    cache-control: max-age=600
    content-length: 335035
    last-modified: Tue, 11 Aug 2026 08:06:47 GMT
            ← заголовка X-Robots-Tag нет

    $ curl -s https://stablelp-ui-4fbcf0.gitlab.io/robots.txt
    HTTP 404        ← отсутствующий robots.txt означает «краулить всё»

    $ curl -s https://stablelp-ui-4fbcf0.gitlab.io/ | grep -c 'rel="canonical"\|name="robots"'
    0

В `<head>` деки при этом:

    <title>unisafe — NFT-owned liquidity on Uniswap v4</title>
    og:site_name  "unisafe"
    og:url        https://stablelp-ui-4fbcf0.gitlab.io/

и внутри страницы — лендинговая фраза `Keep your stablecoins safe`. Обратная ссылка на основной сайт
ровно одна: `href="https://unisafe.envelop.is"`.

Публикацию делает джоб `pages` в `.gitlab-ci.yml` (строки 253–281), срабатывающий на изменения
`deck/**` на `master`. Адрес подтверждается `deck/README.md:4`.

Для контраста — основной домен настроен правильно: `/` отдаёт `index, follow` + canonical
`https://unisafe.envelop.is`, `/app` и `/manager/…` — `noindex, follow`, `robots.txt` полный,
`sitemap.xml` валиден с единственным `<loc>` на главную, в GSC `verdict PASS / Submitted and
indexed`. Дека — единственная дыра в аккуратно закрытом периметре.

## Корень

Дека собирается своим генератором (`deck/src/build.mjs` из `deck/src/deck.template.html`) и живёт
вне Next.js — а значит вне всей SEO-машинерии приложения. Все директивы основного сайта заданы в
`src/app/layout.tsx` через `metadata`, и на шаблон деки они не распространяются физически.

Это не забывчивость автора, а следствие того, что новый выходной артефакт завели без пункта «а как
он выглядит для краулера»: `docs/seo-post-deploy.md` написан про маршруты приложения и второй origin
не покрывает.

## Что делать

В `deck/src/deck.template.html` в `<head>` добавить две строки:

    <link rel="canonical" href="https://unisafe.envelop.is">
    <meta name="robots" content="noindex, follow">

`noindex, follow` — ровно то, что стоит на `/app` и `/manager/…` основного сайта: страницу не
индексируем, но вес по ссылке на основной сайт передаём.

`canonical` **дополнительно** к `noindex`, а не вместо: если деку когда-нибудь решат сделать
индексируемой, canonical останется правильным указателем и снимать придётся только `noindex`.

**Обязательно про порядок действий:** после правки шаблона пересобрать (`node deck/src/build.mjs`) и
закоммитить получившийся `deck/site/index.html` вместе с шаблоном. Джоб `pages` сверяет
закоммиченный файл с шаблоном (`build.mjs --check`) и упадёт, если их разнести.

Отдельным пунктом, но в этой же ветке: дописать второй origin в `docs/seo-post-deploy.md`, чтобы
следующий такой артефакт проверяли до публикации, а не через неделю после.

## Как проверить, что починено

1. `curl -s https://stablelp-ui-4fbcf0.gitlab.io/ | grep -o 'rel="canonical"[^>]*'` → показывает
   `href="https://unisafe.envelop.is"`.
2. `curl -s https://stablelp-ui-4fbcf0.gitlab.io/ | grep -o '<meta name="robots"[^>]*>'` →
   `content="noindex, follow"`.
3. Джоб `pages` зелёный — то есть `deck/site/index.html` пересобран и закоммичен вместе с шаблоном.
4. Основной сайт не задет: `curl -s https://unisafe.envelop.is/ | grep -o '<meta name="robots"[^>]*>'`
   по-прежнему `index, follow`, а `curl -s https://unisafe.envelop.is/sitemap.xml` — прежний
   единственный `<loc>`.

## Оговорка о срочности

Прямо сейчас дека, судя по всему, ещё не проиндексирована: внешних ссылок на неё нет, показов у
основного сайта за неделю **0** (за всю историю property — 3 показа, все по главной). Это риск,
который срабатывает в момент первой публичной ссылки на деку, — то есть ровно тогда, когда она
понадобится по назначению. Две строки сейчас стоят дешевле, чем расклеивание переиндексации потом.

## Сделано 2026-09-16 (ветка `task/069-deck-canonical`)

`<head>` деки собирает не шаблон, а конверт в `deck/src/build.mjs` — обе строки добавлены туда
(`<link rel="canonical" href="https://unisafe.envelop.is">`, `<meta name="robots" content="noindex, follow">`),
`deck/site/index.html` пересобран и закоммичен вместе, `build.mjs --check` зелёный. В
`docs/seo-post-deploy.md` §3 — пункт «каждый другой origin с нашим контентом» с командой проверки.
Джоб `pages` выложит по мержу (rules: `deck/**`).

**Проверка:** `curl -s https://envelop.gitlab.io/protocol-v2/stablelp-ui/ | grep -E 'canonical|name="robots"'`.
