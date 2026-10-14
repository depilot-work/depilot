# task_173 — Hosted MCP в официальном MCP Registry (+ rate-limit как предусловие)

**Статус:** in progress · **Severity:** S3 ·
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

## Осталось

1. Выложить `INSIGHT_URL` и проверить, что история позиций отвечает. После этого владелец записывает правило
   (команда через `!`) и проверяет: 429 на серии, остальные пути не задеты.
2. `envelop-devops`: сгенерировать ключ ed25519, приватный hex положить в `MCP_REGISTRY_KEY` (masked/protected),
   публичную строку закоммитить в `public/.well-known/mcp-registry-auth`. Проверить, что CF отдаёт её
   User-Agent'у `mcp-registry/1.0` без challenge.
3. Мерж — CI публикует, затем проверка: `curl 'https://registry.modelcontextprotocol.io/v0/servers?search=unisafe'`.
