# task_335 — бейдж и ссылка PaidMCP на `/agents`

heal: ok — одна фраза со ссылкой и статическая `<img>` в уже существующем абзаце `src/app/(marketing)/agents/page.tsx` (+ необязательно одна строка в `sameAs`). Смарт-контракты, `/mcp`, `/mcp/directory`, логика оплаты, CSP, `next.config.mjs`, ключи, `package.json` и версии не затрагиваются.

Источник: seo-web-ops, 2027-01-01. Канал и бейдж в README ведёт growth-distribution отдельно, в этой задаче их нет.

## Симптом

Depilot с 2026-12-31 есть в каталоге PaidMCP (PR paidmcp/directory#135, `addedAt: 2026-12-30`): https://paidmcp.dev/mcp/depilot. Но ни сайт не ссылается на карточку, ни карточка не ссылается на сайт.

## Доказательство (2027-01-01, ~04:10 UTC, curl)

* Карточка: 200 без редиректов (одинаково для Googlebot и браузерного UA), `<meta name="robots" content="index, follow">`, `canonical` = `https://paidmcp.dev/mcp/depilot` (на саму себя), есть в `https://paidmcp.dev/sitemap.xml` (`lastmod 2026-12-30`), `robots.txt` = `Allow: /`.
* `https://depilot.work` на карточке выводится **только текстом** (`<span class="… font-mono …">`) и в JSON-сниппетах подключения. Ссылки `<a href>` на depilot.work нет. Из внешних ссылок есть только `https://github.com/depilot-work/depilot` (`rel="noopener noreferrer"`, без nofollow). В схеме `directory.json` нет поля homepage/website (`addedAt, author, chains, description, endpoint, github, id, listingType, name, payTo, tagline, tags, tools, trialSupported`), так что ссылку от каталога сейчас получить нельзя.
* Бейдж `https://paidmcp.dev/badge/depilot.svg?size=standard`: `image/svg+xml`, 10 862 B, `cache-control: public, max-age=14400`, без `set-cookie`. Внутри нет `<script>`, внешних ссылок, `<image>` и веб-шрифтов (текст нарисован контурами). Размер 239×40. Варианты: `compact` 173×20, `card` 273×60; темы `dark` (по умолчанию), `light`, `lime`, `outline`, `outline-dark`, `auto`.
* HTML, который предлагает каталог, **без `width`/`height`** (только `style="max-width:100%;height:auto"`), поэтому до загрузки картинка не занимает места и сдвигает вёрстку (CLS):
  `<a href="https://paidmcp.dev/mcp/depilot"><img src="https://paidmcp.dev/badge/depilot.svg?size=standard" alt="Listed on PaidMCP" style="max-width:100%;height:auto"></a>`
* На depilot.work CSP = только `frame-ancestors 'none'` (`next.config.mjs`), `img-src` не ограничен. Внешний SVG без правки CSP загрузится.

## Причина

Карточка новая, на сайте её ещё не упомянули. На `/agents` уже есть такой же абзац про MCP Registry и Glama (ссылки без `rel`, в той же вкладке).

## Что сделать

В `src/app/(marketing)/agents/page.tsx`:

1. Рядом с `GLAMA_URL` добавить константы:

```tsx
// PaidMCP listing of the hosted /mcp (paid create_manager over x402); the badge SVG is theirs, no JS, no cookies.
const PAIDMCP_URL = "https://paidmcp.dev/mcp/depilot";
const PAIDMCP_BADGE_URL = "https://paidmcp.dev/badge/depilot.svg?size=standard";
```

2. В абзаце «Listed in the official MCP Registry … Glama keeps an independent score …» (секция hosted `/mcp`, перед `{/* 1b — the read-only directory listing */}`) после ссылки на Glama, перед закрывающей точкой и `</p>`, дописать фразу, а бейдж поставить отдельным блоком сразу после `</p>`:

```tsx
          . Paid tools and their prices are listed on PaidMCP:{" "}
          <a href={PAIDMCP_URL} className="text-accent underline underline-offset-2">
            paidmcp.dev/mcp/depilot
          </a>
          .
        </p>
        <a href={PAIDMCP_URL} className="mt-2 inline-block" aria-label="Depilot on PaidMCP">
          {/* eslint-disable-next-line @next/next/no-img-element -- third-party SVG badge; fixed size, no CLS */}
          <img
            src={PAIDMCP_BADGE_URL}
            alt="Listed on PaidMCP"
            width={239}
            height={40}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="block h-10 w-auto max-w-full"
          />
        </a>
```

Правила разметки (почему так):

* `width`/`height` обязательны, без них будет CLS. `loading="lazy"` + `decoding="async"`: бейдж ниже первого экрана, на LCP и загрузку не влияет. `fetchpriority` и `preload` не ставить.
* `rel` не ставить (без `nofollow`/`sponsored`/`ugc`): листинг бесплатный, через PR, это редакционная ссылка, как у Glama и Claude directory в том же абзаце. `target="_blank"` тоже не ставить, чтобы было как у соседних ссылок.
* `referrerPolicy="no-referrer"` на `<img>`, чтобы при каждом показе бейджа PaidMCP не получал наш origin. На переходы по ссылке это не влияет.
* Никакого JS, скриптов и виджетов PaidMCP. `next/image` не использовать: это потребовало бы `images.remotePatterns` и прогнало бы SVG через оптимизатор.
* Тема по умолчанию (`dark`) подходит к сайту (`color-scheme: dark`). `theme=auto` не нужна.
* Только `/agents`. На главную, в футер и на `app.depilot.work` не ставить: сквозные ссылки из футера мало что дают и размывают ссылочный вес, а у app `noindex`.

3. Необязательно: в `src/components/seo/JsonLd.tsx` добавить `"https://paidmcp.dev/mcp/depilot"` в `organizationSchema().sameAs` рядом с `CLAUDE_DIRECTORY_URL`. Это тот же принцип, что в task_303.

CSP не трогать. Если позже появится полноценный CSP, в `img-src` нужно будет добавить `https://paidmcp.dev`.

## Проверка

* `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные (`glamaLink.test.ts` не должен сломаться).
* После выкатки: `curl -s https://depilot.work/agents | grep -o 'paidmcp.dev/[^"]*'` → ссылка на карточку и URL бейджа. В HTML у `<img>` есть `width="239" height="40" loading="lazy"`, у `<a>` нет `rel`.
* `node .seo-ops/psi.mjs --url https://depilot.work/agents --strategy mobile`: CLS 0, LCP-элемент не изменился. Базовый замер 2027-01-01 04:10Z (LH 13.9.0): score 99, LCP 1.1 s, CLS 0.000, TBT 141 ms, LCP-элемент = лид-абзац hosted MCP, CrUX нет.
* seo-web-ops: в GSC запросить повторную индексацию `/agents` (URL Inspection → Request indexing, только через UI). Через 2–3 дня проверить `gsc-probe --url https://depilot.work/agents`.
