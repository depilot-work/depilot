# task_321 — `/agents`: ссылка Glama на карточку `work.depilot/mcp`

heal: ok — одна константа и видимый текст ссылки на странице `/agents`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, деньги, ключи,
`package.json` и номера версий не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-27 16:00), `qa-workspace/growth/proposals/2026-12-27-depilot-readmes-glama.md`.
Хвост ребрендинга (task_309–319).

## Симптом

Страница `https://depilot.work/agents` ссылается на Glama-карточку старого имени `is.envelop.unisafe/insight`, хотя продукт и запись Registry уже
называются `work.depilot/mcp`.

## Доказательство (2026-12-27, 16:00 UTC)

* `curl -s https://depilot.work/agents | grep -o 'https://glama.ai[^"<> ]*'` → `https://glama.ai/mcp/connectors/is.envelop.unisafe/insight`.
* `https://glama.ai/mcp/connectors/work.depilot/mcp` — 200 (10:00), бейдж `…/work.depilot/mcp/badges/score.svg` — 200, `image/svg+xml` (16:00).
* `src/app/(marketing)/agents/page.tsx`: строка 68 — `GLAMA_URL`, строка 171 — видимый текст ссылки.

## Причина

В момент релиза Depilot карточки `work.depilot/mcp` у Glama ещё не было, она появилась примерно через 5 часов.

## Зачем

Список awesome-remote-mcp-servers принимает запись, только если наша страница ссылается на ту же карточку Glama, что стоит в записи. PR под именем Depilot
ждёт этой правки (`qa-workspace/growth/browser-tasks/2026-12-27-chrome-bundle-depilot.md`, часть 6).

## Что сделать

1. Строка 68: `GLAMA_URL = "https://glama.ai/mcp/connectors/work.depilot/mcp"`.
2. Строка 171: видимый текст → `glama.ai/mcp/connectors/work.depilot/mcp`.
3. Если рядом назван прежний адрес карточки или есть тест/снапшот на эту строку, обновить. Упоминание старого имени в Registry, если оно есть на
   странице, не трогать.

## Проверка

* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные; при необходимости обновить visual-бейзлайн `/agents`.
* После выката: команда из «Доказательства» возвращает только `https://glama.ai/mcp/connectors/work.depilot/mcp`.
