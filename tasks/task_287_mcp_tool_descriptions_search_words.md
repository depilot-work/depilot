# task_287 — слова, по которым ищут, в описаниях инструментов полного `/mcp`

Статус: сделано 2026-12-09 (по предложениям growth `proposals/2026-12-08-mcp-tool-descriptions.md` и
`-agent-texts.md`, решение владельца 2026-12-09).

## Симптом

Пробы видимости 2, 3, 4, 6 (growth/probes.md) нас не находят. Каталоги, индексирующие инструменты (Glama,
LobeHub, MCP Market), и агенты, выбирающие инструмент по описанию, ищут «Uniswap v4», «stablecoin», «APR»,
«rebalance», «x402».

## Доказательство (`tools/list` `https://unisafe.envelop.is/mcp`, 2026-12-09, 29 инструментов)

* «Uniswap v4» — 0 описаний, «stablecoin» — 0, «APR» — 1 (`rank_pools`).
* 9 описаний начинаются с «Free.»: каталоги часто показывают только первое предложение.
* `watch_terms` — кириллица «(Сторож)» в английском тексте.
* Описание в Registry (`insight/server.json`) — внутренние имена (Watcher, cloud executor), без слов поиска.

## Что сделано

* `list_managers`, `rank_pools`, `list_strategies`: «Uniswap v4», «stablecoin», «Fee APR of Uniswap v4 pools».
* `executor_terms`: «automated rebalancing».
* «Free.» перенесено в конец девяти описаний; «(Сторож)» убрано.
* `server.json` description: «Stablecoin & LP yield on Uniswap v4 for agents: pool APR ranking, strategies, executor
  via x402.» (96 символов); версия insight 0.9.0 → 0.9.1 (иначе Registry не примет новое описание).

Не тронуто: `/mcp/directory` (у его пяти инструментов свои описания в `insight/agent/directory.ts`; меняется
только строка версии в инструкциях), параметры инструментов, поведение.

## Проверка

* `tools/list` `/mcp` до/после: те же 29 имён, меняются только описания выше.
* `/mcp/directory`: `tools/list` байт-в-байт, в `initialize` отличается только версия.
* Registry показывает 0.9.1 с новым описанием после джобы `mcp-registry`.
* Пробы 2/4/6 — через неделю (growth).
