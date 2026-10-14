# task_171 — Счётчики вызовов hosted MCP (`/v2/usage`)

**Статус:** done · **Severity:** S3 (метрика) ·
**Ветка:** `task/171-insight-usage` ·
**Затрагивает:** `insight/usage.ts` (новый), `insight/usage.test.ts`, `insight/server.ts`, `insight/docker-compose.yaml`
(volume `lp_insight_data:/data`).

## Зачем

План «unisafe в поле зрения агентов» (14.10, после SEO-отчёта seo-web-ops) ставит метрикой «установки и
вызовы». У hosted `https://unisafe.envelop.is/mcp`, единственной поверхности без установки, не было счёта
ни клиентов, ни вызовов. Без него запись в MCP Registry (task_173) нечем мерить.

## Что сделано

* `POST /mcp` теперь читается до транспорта (лимит 1 МБ: больше — 413, битый JSON — 400 / -32700). Разобранное
  тело передаётся в `transport.handleRequest(req, res, body)`, это документированный третий аргумент SDK.
* `usage.record` по UTC-суткам считает:
  * `initialize` по `clientInfo.name@version`;
  * `tools/call` по имени;
  * `resources/read` по URI;
  * общее число сообщений.
* **Только агрегаты.** Без IP и без аргументов, потому что в аргументах адреса менеджеров. Строки
  нормализуются, в сутки на ведро держится не больше 200 имён, остальное идёт в `other`.
* `GET /v2/usage?days=N` (1–35, по умолчанию 14) отдаёт сутки, новые первыми.
* Хранение: `/data/insight-usage.json` на volume. Сброс раз в минуту и на SIGTERM, tmp+rename, хранится 35 суток.

## Проверка

* `insight/usage.test.ts`: 4 теста — разбор методов, аргументы не хранятся, ограничения, сутки и
  персистентность.
* Живой прогон локально: `initialize` от claude-code и `tools/call list_operators` видны в `/v2/usage`, тело
  1.1 МБ получает 413 и сервер жив, после SIGTERM файл записан.

## Дальше

Блок «Агенты» в weekly дежурного читает `/v2/usage` (qa-workspace `quality/checklists/growth.md`).
