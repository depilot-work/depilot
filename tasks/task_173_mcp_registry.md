# task_173 — Hosted MCP в официальном MCP Registry (+ rate-limit как предусловие)

**Статус:** done (2026-10-14) · **Severity:** S3 ·
**Ветка:** `task/173-mcp-registry` ·
**Затрагивает:** `insight/registry-publish.sh` (новый), `.gitlab-ci.yml` (джоба `mcp-registry`, `INSIGHT_URL` в
`.env` деплоя), позже `public/.well-known/mcp-registry-auth`.

## Зачем

По плану «unisafe в поле зрения агентов» (14.10) hosted-сервер `https://unisafe.envelop.is/mcp` должен появиться в
registry.modelcontextprotocol.io как `is.envelop.unisafe/insight`. Оттуда записи берут каталоги, Glama это
подтвердила. Запись в `insight/server.json` уже есть (task_172).

## Решения (stack-advisor 14.10, сверено по коду реестра v1.8.1)

* Namespace — HTTP-аутентификация на `unisafe.envelop.is`, даёт ровно `is.envelop.unisafe/*`. Публичный ключ —
  строка `v=MCPv1; k=ed25519; p=<base64>` по `/.well-known/mcp-registry-auth`, приватный в hex лежит в
  masked CI-переменной `MCP_REGISTRY_KEY`.
* Опубликованная версия неизменяема. Любая правка `server.json` требует новой версии insight. Скрипт сверяет
  `server.json.version` с `insight/package.json`, пропускает уже опубликованную версию и не публикует, пока
  живой сайт отдаёт другой ключ, чем в репозитории.
* `mcp-publisher` v1.8.1 берётся из GitHub Release, `HOME` временный.

## Rate-limit (предусловие листинга)

* Правило Cloudflare: зона envelop.is, Pro, второй слот: `/mcp`+`/v2` на unisafe.envelop.is, 60 запросов за 60 с
  по IP и colo, block на 60 с.
* Pro не разрешает `ip.src` в выражении, и первая попытка с исключением IP прод-бокса получила
  `not entitled`. Вместо исключения роут истории приложения теперь ходит в insight по внутренней сети:
  `INSIGHT_URL=http://lp_insight_prod:8787` в `.env` деплоя. Раньше все пользователи шли через Cloudflare с
  одного IP и делили бы один лимит.

## Итог (2026-10-14)

* **Rate-limit.** Правило Cloudflare `6e07e75d4ef24ecd8cdcd4489c71055e` создано владельцем. Проверено: из 150
  параллельных POST к `/mcp` 114 получили 429 от Cloudflare (`retry-after: 60`), через 75 с снова 200. `/v2` под
  тем же лимитом; `/`, `/healthz`, `/api/health`, `/healthz/monitor` и история позиций не задеты. Описание и
  откат — в `DEPLOY.md`, шаг 3.
* **Ключ.** Владелец сгенерировал его скриптом: приватный hex лежит только в `MCP_REGISTRY_KEY` (masked +
  protected), публичный — в `public/.well-known/mcp-registry-auth` (`text/plain`, `no-cache`). Реестр читает файл
  без CF-challenge. Для ротации: удалить переменную, сгенерировать заново, поднять версию insight.
* **Публикация.** Первая попытка (pipeline 2947556465) упала: `apk add` в контейнере от uid раннера —
  «Unable to open log: Permission denied». Исправлено: контейнер запускается от root, checkout смонтирован
  read-only. Pipeline 2947679472 опубликовал `is.envelop.unisafe/insight@0.3.0`, статус `active`, remote
  `streamable-http https://unisafe.envelop.is/mcp`.
* **Сайт.** Ссылка на запись реестра есть на `/agents`, в `llms.txt`/`llms-full.txt` и в JSON-LD (`sameAs` у
  WebAPI); дата `/agents` в sitemap обновлена.
* **Грабля.** GitLab во время своего окна лимитов 14.10 (15–19 UTC) не создал пайплайн на пуш 74b7fdc. Пайплайн
  был запущен вручную (`POST /projects/:id/pipeline?ref=master`); у такого пайплайна `rules:changes` всегда
  истинны.
