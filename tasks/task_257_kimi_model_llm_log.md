# task_257 — Kimi: модель kimi-k3.1-pro вместо -highspeed; строка в лог на каждый вызов LLM

**Симптом (14.11 ~06:00 UTC).** Чат в Hero и мастер отвечают `{"fallback":true}` на любой вопрос ровно по
таймауту (12/15 с). В логах контейнера — ничего: вызовы LLM не логировались.

**Доказательство (envelop-devops, замер с prod-web 06:30 UTC).** `kimi-k3.1-pro-highspeed`: без ответа 25–60 с,
затем `429 engine_overloaded_error`. `kimi-k3.1-pro` на том же ключе: 2.7–3.4 с; stream + strict json_schema
работает, ключи в порядке схемы (`intent`, потом `answer`), первый content ≈4.4 с. Сеть и баланс в норме.

**Сделано.** Пресет kimi → `kimi-k3.1-pro` (llm.env модель не задаёт, менять хост не нужно); openai-compatible
путь пишет `[llm] <model> <schema> <ok|timeout|aborted|http_NNN|finish_X|error> <ms>ms` — без текста и ключа.

**Дальше.** Вторая модель при 429/таймауте (каскад), если перегрузки повторятся.
