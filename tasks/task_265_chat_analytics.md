# task_265 — аналитика чата в Hero и воронки новичка

**Запрос владельца (14.11).** GA-метки чата (хвост task_255).

**Что было.** Чат слал только события мастера (`start_open` via chat, `start_answer`, `start_result`,
`start_next`), а их параметры (`via`, `question`, `answer`, `who`, `strategy`) не были custom dimensions —
в отчётах GA4 их не разрезать. Сколько вопросов задают, сколько без ответа, сколько ждут — не видно.

**Сделано.**
- `chat_ask {intent, ms, via}` — на каждый вопрос: тип ответа (answer / wizard / unknown / off_topic /
  fallback), время до финала, подсказка или свой текст. Текст вопроса не уходит никогда.
- `chat_question {question}` — показан один из четырёх вопросов мастера в чате (раз на вопрос и набор ответов).
- `analytics/config.mjs`: события; custom dimensions `via`, `question`, `answer`, `who`, `strategy`, `intent`;
  `start_next` («Create a vault for it» по подобранной стратегии) — key event.

**Применить** (seo-web-ops): `node analytics/apply-ga4.mjs`, затем `node analytics/apply-gtm.mjs --publish`.
