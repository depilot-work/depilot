# task_217 — insight: список менеджеров по адресу владельца (`list_managers`, `GET /v2/managers/{owner}`)

**Источник:** вопрос владельца 2026-10-27: «Как можно получить список всех менеджеров, которыми я (EOA) владею?
Проверь api unisafe & oracle».

## Симптом

У агента, подключённого только к серверному MCP (`envelop-lp-insight`, `https://unisafe.envelop.is/mcp`), нет пути
от адреса кошелька к его менеджерам. Все инструменты insight (`get_position_history`, `list_operators`, `rank_pools`,
`suggest_move`, `get_prices`) принимают `manager`, то есть адрес надо знать заранее. Локальный `envelop-mcp-lp` тоже
не ищет по владельцу, его менеджеры берутся из белого списка конфига. Человек, который спрашивает агента «какие у меня
менеджеры», получает просьбу назвать адреса.

## Доказательство (2026-10-27, владелец `0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2`)

* `GET https://unisafe.envelop.is/api/managers?owner=…` отвечает `source: "oracle"` и 4 менеджерами: 1 volatile
  `0x66607df8…5991`, 1 stable `0x8330c4bf…77d0`, 130 volatile `0x7ea5c83e…6c9a`, 42161 volatile `0xd9c9b719…7de8`.
  Это маршрут фронта, он не документирован для агентов и не входит в MCP.
* `GET https://api.envelop.is/v2/managers/{owner}?page=1&size=100` (оракул Envelop, публичный, без ключа) отвечает
  19 строками: те же 4 LP-менеджера (`oracle_type` 3000/3001) и 15 `WNFTV2Envelop721` (2002), которые к unisafe
  отношения не имеют. Владелец в ответе текущий: менеджеры, отправленные на `0xdEaD`, числятся за `0xdEaD`.

## Причина

Discovery по владельцу живёт только во фронте (`src/app/api/managers/route.ts` → `src/lib/data/envelopOracle.ts`).
В insight его не переносили.

## Что делать

1. В insight добавить MCP-инструмент `list_managers` (`owner`) и REST `GET /v2/managers/{owner}` на одной функции.
   Маршрут отличается от `/v2/managers/{chainId}/{manager}/…` числом сегментов.
2. Данные брать через тот же `fetchOwnedManagers`: пагинация, фильтр по `productFromOracleType`, дедуп. Так агент и
   фронт видят одно и то же.
3. В каждой строке: `chainId`, `manager`, `product`, `implementation`, `createdBlock` и ссылка
   `https://unisafe.envelop.is/manager/{chainId}/{manager}`.
4. Если оракул недоступен, отвечать ошибкой, а не пустым списком. Пустой список означает «менеджеров нет», и путать
   эти два ответа нельзя (то же правило, что в `api/managers`). Скан логов фабрик по всем сетям в insight не
   переносить: это сотни `eth_getLogs` на запрос с публичного сервера.
5. Документация: `references/tools.md` (вопрос «какие менеджеры у этого кошелька?» и строка таблицы), инструкции
   сервера `insight/skill.ts`, `SKILL.md` description. Версии: insight 0.6.0 (новый инструмент), скил 4.6.5.

## Как проверить

1. Юнит-тест маршрута и инструмента на подменённом `fetch`:
   * строки 2002 отброшены;
   * ошибка оракула даёт ошибку, а не `[]`;
   * адрес не-EOA формата даёт 400.
2. `cd insight && npm run typecheck && npm run build`, `cd mcp && npm run check:skill`, полный CI `test`.
3. После выкладки:
   * `curl https://unisafe.envelop.is/v2/managers/0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2` возвращает те же
     4 менеджера, что `/api/managers?owner=`;
   * MCP `tools/list` на `https://unisafe.envelop.is/mcp` показывает `list_managers`, `tools/call` возвращает 4 строки;
   * MCP Registry показывает insight 0.6.0 isLatest.

## Сделано (2026-10-27)

* `insight/service/owners.ts` → `listOwnedManagers`, тест `owners.test.ts`. MCP-инструмент `list_managers` и
  `GET /v2/managers/{owner}` в `insight/server.ts`. insight 0.6.0, скил 4.6.5: `tools.md`, `SKILL.md`, инструкции
  сервера.
* Локально (`node insight/dist/server.mjs`, живой оракул): REST и `tools/call` дают 4 менеджера владельца, те же, что
  `/api/managers?owner=`; `tools/list` содержит `list_managers`.
* lint, typecheck, coverage (2177), mcp typecheck/selftest/check:skill/build, insight typecheck/build, audit-gate —
  зелёные.
