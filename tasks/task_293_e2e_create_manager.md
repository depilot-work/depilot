# task_293 — e2e: создание Volatile-менеджера из настоящего MetaMask на форке Arbitrum

Статус: в работе с 2026-12-15, ветка `task/293-e2e-create-manager`.

## Зачем

Сценарии с подписью из браузера (создание менеджера, депозит, вывод) покрыты только модульными
тестами хуков с моками wagmi/viem. Визуальный набор (`e2e/visual.spec.ts`) работает с mock-кошельком
(`NEXT_PUBLIC_E2E=1`) и транзакций не подписывает. Единственный сквозной тест с настоящей фабрикой —
`insight/relayer/fork.test.ts` — серверный, без UI. Ни один тест не проходит путь
«Connect → мастер → Deploy → подтверждение в кошельке → результат» так, как его проходит человек.

## Что сделано

**Тест** `e2e/wallet/create-manager.spec.js` (чистый JS, схема как в one-page-v0):
Connect → MetaMask разрешает подключение, приложение на Arbitrum → Create manager → тип Volatile,
имя `E2E manager` → поле Owner (режим Advanced) показывает адрес кошелька → пулы
`ETH/USDC 0.05%` и `ETH/USD₮0 0.05%` (USDT на Arbitrum называется USD₮0) появляются в Selected →
Deploy → кнопка «Confirm in wallet…» → подтверждение транзакции в MetaMask → «Manager deployed»,
адрес менеджера, ссылка на транзакцию.

**Page Object'ы** `e2e/wallet/pages/` — по классу на визуальный элемент: `AppHeader`, `ManagersPage`,
`CreateManagerDialog`, `PoolSelector`, `SelectedPoolsList`, `ManagerDeployedPopup`, `MetaMaskPopup`
(подтверждения в кошельке). Тестовые данные (имя, пулы) — `e2e/wallet/fixtures/managerData.js`.

**HTTP-моки** `e2e/wallet/mocks/httpMocks.js` — Playwright перехватывает `/api/pools/42161` и
`/api/tokens/42161` и отдаёт снимки данных Uniswap (12 пулов Arbitrum и их токены), чтобы тест не
зависел от доступности и выдачи Uniswap. RPC идёт в форк без моков.

**Инфраструктура** `e2e/wallet/fixtures/walletTest.js` — worker-фикстура: форк Arbitrum (anvil через
`@coinbase/onchaintestkit`), браузер с MetaMask 12.8.1, импорт тестовой мнемоники, выбор сети.
Конфиг — `playwright.wallet.config.js`, отдельно от визуального: `webServer` поднимает `next dev` с
`ARBITRUM_RPC_URL` на форк и пустым `ARBITRUM_RPC_URL_FALLBACK`.

**Приложение:** `data-testid` в мастере (`create-manager-dialog`, `manager-name-input`, `owner-input`,
`pool-candidate` и `selected-pool` с `data-pair`/`data-fee`, `deploy-manager`, `manager-deployed`,
`deployed-manager-address` с `data-address`); у мастера появились `role="dialog"`, `aria-modal` и
`aria-labelledby`, как у `StartWizard`. Визуально ничего не меняется.

## Найдено по ходу

1. **onchaintestkit не выбирает сеть в MetaMask.** `HomePage.switchNetwork` в 1.2.1 — заглушка (только
   `console.log`). Кошелёк оставался на Ethereum Mainnet, и приложение работало с настоящим mainnet:
   в мастере были пулы Ethereum. Исправлено хелпером `fixtures/metamaskNetwork.js` (выбор сети через
   UI MetaMask); тест дополнительно проверяет, что приложение на Arbitrum.
2. **Приложение читает цепь через свой прокси**, а не через кошелёк: без `ARBITRUM_RPC_URL` на форк
   транзакция из MetaMask не видна приложению, экран успеха не наступает.
3. **Hardfork `shanghai`, не `cancun`:** anvil 1.8 на форке Arbitrum под cancun отвечает на `eth_call`
   «Excess blob gas not set» (так же в `insight/relayer/fork.test.ts`).
4. `next dev` генерирует в корне неотслеживаемый `AGENTS.md` (Next 16) — не часть задачи.

## Проверено

- `npm run test:e2e:headless-host` — 1 passed (1.3 мин); в логе anvil транзакция создания на форке.
- `npm run lint`, `npm run typecheck`, тесты `CreateManagerModal`/`SelectedPools` — зелёные.
- `npx playwright test --list` — визуальный набор по-прежнему 70 тестов, `e2e/wallet` в него не попадает.

## Не сделано

- Тест не в CI: нужен MetaMask, xvfb, anvil и RPC Arbitrum на раннере — отдельное решение.
- Визуальный набор (`test:visual:ci`) не перегонялся: обёртка мастера не меняет пиксели, но
  подтверждение — прогоном в CI.
