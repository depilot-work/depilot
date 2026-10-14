# task_172 — Сайт для агентов: карточка MCP-сервера, sitemap, команда локального сервера

**Статус:** done · **Severity:** S3 ·
**Ветка:** `task/172-agent-discovery-site` ·
**Затрагивает:** `insight/server.json` (новый), `scripts/gen-agent-dist.mjs`, `next.config.mjs`, `.gitignore`,
`src/app/sitemap.ts`, `public/llms.txt`, `public/llms-full.txt`, версия insight 0.2.0 → 0.3.0.

## Зачем

План «unisafe в поле зрения агентов» (14.10). Hosted MCP не описан ни одним машиночитаемым файлом.
Sitemap ставит `lastmod` = время запроса, поэтому Google ему не доверяет (SEO-отчёт 14.10). Для Codex/Cursor в
`llms-full.txt` сказано «register the server separately», но не сказано как.

## Что сделано

* `insight/server.json` — запись в формате официального MCP Registry (схема 2025-12-11): `is.envelop.unisafe/insight`,
  только `remotes` (streamable-http `https://unisafe.envelop.is/mcp`), description ≤ 100 символов. Это источник
  и для реестра (task_173), и для сайта.
* `gen-agent-dist.mjs` копирует его в `/.well-known/mcp/server.json` и `/.well-known/mcp.json` (сгенерировано и
  в gitignore) и падает, если в файле нет `name`/`remotes` или description длиннее 100 символов.
  Заголовки: `max-age=300`, CORS `*`.
* Sitemap: реальные даты изменения контента (константа `CONTENT_UPDATED` — менять в том же коммите, что и
  страницу), добавлены `/llms.txt` и `/llms-full.txt`.
* `llms.txt` и `llms-full.txt`: для Codex/Cursor/прочих указана рабочая команда локального сервера через scoped
  GitLab-registry: `npx -y --@envelop:registry=…/packages/npm/ @envelop/mcp-lp`. Проверено из чистого каталога:
  пакет скачался, `initialize` ответил.
* Версия insight 0.3.0: в ней появились счётчики task_171. Это же версия записи в реестре.

## Проверка

`next build` и `next start`: `/.well-known/mcp.json` и `/.well-known/mcp/server.json` отдают 200 JSON с нужными
заголовками, в sitemap четыре URL с датами контента. lint и typecheck чистые.
