# task_231 — привязка позиций к стратегии в браузере и «Run it with an agent» (этап 4, UI)

Этап 4 интеграции Think Tank, часть приложения; часть агента — task_230 (mcp-lp 1.7.0). Решение владельца
07.11: стратегия связывается с позициями, а не с менеджером; при ручном исполнении через dApp связь
храним в localStorage, агент хранит её у себя (`autopilot.json → managers[].scope`).

## Симптом

После task_227/229 стратегия живёт только в ссылке (`?strategy=`). Открыл менеджер без неё — плашки нет,
и не видно, какие позиции открыты по стратегии. Отдать стратегию агенту из приложения нельзя.

## Что делать

1. `src/lib/strategyBinding.ts`: запись `(chainId, manager, poolId, salt) → strategy (slug), title,
   version, at` в `localStorage["unisafe.strategyBindings.v1"]`. Одна позиция — одна стратегия, новая
   побеждает; битое и чужое хранилище читается как пустое. Тот же набор полей, что у агента, —
   чтобы потом перенести в общий реестр. Recenter сохраняет salt.
2. Allocate по стратегии: после подтверждённой транзакции легам в пулах стратегии пишется привязка
   (open-new и top-up).
3. Страница менеджера без `?strategy` показывает привязанную стратегию (ссылка главнее). На плашке
   «Following it: N positions…», на карточке позиции — бейдж «Strategy» (ссылка на страницу стратегии).
   × на плашке убирает и параметр, и привязки этой стратегии на этом менеджере.
4. «Run it with an agent» (раскрывается в плашке): одна команда
   `npx -y --@envelop:registry=… @envelop/mcp-lp strategy add think-tank/<slug> --manager <addr>
   [--salts …] --mode propose` с кнопкой копирования; про режим propose, про оператора (нужен только
   стратегиям с recenter, ссылка на Operators), ссылка на /agents.

## Сделано (07.11)

- `strategyBinding.ts`, `strategyAgent.ts`, `useStrategyBindings` (useSyncExternalStore, между вкладками),
  `useManagerStrategy` (origin link|bound, salts), `ManagerStrategyBanner` (× + AgentHandOff),
  `VolatileAllocate` (запись после подтверждения), `PositionCard` (бейдж), страница портфеля.
- Тесты: `src/lib/strategyBinding.test.ts` (4).
- Живая проверка на `0xd9c9…` (42161) с привязкой реальной позиции `0x2b01c858…`: плашка без параметра,
  один бейдж на карточке, команда с `--salts`, бейдж ширины в Allocate без параметра, × очищает
  хранилище.
- Скриншоты: `tasks/task_231_banner_bound{,_390}.png`, `task_231_position_chip.png`.
