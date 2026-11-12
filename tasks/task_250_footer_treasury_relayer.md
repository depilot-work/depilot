# task_250 — подвал на всех страницах: Treasury каждой сети и релейер с запасом газа

Владелец, 2026-11-12.

## Симптом

* Раздел «Protocol Treasury» есть только на главной (`src/components/TreasurySection.tsx`, `(marketing)/page.tsx`)
  и показывает только адрес **Ethereum** (`0x3352…F9Fe`). У каждой сети свой `FeeRedeemer`
  (`config/deployments.json`: 1 `0x3352…`, 8453 `0x21c2…`, 42161 `0x430D…`, 130 `0xc737…`, 1301 `0xA601…`) —
  комиссия протокола с Arbitrum уходит на адрес, которого на сайте нет.
* Комиссия копится не балансом контракта, а ERC-6909-claims в PoolManager (`FeeRedeemer.claimable(currency)`).
  Проверка 2026-11-12: прямой баланс всех пяти — 0; к выводу ≈ $2.65 (Arbitrum ≈ $2.58: 0.000617 ETH, 0.291
  USDC, 0.176 USD₮0, 1.243 ARB, 0.0965 UNI, 86 сат WBTC; Ethereum ≈ $0.04; Unichain ≈ $0.03; Base ≈ 0).

## Что сделать

1. Перенести Treasury из главной в общий подвал (все страницы): адрес `FeeRedeemer` каждой сети (статикой из
   `deployments.json`), ссылка на эксплорер, кнопка копирования. Сумма к выводу — по желанию владельца, из того
   же серверного снимка, что и релейер (ниже), не из браузера.
2. Рядом — релейер (task_249 этап 2): один адрес, баланс нативной монеты по Base/Arbitrum/Unichain и «≈N созданий
   типового менеджера». Подпись: «только нативный ETH на этих сетях; сверяйте адрес целиком» (address
   poisoning), кнопка копирования. Ненавязчиво.
3. Данные — insight `GET /v2/relayer` (снимок релейера раз в 60–120 с, `Cache-Control: public, s-maxage=120`),
   подвал — серверный компонент с `fetch(..., { next: { revalidate: 120 } })` по внутренней сети, таймаут ~1 с,
   при сбое «—». **Ноль RPC из браузера** (task_235). Проверить, что корневой layout не стал динамическим.

## Проверка

Юнит на компонент (данные есть / сбой / сеть без деплоя), visual-снимок подвала, `next build` — страницы
остаются статическими/ISR как были.

## Что сделано (2026-11-12, ветка `task/250-footer-treasury-relayer`)

* **Treasury — в общем подвале** (`src/components/footer/TreasuryFooter.tsx`, серверный, статика из
  `deployments.json`): «Protocol Treasury», строка «10% of the trading fees a Manager earns — never its
  principal — goes to the protocol Treasury, the FeeRedeemer contract of each network», и по сетям Ethereum /
  Unichain / Arbitrum / Base — сокращённый адрес `FeeRedeemer` ссылкой на эксплорер сети + копирование.
  Тестнет (1301) отсекается по флагу `testnet` из `config/chains.ts` (тем же, что в `lib/server/health.ts`);
  отдельной «прод/не прод» логики в приложении нет. Сеть без `feeRedeemer` — «—». Сумм к выводу нет.
  Якорь `id="treasury"` переехал на блок подвала: «Treasury» в плашке «Protocol fee» (HowItWorks) теперь
  ссылка на него. Других ссылок на `#treasury` в коде не было.
* **С главной убран** `TreasurySection` (файл удалён) — без дублирования.
* **Relayer** (`src/components/footer/RelayerFooter.tsx`, клиентский): полный адрес (именно полный — подпись
  просит сверять адрес целиком) + копирование; по Base / Arbitrum / Unichain — баланс (обрезка до 4 знаков,
  без округления вверх), «≈N manager creations», статус ok/low/empty/paused/unavailable цветом. Подпись
  «Gas for agents' manager creations. Native ETH only, on these networks — check the whole address».
  Пока ответа нет и при любом сбое — «—» в адресе и в каждой сети; сеть, которой нет в снимке, — «—».
* **Загрузка данных**, ноль RPC из браузера:
  `insight GET /v2/relayer` ← `lib/server/relayerSnapshot.ts` (`fetch` с `next: { revalidate: 120 }`,
  `AbortSignal.timeout(1000)`, `INSIGHT_URL` через `insightBase()`; 503/таймаут/сеть/мусор → null; в data cache
  Next кладёт только 200 — `patch-fetch.js`, `res.status === 200`) ← `GET /api/relayer` (route handler,
  `force-dynamic`; 200 c `public, max-age=60, s-maxage=120, stale-while-revalidate=300`, 503 c `max-age=30`;
  отдаёт **перепарсенный** снимок — `lib/data/relayer.ts:parseRelayerSnapshot`, а не тело insight) ←
  браузер: один same-origin `fetch("/api/relayer")` после гидрации (таймаут 5 с). Подвал живёт в корневом
  layout, который при клиентской навигации не перемонтируется, — один запрос на полную загрузку страницы.
* **Почему не серверный fetch прямо в подвале.** Подвал — в корневом `layout.tsx`; `fetch` с `revalidate:
  120` там превращает все статические страницы (`/`, `/agents`, `/app`, `/charts`, `/strategies`…) в ISR
  на 2 минуты, а `/` (5m) — в 2m, и сборка без доступа к insight запекала бы «—» во все страницы. `<Suspense>`
  без Cache Components (PPR) страницу всё равно не делит. Route handler + один клиентский запрос сохраняет
  типы рендера ровно как на master (ниже).

## Проверка

* `next build`, таблица маршрутов master (`origin/master` 554a9cf) против ветки — единственное отличие:
  ```
  11a12
  > ├ ƒ /api/relayer
  ```
  `/` ○ ISR 5m, `/agents` ○, `/app` ○, `/charts` ○, `/strategies` ○ 5m, `/strategies/[slug]` ●,
  `/sitemap.xml` ○ 5m, `/manager/*` и `/pool/*` ƒ — как были.
* Юнит: `src/lib/data/relayer.test.ts` (6: разбор, мусорные поля/статус/баланс, чужие сети, формат баланса),
  `src/lib/server/relayerSnapshot.test.ts` (4: данные есть + URL/`revalidate`/signal, 503, таймаут, обрыв
  и не-снимок), `src/app/api/relayer/route.test.ts` (2: 200 и 503 с заголовками),
  `src/components/footer/Footer.test.tsx` (7: четыре сети без тестнета и с эксплорерами, сеть без деплоя → «—»,
  все поля релейера, сеть без данных → «—», «—» без снимка, клиент ходит только в `/api/relayer`, 503, обрыв).
* `npm run lint` — чисто; `npm run typecheck` — чисто;
  `npm run coverage -- --testTimeout=20000` — 184 файла / 2502 теста зелёные, All files 95.68 % строк
  (relayer.ts 100 %). Прим.: в свежем worktree без `npm ci` в `mcp/` и `insight/` 18 файлов этих проектов
  падают на отсутствующих пакетах — к задаче не относится, после установки зелёные.
* Visual: на чистом master — 70/70 зелёные. С подвалом — 70/70 красные, все по размеру (подвал выше на
  ~190 px desktop / ~400 px mobile). Сравнение expected/actual по строкам: на всех экранах кроме главной
  первые расхождения — в зоне подвала либо пред-существующий дрейф в пределах допуска 1 %, который master
  пропускал (ширина замаскированной кнопки аккаунта в шапке, ссылка «Strategies» в нижнем меню, которой не было
  в старых бейзлайнах); на главной — ещё ссылка «Treasury» в плашке Protocol fee и снятая секция Treasury.
  Снимки просмотрены глазами (app, allocate mobile, главная desktop/mobile). Бейзлайны обновлены
  (`test:visual:update`), фикстура `GET /api/relayer` добавлена в `e2e/fixtures/visual-api.json`
  (детерминированный снимок: Base ok/42, Arbitrum low/4, Unichain empty/0); адреса и балансы — `.num`,
  маскируются как остальные числа. Повторный `npm run test:visual` на новых бейзлайнах — 70/70 зелёные.
* Не сделано / открыто: CF по умолчанию не кэширует JSON с `/api/*` без cache rule — `s-maxage=120` работает,
  только если правило есть (иначе нагрузку держит data cache Next, 120 с); `/v2/relayer` в insight делает
  параллельная задача — до её выкатки подвал на проде показывает «—» в блоке Relayer.
