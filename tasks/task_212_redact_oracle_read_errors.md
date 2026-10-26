# task_212 — ключ RPC в журнале автопилота и в `get_brief` при ошибке чтения оракула

**Статус:** сделано (26.10), mcp-lp 1.6.2.

Находка: `qa-workspace` `quality/findings/2026-10-26-rpc-key-in-the-autopilot-journal-on-an-oracle-read-error.md`
(S3, weekly 2026-10-26).

## Симптом и доказательство

`mcp/engine.observe.ts:121–122` (`a495025`): `blocked: \`oracle read failed: ${(e as Error).message.slice(0, 120)}\``
без `redactUrls`. Ошибка viem начинается `HTTP request failed.\n\nURL: <url>` — ключ провайдера в пути попадает в
`fired[].detail` → `journal.jsonl` → `get_brief`/`get_journal` → транскрипт модели. Воспроизведено с viem репозитория
на мёртвом URL `http://127.0.0.1:9/v2/SECRETKEY…`. Соседние пути редактируют (`engine.run.ts:240`, `:285`);
`json.ts` редактирует только `fail()`.

## Что сделать

1. `engine.observe.ts:122`: `redactUrls((e as Error).message).slice(0, 120)`.
2. Пройти все `e.message`/`String(e)` в `mcp/engine.*.ts` и `mcp/autopilot*.ts`, которые уходят в журнал, заметки
   Telegram или `ok()`-результаты, и обернуть так же (поиск: `.message` в этих файлах).
3. Защита на выходе: `appendHeld`/`append` журнала и формирование `get_brief`/`get_journal` прогоняют строковые поля через
   `redactUrls` — чтобы следующий пропуск не стал утечкой.

## Как проверить

1. Тест: фейковый `reader.oracleReference` бросает `Error("HTTP request failed.\n\nURL: https://arb.example/v2/SECRET123\nRequest body: {}")`
   → `fired[].detail`, запись журнала и JSON `get_brief` не содержат `SECRET123`.
2. Тест на защиту журнала: событие с URL-ключом в `reason` пишется уже отредактированным.

## Что сделано (26.10, mcp-lp 1.6.2)

Сверено с `origin/master` `80d2267` — подтверждено: `engine.observe.ts` писал `e.message.slice(0, 120)`
без редакции; ещё два места без неё — заметка `api`-мозга (`engine.brain.ts`) и `get_budget`
(`engine.tools.ts`, ошибка стратегии — URL там не бывает, обёрнуто для порядка).

- У источника: `engine.observe.ts`, `engine.brain.ts`, `engine.tools.ts` — `redactUrls`.
- Защита на выходе: `redactDeep` (`json.ts`) — все строки события в `EngineStore.appendHeld`; события и
  заметки прохода в `runPass` до `onlyChanges` (значит и `state.journaled`) и до Telegram; результаты
  `get_brief`, `list_candidates`, `get_journal` (последний редактирует и старые строки журнала).
- Тесты: `json.test.ts` (`redactDeep`), `engine.test.ts` (событие с ключом в журнал пишется
  отредактированным), `engine.run.test.ts` (ошибка чтения оракула с `…/v2/SECRETKEY` — ни в журнале, ни
  в `state.json`, ни в заметках), `engine.tools.test.ts` (ни в `get_brief`, ни в `get_journal`).
