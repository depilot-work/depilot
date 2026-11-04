# task_223 — витрина стратегий Think Tank: 2–3 плитки на главной и страница `/strategies`

**Severity:** S3 (новая функция, ничего не сломано).
**Источник:** решение владельца 2026-11-04 — интеграция UniSafe с фабрикой стратегий Think Tank, этап 1 из 5.
**Область:** новый `src/lib/data/thinkTank.ts` (+ тест), новые компоненты `src/components/strategies/*`,
новая страница `src/app/(marketing)/strategies/page.tsx`, вставка на главной `src/app/(marketing)/page.tsx`
(над Hero), `src/app/sitemap.ts`, `src/lib/server/health.ts` (одна некритичная проверка), шапка/футер — ссылка.

## Зачем (весь замысел, чтобы этап 1 не закрыл дорогу следующим)

Think Tank — фабрика ИИ-агентов (репо `ai-solutions-pipelines/factory-lp-strategies`). Она ищет и проверяет
стратегии концентрированной ликвидности Uniswap v4: бэктест на отложенной истории net of costs, затем
**paper** — 30 дней живого бумажного прогона по реальным пулам. Прошедшие стратегии фабрика выпускает в
публичный каталог (репо `ai-solutions-pipelines/uniswapv4-lp-strategies`, сейчас его показывает дашборд
https://uniswapv4-lp-strategies-bff4ee.gitlab.io/). Фабрика не торгует и ключей не держит.

Цель интеграции: пользователь UniSafe выбирает доходную стратегию → создаёт менеджера под её пулы →
вносит средства → (по желанию) поручает своему локальному агенту исполнять её. Этапы:

1. **Витрина (эта задача)** — только чтение: плитки на главной, страница со всеми стратегиями.
2. Карточка `/strategies/[id]` + кнопка «Use this strategy» → `CreateManagerModal`, заполненный из
   `manager.json` стратегии (сеть, тип менеджера, пулы, оракул, ширина).
3. Первый вход по плейбуку стратегии (allocate по её правилам) и привязка менеджера к стратегии.
4. Автопилот: выдать локальному агенту `envelop/strategy.json` + `sha256` (это формат v1 из task_201 —
   фабрика уже экспортирует его), режим `propose` по умолчанию.
5. Сопровождение: факт менеджера против paper стратегии, уведомление о сроке жизни / архиве стратегии.

Отсюда требование к этапу 1: у каждой стратегии в данных есть **стабильный `id`** и ссылки на
`manager.json` / `strategy.json` — компоненты и модуль данных их уже несут, хотя этап 1 их не показывает.

## Архитектура (решено, не переизобретать)

- **Источник** — публичная лента фабрики `shelf.json` (схема `think-tank.shelf/1`, контракт ниже) в ветке
  `data` каталога. Читать по
  `https://gitlab.com/api/v4/projects/ai-solutions-pipelines%2Funiswapv4-lp-strategies/repository/files/shelf.json/raw?ref=data`
  (публичный проект, без токена; адрес — в `config/`, переопределяется env `THINK_TANK_SHELF_URL`).
  **Не** читать `snapshot.json`: это внутренний снимок дашборда фабрики (прогоны, расходы, здоровье),
  его форма меняется без предупреждения.
- **Только на сервере.** Модуль `src/lib/data/thinkTank.ts`: `fetch` с `next: { revalidate: 300 }`,
  проверка формы и `schema` (неизвестная мажорная версия — не показывать, а не падать), последний удачный
  ответ в памяти, признак свежести по `generated_at` (как у шлюза, task_198/219: старше 2 ч — данные
  показываем с пометкой, старше 24 ч — витрину прячем). Браузер в GitLab не ходит: ни CORS, ни лимитов
  API GitLab на пользователя, ни утечки IP.
- **Отрисовка** — React Server Components в группе `(marketing)`: настоящий HTML для поисковиков и
  ИИ, без `"use client"` у самой витрины (интерактив — фильтры — отдельным маленьким клиентским островом).
- **Дизайн свой**, в токенах UniSafe (`globals.css`, `tailwind.config.ts`, `components/charts/tokens.ts`,
  `tasks/design_handoff_unisafe_redesign/`). Дашборд фабрики — источник смысла полей, не макет. Без iframe.
- Новых зависимостей не нужно. Проверку формы — как принято в `src/lib/data` (если в корне нет `zod` —
  не тащить его ради одной ленты).

## Контракт `shelf.json` (`think-tank.shelf/1`)

Публикует фабрика каждые 5 мин рядом со `snapshot.json`. Пока фабрика её не выпустила — работать на
фикстуре `src/lib/data/__fixtures__/think-tank-shelf.json` по этой схеме (живые числа на 2026-11-04 —
в `snapshot.json` той же ветки, поле `queue[].domain`, фаза `paper`).

```jsonc
{
  "schema": "think-tank.shelf/1",
  "generated_at": "2026-11-04T10:30:00Z",
  "catalog_url": "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/",
  "strategies": [{
    "id": "think-tank/eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10", // стабилен между версиями
    "strategy": "think-tank/eth-usdc-fee500-wide-recenter", "binding": "eth-usdc-fee-500-ts-10",
    "version": "1.0.0",
    "title": "Wide range, recenter on exit",
    "summary": "Range −8% … +8% of the entry price · recenters on exit · no stop-loss", // одна строка
    "playbook": [{ "when": "At start", "do": "…" }],          // шаги «когда → что», английский
    "chain_id": 42161, "pair": "ETH/USDC", "fee": 500,
    "manager_type": "volatile",                               // stable | volatile
    "risk_class": "volatile",
    "pools": [{ "pool_id": "0x864a…", "label": "ETH/USDC fee 500 ts 10", "allocation_share": 1.0 }],
    "stage": { "name": "paper", "since": "2026-10-28T07:59:17Z", "days": 7.1, "horizon_days": 30 },
    "paper": {                                                // null, пока paper не начался
      "return_pct": 1.72, "hodl_return_pct": 1.90, "fees_pct": 0.33, "fee_apr_pct": 29.2,
      "il_pct": -0.36, "max_drawdown_pct": 1.51, "time_in_range_pct": 100.0, "rebalances": 0,
      "in_range": true, "price": 2327.88, "price_lower": 2028.44, "price_upper": 2480.0,
      "verdict": "hold", "updated_at": "2026-11-04T10:27:15Z"
    },
    "backtest": { "horizon": "30d", "return_pct": 2.87, "hodl_pct": 0.94, "beats_hodl_share": 1.0,
                  "worst_drawdown_pct": 2.66, "capital_usd": 10000, "holdout_days": 45 },
    "released_at": "2026-10-28T07:59:17Z", "expires_at": "2027-01-26T07:59:17Z",
    "links": {
      "card": "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/<…>.html",
      "manager_template": "<raw url manager.json>",          // этап 2
      "agent_strategy": "<raw url envelop/strategy.json>", "agent_strategy_sha256": "2d4a…"  // этап 4
    }
  }]
}
```

Все доходности — **net of costs** (газ, проскальзывание, выход), **без доли UniSafe**. Fee APR —
комиссии за дни paper в годовых; до 7-го дня paper фабрика помечает его как early (`stage.days < 7`).

## Что сделать

1. **Данные.** `thinkTank.ts`: `getShelf()` → `{ strategies, generatedAt, fresh: "ok"|"stale"|"hidden" }`,
   выбор для главной `pickFeatured(strategies, 3)`: только `stage.name ∈ {paper, small, full}`, у paper —
   `verdict ≠ "stop"`, сортировка — сначала дальше ступень, затем Fee APR paper (early — после
   не-early), затем `backtest.return_pct`. Меньше двух подходящих — блок на главной не рисовать.
2. **Плитка** `StrategyTile` (компактная, для главной и сетки): пара + сеть (`ChainIcon`, `TokenIcon`),
   название, `summary`, бейдж ступени (`Paper · day 7 of 30`), главная цифра — Fee APR paper (early —
   серым с пометкой, как на дашборде), вторично — return vs HODL; полоска «цена в коридоре диапазона»
   (`price_lower … price … price_upper`, вне диапазона — предупреждающий цвет). Max DD — только на странице.
3. **Главная.** Ряд из 2–3 плиток **над Hero** (`(marketing)/page.tsx`), заголовок ряда короткий
   (например «Strategies tested by Think Tank»), ссылка «All strategies →» на `/strategies`.
   H1/H2 Hero не трогать (SEO, см. комментарий в файле и task_053). Мобильная ширина — горизонтальная
   прокрутка плиток или столбец, без горизонтального скролла страницы.
4. **Страница `/strategies`.** Все стратегии сеткой плиток; фильтры: сеть, тип менеджера, ступень;
   под плиткой раскрывается плейбук и метрики (Max DD, time in range, rebalances, бэктест). Шапка страницы
   — что такое Think Tank и что значит paper, одна плашка-оговорка: «прошлая и бумажная доходность не
   гарантирует будущую; фабрика не управляет вашими средствами». Ссылка на карточку стратегии в каталоге
   (`links.card`) — до этапа 2 это единственная «подробнее». `metadata` (title/description/canonical),
   строка в `sitemap.ts`, ссылка в шапке и футере.
5. **Деградация.** `fresh = "stale"` — плитки с пометкой «data from N h ago»; `hidden` или ошибка — на
   главной блок не рисуется вовсе, на `/strategies` — понятная заглушка со ссылкой на каталог.
   В `/api/health` — проверка `think-tank:shelf`, **critical: false**, detail с возрастом данных.
6. **Тесты.** Vitest: разбор фикстуры, неизвестная мажорная схема, `pickFeatured` (порядок, early,
   отсев `stop`, меньше двух → пусто), свежесть по возрасту. Визуальные снимки Playwright главной и
   `/strategies` на фикстуре (данные не из сети, см. task_096).

## Готово, когда

- На главной над Hero — 2–3 плитки из фикстуры (или живой ленты, если фабрика уже выпустила
  `shelf.json`), `/strategies` показывает все с фильтрами; обе страницы отдаются сервером (HTML без JS
  содержит названия стратегий).
- Лента недоступна / старше 24 ч — главная выглядит как сейчас, `/strategies` — заглушка, `/api/health`
  не краснеет.
- `npm run lint && npm run typecheck && npm run test:run` и визуальные тесты зелёные; скриншоты главной
  (1440 и 390) и `/strategies` приложены в `tasks/`.

## Не делать в этой задаче

Кнопку «Use this strategy», создание менеджера, автопилот (этапы 2–4). Чтение `snapshot.json`.
Клиентский `fetch` к GitLab. Изменения в репозиториях фабрики и каталога — лента `shelf.json`
делается на стороне фабрики отдельно.

## Результат (2026-11-04)

Сделано на ветке `task/223-strategy-shelf`.

- **Данные** — `config/thinkTank.ts` (URL ленты, `THINK_TANK_SHELF_URL`, пороги 2 ч / 24 ч, revalidate 300),
  `src/lib/data/thinkTank.ts`: ручная проверка формы (zod в корне нет), мажор схемы ≠ 1 → лента не показывается,
  битая запись отбрасывается поштучно, дубли `id` — тоже; последний удачный ответ на `globalThis`;
  `getShelf()` → `{ strategies, generatedAt, fresh, ageHours, catalogUrl, error? }`; `pickFeatured` по правилам задачи.
  Поля этапов 2–4 (`id`, `links.manager_template`, `links.agent_strategy(+sha256)`, `pools`) разбираются и несутся.
- **Фикстура** `src/lib/data/__fixtures__/think-tank-shelf.json` — семь paper-стратегий фабрики на 2026-11-04
  (названия, summary, плейбуки, бэктест — из `snapshot.json`). **Paper-цифр в snapshot нет**, поэтому блоки `paper`
  иллюстративные (одна — `stop`, одна вне диапазона, шесть early); `pool_id` — заглушки (sha256 от id).
  Под `NEXT_PUBLIC_E2E=1` витрина читает фикстуру со штампом «сейчас» — визуальные снимки от сети не зависят.
- **UI** — `src/components/strategies/`: `StrategyTile` (RSC), `StrategyRangeBar`, `StrategyDetails` (нативный
  `<details>`: paper-метрики, бэктест, плейбук, ссылка на карточку каталога), `FeaturedStrategies` (ряд над Hero),
  `StrategyFilters` — единственный клиентский остров (сеть / тип менеджера / ступень; группа с одним значением не
  рисуется). Иконки пары — буквенные бейджи на сервере: в ленте нет адресов токенов для `TokenIcon`.
  Ряд над Hero — без h2/h3, чтобы не встать в outline раньше H1 (task_053). Вердикт `stop` на `/strategies`
  подписан «The factory has stopped this paper run», на главную не попадает.
- **Страница** `/strategies`: metadata + canonical, строка в `sitemap.ts`, ссылка в шапке маркетинга и в футере;
  `revalidate = 300` на обеих страницах (иначе ошибка fetch на сборке заморозила бы страницу до деплоя).
- **Деградация** — `hidden`/ошибка: главная как раньше, `/strategies` — заглушка со ссылкой на каталог;
  `stale`: «Data from N h ago» на плитках. `/api/health` → `think-tank:shelf`, `critical: false`; **404 — зелёная**
  (фабрика ещё не выпустила `shelf.json`, красная с первого дня только приучила бы игнорировать пробу),
  нечитаемая / чужая схема / старше 24 ч — красная некритичная (синтетика даст одно 🟡 в сутки).
- **Тесты** — `thinkTank.test.ts` (21), `strategyView.test.ts` (10), `health.test.ts` +4 и пересчёт `CHECK_COUNT`.
  Визуальные: новый маршрут `strategies`, перебейзлайн `landing-*` и `strategies-*` в CI-образе; остальные снимки
  не сдвинулись. Скриншоты: `tasks/task_223_landing_1440.png`, `task_223_landing_390.png`,
  `task_223_strategies_1440.png` (одна раскрыта), `task_223_strategies_390.png`.

**Важно для прода:** на 2026-11-04 `shelf.json` в ветке `data` каталога отдаёт 404 — в проде главная выглядит как
раньше, `/strategies` показывает заглушку, пока фабрика не начнёт публиковать ленту. Ничего переключать не нужно:
первая же удачная ревалидация (≤ 5 мин) покажет витрину.

### Поправка 2026-11-04 (вечер): источник — `catalog.json`, а не `shelf.json`

Первая версия ждала `shelf.json` из контракта выше — его фабрика **не публикует и не публиковала**. Публикует она
`https://uniswapv4-lp-strategies-bff4ee.gitlab.io/catalog.json` (GitLab Pages, пишет `site/build.py` каталога при
каждом коммите в `main`; фабрика коммитит туда каждую paper-проверку — примерно раз в час): `{ generated_at, releases[] }`,
запись — `think-tank.release/1` с живыми `paper.metrics`. Из него собран тот самый дашборд.

- `THINK_TANK_SHELF_URL` по умолчанию → `catalog.json`. `parseFeed` различает обе формы: `releases[]` → каталог,
  `schema: think-tank.shelf/*` → контракт (оставлен на случай, если фабрика его выпустит).
- Маппинг релиза: `id` = `envelop.id`; пара — символы токенов первого пула; Fee APR = `fees_pct × 365 / days`
  (как `fee_apr()` в `site/build.py`, early до 7-го дня); дни ступени — `paper.metrics.days`; горизонт —
  `paper.horizon_days` (у трёх стратегий он **7 дней**, не 30); бэктест — `evidence.expected_*`, отложенные дни =
  `history_days × test_share`; карточка — `<сайт>/<slug>.html`; `manager.json` и `envelop/strategy.json` — raw-ссылки
  `main` по `path`, sha256 — `envelop.sha256`. Архивные релизы и чужой мажор схемы на витрину не попадают.
  Доли окон «лучше HODL» и худшей просадки бэктеста в каталоге нет (они в `evidence/backtest.json`) — строки не рисуются.
- Фикстура `src/lib/data/__fixtures__/think-tank-catalog.json` — **реальный** `catalog.json` на 2026-11-04 11:53Z;
  по ней идут E2E-сборка, визуальные снимки и скриншоты. `think-tank-shelf.json` остался тестовым для контракта.
- В проде витрина появится сразу после деплоя: ряд над Hero сейчас — 156 % / 90 % / 66 % Fee APR (всё early).

### Шапка маркетинговых страниц

Кнопки **Strategies** (`/strategies`) и **AI Agents** (`/agents`) — обводка в токенах, иконка в акценте, текущая
страница подсвечена (`aria-current`, `MarketingNavLink` — маленький клиентский компонент из-за `usePathname`);
на телефоне только иконки (подпись — `aria-label`/`title`). Иконки `StrategyIcon`, `AgentIcon` — в `ui/Icon.tsx`.
Скриншот: `tasks/task_223_header_agents_1440.png`.

### Поправка 2 (04.11): компактная плитка, Lite/Advanced

- Везде в тексте — «Envelop Think Tank».
- Плитка Lite (главная и /strategies по умолчанию): логотипы токенов как в менеджерах (`TokenGlyphStack` → `TokenIcon`, CDN llamao, буквенный значок как запасной вариант; адреса токенов теперь берутся из `pools[].tokens` каталога), пара и комиссия, сеть и тип менеджера, название в одну строку с обрезкой, Fee APR, полоса диапазона. Все строки однострочные, а у полосы диапазона фиксированная высота, даже когда она пустая. Высота плиток одинаковая: 189 px на 1440 и на 390.
- На главной 4 плитки в ряд (`pickFeatured` n = 4).
- /strategies: переключатель Lite/Advanced — тот же `ModeSwitch` и тот же ключ `stablelp.uiMode`, что в приложении. В разметке есть оба вида, видимый выбирается через `group-data-[mode=…]/mode`. Advanced — прежняя полная карточка с «Playbook and metrics», три в ряд.
- Если фабрика остановила paper-прогон, в Lite это видно по подписи «Fee APR · paper run stopped» (danger); высота плитки при этом не меняется.
- Скриншоты: `task_223_landing_1440/390`, `task_223_strategies_1440/390` (Lite), `task_223_strategies_advanced_1440`.

### Поправка 3 (04.11, 14:10Z): источник — shelf.json

Фабрика опубликовала `shelf.json` (`think-tank.shelf/1`), и теперь он источник по умолчанию (`config/thinkTank.ts`). Сверил с живым `catalog.json`: те же 7 стратегий, совпадают Fee APR, дни, горизонты и ссылки. Новое — в бэктесте пришли доля окон «лучше HODL» и худшая просадка, теперь они показываются в деталях. Разбор `catalog.json` оставлен: через `THINK_TANK_SHELF_URL` можно вернуться к нему. Проба `think-tank:shelf` теперь краснеет на 404, как на любой другой сбой, но по-прежнему некритична. Фикстура харнесса — живой `shelf.json` (`think-tank-shelf-live.json`).

### Поправка 4 (04.11): early на главной — только как запасной вариант

Fee APR, пересчитанный в годовые из одного-двух дней paper, выглядит как обещание. Поэтому `pickFeatured` теперь работает так: если хотя бы две стратегии прошли 7-й день, ряд собирается только из них и ранними не добивается. Пока таких меньше двух, ряд по-прежнему собирается из ранних с пометкой early. Сейчас все 7 стратегий ранние, так что ряд не изменится, пока две из них не перейдут 7-й день. На /strategies показываются все стратегии.
