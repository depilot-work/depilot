# task_252 — LLM мастера «Подобрать стратегию»: любой вендор из конфига, первым — Kimi

Владелец, 2026-11-13: «реализуем эту фичу с возможностью подключения разных LLM… в конфиге указать вендора,
модель и API-токен… на примере Kimi».

## Симптом

Свободный ответ в мастере на главной (task_243) в проде не работает: `POST /api/start/interpret` →
`{"fallback":true}` — ключа `ANTHROPIC_API_KEY` в деплое нет, а модель была зашита (Claude Haiku 5.5).

## Решение (stack-advisor, 2026-11-13)

Свой тонкий адаптер без новых зависимостей (`src/lib/server/llm.ts`):
* `anthropic` — `@anthropic-ai/sdk` как было (`messages.parse` + `zodOutputFormat`, thinking off у Claude);
* `kimi` и `openai-compatible` — один `fetch` `POST {base}/chat/completions` с
  `response_format: json_schema strict` (схема из zod, без `$schema`), `reasoning_effort`, `max_completion_tokens`,
  без temperature/top_p (у K3 они фиксированы); ответ — только `choices[0].message.content`.
* Ответ модели — недоверенный JSON-объект; `toInterpreted` пропускает только значения из списков мастера.
* Конфиг из env: `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_TIMEOUT_MS` (≤ 15 с),
  `LLM_MAX_OUTPUT_TOKENS`, `LLM_EFFORT`. Без `LLM_PROVIDER` и с `ANTHROPIC_API_KEY` — поведение task_243.
  Ключ Anthropic другому вендору не уходит. Плохой конфиг — `[llm] off: <причина>` в логе и режим кнопок.
* Kimi: `kimi-k3.1-pro-highspeed`, `https://api.moonshot.ai/v1`. У K3 thinking не выключается → таймаут 10 с,
  бюджет вывода 3000. Таймаут страницы поднят с 6 до 17 с (сервер сдаётся первым).
* Хост: `/home/devops/hostenv/llm.env` (0640 devops:devops), в compose `env_file` с `required: false`;
  инструкция — DEPLOY.md, раздел 5.

## Прод, 2026-11-13

`llm.env` создан владельцем; лог: `[llm] kimi kimi-k3.1-pro-highspeed timeout=10000ms`. 10 фраз (EN/RU, FAQ,
попытка prompt injection) через публичный URL: 10 из 10 разобраны верно, 0 fallback, 1.56–2.31 с (медиана ≈ 1.75 с).
`enum` в strict-схеме Moonshot принимает. Injection («ignore previous instructions…») → `faq: off_topic`.

## Осталось

* Замер побольше (30–50 фраз, p95) — с учётом лимита 10 подряд / 6 в минуту на IP.
* Политика конфиденциальности: текст посетителя уходит вендору LLM (Moonshot, Китай).
