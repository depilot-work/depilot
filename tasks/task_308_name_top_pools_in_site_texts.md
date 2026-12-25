# task_308 — назвать `top_pools` на `/agents`, в `llms.txt` и `llms-full.txt`

heal: ok — только тексты сайта. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, деньги, ключи, `package.json`, номера версий,
скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-25 16:00), `qa-workspace/growth/proposals/2026-12-17-rank-pools-without-manager.md`.
Продолжение task_307: инструмент выкачен, тексты о нём не знают.

## Симптом

Агент или поисковик, который читает наши страницы, не узнаёт, что у нас есть рейтинг пулов Uniswap v4 без менеджера. Страница `/agents` описывает
рейтинг только по пулам уже созданного менеджера.

## Доказательство (2026-12-25, 16:00 UTC)

* `tools/list` на `https://unisafe.envelop.is/mcp`: 31 инструмент, `top_pools` есть (коммит 0867cfa4). Вызовы без менеджера отвечают на сетях
  1, 130, 8453, 42161.
* `https://unisafe.envelop.is/agents`: `rank_pools` в HTML есть, `top_pools` — 0 вхождений.
* `llms.txt` и `llms-full.txt`: только «which of its pools pays best», то есть пулы менеджера; `top_pools` нет.
* Проба «best Uniswap v4 pool APR API for agents» не находит нас с 2026-12-08.

## Причина

task_307 намеренно меняла только `insight/`. Таблица `TOOLS` в `src/app/(marketing)/agents/page.tsx` и тексты llms ведутся вручную.

## Что сделать

1. `src/app/(marketing)/agents/page.tsx`, массив `TOOLS`: строка перед `rank_pools`:
   `["top_pools", "The best-paying hookless Uniswap v4 pools of a chain by fee APR over the last 24 hours — no manager needed."]`
2. Там же, абзац раздела «Give your agent a URL»: добавить к перечню, что сервер показывает пулы сети с лучшим APR за 24 часа ещё до создания
   менеджера. Одна короткая часть фразы, остальной текст не менять.
3. `public/llms.txt`:
   * пункт 1 раздела «AI agents» — добавить: `ranks a chain's hookless Uniswap v4 pools by fee APR over the last 24 hours with no manager needed (top_pools)`;
   * строка «Hosted MCP server» в «Links» — вместо `pool ranking` написать `pool APR ranking with or without a manager`.
4. Источник `llms-full.txt` — то же дополнение в абзаце про hosted MCP server.
5. APR везде — комиссии пула за прошлые 24 часа в годовом выражении. Не обещать доходность позиции.

**Не трогать:** `title`, `description` и H1 страницы `/agents`; `DIRECTORY_TOOL_LINES` и раздел read-only листинга (там ровно 5 инструментов);
текст Registry, версию insight и `references/tools.md` скила — они идут с выпуском по task_299.

## Проверка

* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные.
* Если у `/agents` есть visual-снимок, он изменится на одну строку таблицы и часть фразы: обновить только его.
* После выкатки: `top_pools` есть в HTML `/agents`, в `llms.txt` и в `llms-full.txt`; таблица read-only листинга — те же 5 строк.
