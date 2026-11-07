# task_230 — агент исполняет стратегии Think Tank: `strategy add` и область действия по позициям (этап 4, mcp-lp 1.7.0)

Этап 4 интеграции unisafe ↔ Envelop Think Tank (этапы 1–3: task_223, 225–227, 229). Решение владельца 07.11:
«согласен, делай всё», mcp-lp 1.7.0 публиковать.

## Симптом

Фабрика публикует для каждой стратегии агентскую стратегию в нашем формате v1 (`links.agent_strategy`
+ `agent_strategy_sha256` в `shelf.json`). Проверено 07.11: все 7 загружаются `loadStrategy` mcp-lp 1.6.2,
sha256 по `hashStrategy` совпадают с витриной. Но:

1. поставить её агенту можно только вручную: скачать два файла, положить в каталог, вписать путь и хэш;
2. агент привязывает стратегию ко всему менеджеру (`autopilot.json → managers[].strategy`), а `appliesTo`
   у фабрики ограничивает только сеть. На менеджере владельца `0xd9c9…` (Arbitrum) 15 позиций в 15 пулах;
   стратегия ETH/USDC 0.05% стала бы вести их все. Владелец: стратегия связывается с позициями, а не с
   менеджером — пользователь вправе вести на том же менеджере другие позиции.

## Что делать

1. `envelop-mcp-lp strategy add think-tank/<slug>`:
   - читает витрину и отказывает, если фабрика остановила стратегию (`verdict: stop`), истёк релиз или
     нет агентской стратегии;
   - скачивает `strategy.json` и `STRATEGY.md`, отказывает при несовпадении sha256 с витриной;
   - грузит их так же, как `run` (формат, `requires`, тип менеджера, сеть), сверяет id;
   - проверяет `manager.json` теми же проверками, что приложение (`parseManagerTemplate`), — оттуда пулы;
   - ставит в `~/.config/envelop-mcp-lp/strategies/think-tank/<slug>/` (+ `source.json`: пулы, сеть,
     хэш, срок).
   С `--manager 0x… [--salts …] [--mode …]` дописывает запись менеджера в `autopilot.json` с
   закреплённым хэшем, не трогая остальное. `strategy list`. Во время `run` ничего не скачивается.
2. `managers[].scope = { pools, salts? }`: стратегия видит и трогает только эти позиции, остальные
   не наблюдаются и не трогаются. Без `scope` стратегия Think Tank берёт свои пулы из `source.json`;
   встроенная (`envelop/*`) — весь менеджер, как раньше. Recenter сохраняет salt (контракт
   `_positions[p.salt]`), поэтому список salt стабилен.
3. `get_brief` показывает `scope` и сколько позиций оставлено; суточная сводка тоже.
4. Скил 4.7.0 (`references/autopilot.md`, `/setup-autopilot`), README, CHANGELOG; mcp-lp 1.7.0, тег
   `mcp-v1.7.0`.

## Сделано (07.11)

- `mcp/thinkTank.ts` (установка, `bindManager`), `strategy.ts` (`think-tank/<slug>`, `source.json`,
  `userStrategiesDir`), `engine.config.ts` (`scope`), `engine.observe.ts` (`scopeFor`, `inScope`,
  фильтр), `engine.run.ts`/`engine.tools.ts`, `run.ts`/`server.ts` (команда `strategy`; отказ без стека).
- Тесты: `mcp/thinkTank.test.ts` (9: установка на реальных файлах фабрики, подмена файла, stop,
  неизвестный id, 503, старый пакет, `bindManager`, `scopeFor`/`inScope`), `engine.run.test.ts` (+3:
  recenter в области, позиция вне области не трогается, неверный `scope`).
- Живая проверка: `strategy add` по витрине для 3 стратегий (42161, 1, 130), бандл `node dist/server.mjs
  strategy …`; observe+decide только на чтение по `0xd9c9…`: в области 2 позиции ETH/USDC 0.05%,
  13 оставлены, обе в диапазоне → действий нет.
