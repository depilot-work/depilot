# task_337 — остаток в «чужой» валюте (ETH↔WETH): перенос забирает его, allocate из двух частей

heal: no — планировщик переноса и тексты скила.

Источник: тот же запрос, что в task_336 (менеджер «Max USDC» на Base, 2027-01-02): после двух
переносов $2.51 WETH и $3.03 ETH оставались в idle. Контрактная сторона проверена в
uniswap-smart-wallet task_066 (`test/VolatileEthWethCrossUnit.t.sol`).

## Что выяснено

- `_boundOperatorSwap` считает и баланс менеджера, а не только освобождённое. Значит, bridge переноса
  может продать вместе с освобождённым WETH и тот WETH, что уже лежит в idle.
- Остаток без позиции переводится `allocate` из двух частей. Часть 0 в WETH/USDC: pre-swap WETH→USDC
  и небольшое внесение, потому что нулевое внесение отклоняется (`ZeroLiquidity`). Часть 1 в ETH/USDC:
  pre-swap USDC→ETH и внесение. Расчёт сводится в конце unlock. Инструмент `propose_allocate` такие
  части уже принимает, судьёй служит симуляция.

## Что сделано

- `planMove(…, { bridge: { pools, idle } })`: bridge продаёт `shade(freed) + idle` той валюты, которой
  destination не торгует. `idle*` в плане — только то, что осталось от освобождённого.
- MCP `propose_move` передаёт `cfg.managed[].idle`. `moveSupport` читается, если такой idle есть.
- Окно Move получает `idle` со страницы менеджера (`managedStables` + `idleBalances`).
- Скил 5.3.0: SKILL.md и errors.md — рецепт с `allocate` из двух частей; описание `propose_move`;
  CHANGELOG.

## Проверка

- `move.test.ts` (idle вместе с освобождённым; idle без освобождённого WETH), `mcp/write.test.ts`.
- Контракт: uniswap-smart-wallet task_066.

## Не сделано

- Отдельная кнопка или инструмент «перевести idle в другую единицу» для оператора. Пока это рецепт
  в скиле: для агента достаточно, для человека-владельца есть SwapIdle (withdrawTo со свапом).
