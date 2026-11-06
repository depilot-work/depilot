# task_225 — страница стратегии и «Use this strategy» → создание менеджера (этап 2 Think Tank)

Этап 2 из 5 интеграции unisafe ↔ фабрика Envelop Think Tank. Этап 1 — витрина (task_223).

## Симптом

Пользователь видит стратегию на главной или в `/strategies`, но собрать под неё менеджера не может. Внизу
`/strategies` написано «picking a strategy straight from this page is coming next». Сейчас путь такой:
открыть `/app`, выбрать Volatile, найти тот же пул среди десятков (или ввести вручную) и не ошибиться
с fee и tick spacing. У стратегии нет своей страницы, на неё нельзя дать ссылку. Плитка на главной ведёт на
якорь в общей сетке.

## Что публикует фабрика

У каждой стратегии в `shelf.json` есть `links.manager_template`: это `manager.json`, формат
`think-tank.manager-template/1`. Проверено 06.11 на всех 7 стратегиях:

```json
{
  "schema": "think-tank.manager-template/1",
  "strategy": "think-tank/btc-volatility-range-3sigma", "binding": "wbtc-usdc-3000-ethereum", "version": "2.0.0",
  "chain_id": 1, "manager_type": "volatile", "oracle_type": 3001,
  "pools": [{ "role": "main", "label": "WBTC/USDC fee 3000 ts 60",
              "pool_key": { "currency0": "0x2260…", "currency1": "0xa0b8…", "fee": 3000, "tick_spacing": 60, "hooks": "0x0…0" },
              "allocation_share": 1.0, "pool_id": "0xb984…", "width_ticks": 1200 /* не у всех */ }],
  "range": "chosen on every placement; recenter moves it",
  "oracle": { "required": true, "why": "…" },
  "operator": { "required": true, "actions": ["recenter"], "note": "the operator cannot withdraw funds…" },
  "create": "https://unisafe.envelop.is/app?create=volatile"
}
```

- Сейчас все 7 стратегий — `volatile` / 3001, один пул без хука. Сети: 1, 42161, 8453, 130.
- Диапазон при создании не задаётся: у Volatile его нет в initData, он выбирается на каждом allocate.
  `width_ticks` — подсказка для этапа 3 (первый allocate), здесь только показываем.
- Оракул с v2.2 подключается при создании автоматически (task_057), отдельный шаг не нужен.
- Оператор нужен 4 стратегиям из 7 (`recenter`). Назначение оператора и автопилот — этапы 3–4.

## Что делать

1. **`/strategies/[slug]`** — серверная страница одной стратегии. `slug` — это `id` без префикса
   `think-tank/` (`btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum`). На странице: пул, сеть, тип,
   стадия, Fee APR, доходность против HODL, диапазон, метрики paper и бэктеста, плейбук, ссылка на
   карточку в каталоге. Своя metadata и canonical, страницы в sitemap. Неизвестный slug → 404.
2. **Шаблон менеджера на сервере** (`src/lib/data/thinkTankManager.ts`). Читаем `manager.json` по
   `links.manager_template` с тем же кешем 300 с и проверяем:
   - схема `think-tank.manager-template/1`;
   - `chain_id` и `manager_type` совпадают со `shelf.json`;
   - `oracle_type` соответствует типу (3000/3001);
   - пулов 1..MAX_POOLS, адреса валидны, `currency0 < currency1`, `hooks` нулевой (хуки = 3002,
     здесь не поддерживаем);
   - `pool_id` = keccak(PoolKey) и совпадает с `pools[].pool_id` из `shelf.json`;
   - сеть развёрнута, на ней есть Volatile.
   Любое расхождение → кнопки нет, на странице объяснено, почему. Неверный менеджер хуже, чем никакой.
3. **«Use this strategy»** на странице стратегии → `/app?strategy=<slug>`. Кнопки нет, если фабрика
   остановила paper-прогон (`verdict: stop`), если срок релиза (`expires_at`) истёк или шаблон не прошёл
   проверку.
4. **`/api/strategies/[slug]`** отдаёт проверенный шаблон в JSON. Источник правды — сервер: в URL
   не кладём ни pool key, ни сеть, поэтому подменённая ссылка не создаст менеджера на чужом пуле с
   подписью стратегии.
5. **`/app?strategy=<slug>`**: ManagersHub загружает шаблон.
   - Кошелёк не подключён → «Connect a wallet to create a manager for <стратегия>».
   - Кошелёк в другой сети → «This strategy runs on Ethereum» и кнопка переключения сети.
   - Сеть совпала → модалка открывается сама, предзаполненная:
     - тип Volatile (переключатель заблокирован);
     - имя из пары, не длиннее bytes32;
     - пулы стратегии выбраны и заблокированы, вкладок выбора нет;
     - плашка «Strategy: <название>»;
     - выход через «Start from scratch»: обычный мастер, выбор сбрасывается.
   - Шаг 3: строка «Strategy», про оператора — что нужен для recenter и назначается после создания.
     Шаг 4: что дальше — пополнить и разместить по плейбуку (allocate); `width_ticks`, если есть.
6. Плитки на главной и в `/strategies` ведут на страницу стратегии. Ссылка «coming next» внизу
   `/strategies` убрана.

## Не входит

- Первый allocate по плейбуку и привязка менеджера к стратегии — этап 3.
- Назначение оператора и `envelop/strategy.json` для агента — этап 4.
- Stable-шаблоны и пулы с хуками (3002) — фабрика их пока не выпускает. Парсер отклоняет их явно, а не
  подставляет Volatile.

## Проверка

- Юнит-тесты: разбор и проверка шаблона на 7 реальных фикстурах
  (`__fixtures__/think-tank-managers/`), включая отказы: чужая сеть, другой `pool_id`, хук, неизвестная
  схема, stable с 3001. Slug в обе стороны. Сборка `PoolCandidate` из шаблона.
- Под `NEXT_PUBLIC_E2E=1` шаблон берётся из фикстур.
- Визуальные снимки страницы стратегии (1440/390).
- Скриншоты: `tasks/task_225_*.png`.

## Сделано (06.11)

- `src/lib/strategyTemplate.ts`: разбор и проверка `manager.json`, slug, кандидаты для мастера, имя. Модуль
  чистый, его используют и сервер, и браузер. `src/lib/data/thinkTankManager.ts`: чтение шаблона (кеш 300 с, фикстуры
  под E2E). `/api/strategies/[slug]`: 200 `{ok, template | reason}`, 404 для неизвестного slug.
- `/strategies/[slug]`: ISR по первому запросу, metadata и canonical, в sitemap. Панель «Use this strategy»;
  на телефоне кнопка повторена в шапке карточки.
- `/app?strategy=<slug>`: плашка стратегии; кнопка «Switch to <сеть>», если кошелёк в другой сети. Мастер
  предзаполнен: тип зафиксирован («Not this strategy»), пул без «×», имя «<пара> Think Tank». На шаге 3 —
  строка Strategy и про оператора, на шаге 4 — что дальше по плейбуку. «Start from scratch instead» выключает
  стратегию. В аналитике `create_manager` появилось поле `strategy`.
- Плитки на главной и в Lite-сетке `/strategies` ведут на страницу стратегии. В Advanced под метриками
  ссылка «Open the strategy →».
- Все 7 живых шаблонов проходят проверку. Тесты: 19 новых, всего 2316 зелёных. Visual: 62/62, добавлены
  `strategy` и `app-strategy` (8 снимков), старые снимки не изменились.
- Скриншоты: `tasks/task_225_strategy_{1440,390}.png`, `task_225_app_strategy_step{1,2,3}.png`,
  `task_225_app_other_chain.png`. На step2 ещё старый текст плашки; в коде уже «It is fixed here».
