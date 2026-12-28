# task_324 — Ссылки между depilot.work и app.depilot.work сделать абсолютными

Находка: `qa-workspace/quality/findings/2026-12-28-cross-host-links-are-still-relative.md` (S3).

## Симптом

* На `app.depilot.work` ссылки подвала «Stable & Volatile», «How it works», «Networks», «Fees & security», «FAQ» никуда не ведут: клик
  по FAQ даёт `https://app.depilot.work/#faq`, раздела на странице нет.
* На каждой загрузке лендинга, `/agents` и приложения в консоли: `Access to fetch at 'https://app.depilot.work/' (redirected from
  'https://depilot.work/app?_rsc=…') … blocked by CORS policy`. В приложении то же для `/terms`, `/strategies`, `/privacy`, `/agents`.

## Доказательство (код `origin/master` `8bdd1fa`, прод проверен headless-браузером 2026-12-28)

* `src/components/Footer.tsx:19-51` — все ссылки относительные. Подвал один на оба хоста (`src/app/layout.tsx:84`).
* `src/lib/hostRouting.ts:50-55` — на app-хосте `/` переписывается в `/app`, а `/agents`, `/strategies`, `/privacy`, `/terms` дают 308
  на `depilot.work`. `:57-63` — на сайте `/app`, `/manager/*`, `/pool/*` дают 308 на `app.depilot.work`.
* `src/components/AppPrefetch.tsx:26` — `router.prefetch("/app")` (task_178) на маркетинговых страницах. Предзагрузка идёт `fetch`-ем,
  308 уводит её на другой origin, CORS её отбивает.
* В приложении относительные `Link` на страницы сайта с предзагрузкой по умолчанию: `Footer.tsx`,
  `components/ManagersHub.tsx:120`, `components/manager/PositionCard.tsx:264`,
  `components/strategies/ManagerStrategyBanner.tsx:104,122,241`.

## Корень

`task_309`/`310` развели страницы по хостам на уровне `proxy.ts`, внутренние ссылки остались рассчитаны на один origin.

## Что делать

1. Подвал: ссылки на страницы и якоря сайта вести на `${SITE_URL}/…` (`SITE_URL` уже есть в `config/app.ts:20`), «App» — на `APP_URL`
   (`config/app.ts:23`). «Home» оставить `/`: на каждом хосте это его главная. `Footer` — серверный компонент корневого layout; хост
   через `headers()` не читать, иначе все страницы станут динамическими.
2. Ссылки приложения на `/strategies/*` и `/agents` (список выше) — через `SITE_URL`.
3. `AppPrefetch`: межхостовая предзагрузка не работает. Убрать компонент или заменить на `<link rel="preconnect" href={APP_URL}>`.
4. Ссылки лендинга на `/app` с `prefetch={false}` можно не трогать: клик работает через 308. Якоря `/#faq` в `HeroChat.tsx` верны, он
   рендерится только на сайте, и на них завязаны тесты.
5. `hostRouting.ts` не менять: редиректы нужны старым ссылкам.

## Как проверить

* Новый юнит: у пяти якорных ссылок `Footer` `href` начинается с `SITE_URL`.
* `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные; страницы сайта остались статическими (вывод `build`).
* Снимки `visual` не меняются: правятся только `href`.
* После выката: клик «FAQ» на `app.depilot.work` открывает `https://depilot.work/#faq`; в консоли `/`, `/agents` и приложения нет
  `blocked by CORS policy`.
