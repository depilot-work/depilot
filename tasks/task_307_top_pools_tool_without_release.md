# task_307 — hosted MCP: инструмент `top_pools` без выпуска версии

heal: ok — новый инструмент только для чтения в полном `/mcp`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, деньги,
ключи, `package.json` и `insight/server.json` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-25 10:00), `qa-workspace/growth/proposals/2026-12-17-rank-pools-without-manager.md`.
Это исполнимая половина `task_299` (решение «делать» — 2026-12-23). В `task_299` нет строки `heal:`, поэтому лекарь её не берёт, а её п.6
требует нового номера версии. Выпуск версии и текст Registry остаются в `task_299`.

## Симптом

Агент, у которого ещё нет менеджера, не может узнать у нас, какие пулы Uniswap v4 сколько приносят: `rank_pools` требует `manager`.

## Доказательство (2026-12-25, 10:00 UTC)

* `tools/list` на `https://unisafe.envelop.is/mcp`: 30 инструментов, `top_pools` нет; у `rank_pools` обязательны `chainId` и `manager`.
* Проба «best Uniswap v4 pool APR API for agents» не находит нас с 2026-12-08.
* Данные у нас есть: `GET https://unisafe.envelop.is/api/pools/8453` отдаёт пулы без хуков с `aprPct`, `tvlUsd`, `source`, `dataAt`. Это
  внутренний маршрут сайта (`/api/` закрыт в `robots.txt`), агентам он не описан.

## Причина

Рейтинг в `insight/service/strategy.ts` намеренно строится только по пулам менеджера. Отдельного чтения «пулы сети» в MCP нет.

## Что сделать

1. Функция в `insight/service/`, например `topPools.ts`, поверх `fetchGatewayPools(chainId, { stableOnly, minTvlUsd })` из
   `src/lib/data/exploreGateway.ts`. Она уже отбрасывает пулы с хуками и сверяет PoolKey с poolId. Источник передавать зависимостью, чтобы
   тесты шли без сети. Новых источников данных не добавлять.
2. Инструмент `top_pools(chainId, kind: "stable" | "volatile", pair?, limit?)`:
   * `chainId` — 1, 130, 8453, 42161;
   * `stable` — `stableOnly: true`; `volatile` — остальные пулы, то есть без пар стейбл/стейбл;
   * `pair` — два символа или адреса в любом порядке;
   * `limit` — по умолчанию 10, максимум 50.
3. Сортировка по APR за 24 часа, пулы без APR — не в рейтинге. Нужен порог TVL, чтобы наверх не попадали пустые пулы; порог вернуть в ответе.
4. В ответе: poolId, PoolKey, символы, TVL, APR, `source`, время данных и пометка устаревания. Пустой результат и отказ источника — с причиной.
   Ждать источник не дольше, чем `rank_pools` (`RANK_PRICES_TIMEOUT_MS`), и кэшировать ответ на сеть, чтобы вызовы агентов не множили
   запросы к Uniswap.
5. Оговорка в ответе: APR — комиссии пула за прошлые 24 часа в годовом выражении, а не прогноз и не доходность позиции. Наличие пула в списке не
   значит, что у его токенов есть ценовой фид для операций оператора.
6. `next`: `list_strategies`, затем `quote_create_manager` или `prepare_create_manager`.
7. Описание на английском, со словами «Uniswap v4», «pool», «APR», «liquidity», «no manager needed». Все три пометки: `readOnlyHint: true`,
   `destructiveHint: false`, `openWorldHint: true`.

**Не трогать:** `DIRECTORY_TOOLS` и `DIRECTORY_FACES` в `insight/agent/directory.ts` (иначе повторная модерация Anthropic и OpenAI), номера
версий, поведение `rank_pools` и `suggest_move`.

## Проверка

* Тесты: ответ без менеджера для четырёх сетей; `stable` и `volatile` не пересекаются; `pair` не зависит от порядка; пустой ответ и отказ
  источника содержат причину; устаревшие данные помечены.
* `insight/agent/directory.test.ts` зелёный без правок: на `/mcp/directory` те же 5 инструментов.
* После выкатки: `tools/list` на `/mcp` содержит `top_pools`, вызов `{chainId: 8453, kind: "stable"}` возвращает пулы с временем данных.
* Через неделю агент продвижения сверяет вызовы `top_pools` в `/v2/usage`.
