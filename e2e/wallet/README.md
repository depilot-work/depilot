# E2E с настоящим MetaMask (task_293)

Браузер с расширением MetaMask, кошелёк из тестовой мнемоники, транзакции на локальном форке Arbitrum
(anvil). В отличие от визуального набора (`e2e/visual.spec.ts`, mock-кошелёк), здесь подключение и
подпись настоящие.

```
e2e/wallet/
  config/walletConfig.js     сеть, порт форка, мнемоника, адрес кошелька
  fixtures/walletTest.js     общий test: форк + MetaMask один раз на воркер
  fixtures/metamaskNetwork.js выбор сети в MetaMask (в onchaintestkit 1.2.1 это заглушка)
  fixtures/metamaskSettings.js выключает автопоиск токенов (иначе форк минуту качает их балансы)
  fixtures/*Data.js          тестовые данные spec'ов (имена, пулы)
  fixtures/uniswap*.json     снимки ответов API с данными Uniswap (пулы, токены, цены)
  mocks/httpMocks.js         page.route: /api/pools, /api/pool, /api/tokens, /api/prices — из снимков
  pages/                     Page Object'ы — по классу на визуальный элемент
  utils/ticks.js             перевод цены в тики пула
  *.spec.js                  тесты
```

## Требования

- Node 24 (`nvm use 24`), `npm ci`.
- `anvil` (Foundry) в PATH.
- RPC Arbitrum для форка: `ARBITRUM_RPC_URL` в `.env` или отдельный `E2E_FORK_URL`.
- Chromium для Playwright: `npx playwright install chromium`.
- MetaMask 12.8.1, распакованный в `e2e/.cache/metamask-extension/metamask-12.8.1/` (каталог в `.gitignore`):

  ```bash
  mkdir -p e2e/.cache/metamask-extension && cd e2e/.cache/metamask-extension
  wget https://github.com/MetaMask/metamask-extension/releases/download/v12.8.1/metamask-chrome-12.8.1.zip
  unzip metamask-chrome-12.8.1.zip -d metamask-12.8.1
  ```

## Запуск

```bash
npm run test:e2e                 # есть дисплей
npm run test:e2e:headless-host   # сервер без дисплея — под xvfb-run
npx playwright show-report playwright-report/wallet
```

Приложение поднимает сам Playwright (`webServer`): `next dev` на :3220 с `ARBITRUM_RPC_URL`, указывающим
на форк (:18645). Порты меняются через `E2E_APP_PORT` / `E2E_FORK_PORT`. Свой dev-сервер запускать не
нужно, а `next dev` в этом же каталоге, запущенный раньше, помешает (Next держит блокировку `.next`).

## Новый тест

```js
import { test, expect } from './fixtures/walletTest.js'
import { ManagersPage } from './pages/index.js'
```

Page Object нового экрана — отдельный класс в `pages/` и строка в `pages/index.js`. Подтверждения в
MetaMask — через `MetaMaskPopup` (`approveConnection`, `approveTransaction`), а не `handleAction` в тесте.
Тестовые данные — в `fixtures/<что-то>Data.js`, не в spec'е.

## HTTP-моки

Списки пулов и токенов сервер приложения берёт у Uniswap (Data API / subgraph, tokens.uniswap.org).
Браузер их запросы не видит, поэтому Playwright (`page.route`, общий `beforeEach` в `walletTest.js`)
перехватывает запросы браузера к `/api/pools/42161`, `/api/pool/42161/<poolId>`, `/api/tokens/42161` и
`/api/prices/42161` и отвечает снимками из `fixtures/`. Цены ETH в ответе нет намеренно: приложение
берёт её из пула форка, иначе застывшая цена снимка расходилась бы с живой. Блокчейн (`/api/rpc/42161`) не мокается — он идёт в форк. Обновить снимок:
`curl "https://unisafe.envelop.is/api/pools/42161?stableOnly=false"` и урезать до нужных пулов. Если элементу нужен
точный селектор, добавьте `data-testid` в компонент приложения.
