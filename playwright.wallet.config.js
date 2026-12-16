import { defineConfig, devices } from '@playwright/test'
import { FORK_RPC_URL, CHAIN_ID } from './e2e/wallet/config/walletConfig.js'

// E2E с настоящим MetaMask и форком Arbitrum (task_293). Отдельно от playwright.config.ts: тот
// собирает приложение с mock-кошельком (NEXT_PUBLIC_E2E=1), а здесь кошелёк и транзакции настоящие.
//
// Запуск: npm run test:e2e (на машине без дисплея — под xvfb-run, см. e2e/wallet/README.md).
const PORT = Number(process.env.E2E_APP_PORT ?? 3220)

export default defineConfig({
    testDir: './e2e/wallet',
    fullyParallel: false,
    // Один воркер: MetaMask и форк поднимаются один раз на воркер и общие для всех тестов.
    workers: 1,
    retries: 0,
    timeout: 300_000,
    reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/wallet' }]],
    outputDir: 'test-results/wallet',
    expect: { timeout: 15_000 },
    use: {
        baseURL: `http://localhost:${PORT}`,
        viewport: { width: 1440, height: 900 },
        actionTimeout: 15_000,
        navigationTimeout: 60_000,
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [{ name: 'chromium-metamask', use: { ...devices['Desktop Chrome'] } }],
    webServer: {
        command: `npx next dev -p ${PORT}`,
        // Именно 127.0.0.1: Playwright отдельно запрашивает IPv6-адрес localhost, и если в /etc/hosts его
        // нет, запрос уходит в DNS — с VPN ответить может чужой адрес, и сервер «не поднимается».
        url: `http://127.0.0.1:${PORT}`,
        timeout: 180_000,
        // Сервер нужен именно с RPC на форк — чужой dev-сервер на этом порту не подойдёт.
        reuseExistingServer: false,
        env: {
            // Прокси /api/rpc/42161 и серверные чтения идут в форк, а не в настоящий Arbitrum —
            // иначе приложение не увидит транзакцию, подтверждённую в MetaMask.
            ARBITRUM_RPC_URL: FORK_RPC_URL,
            // Пустой резерв = резерва нет: при ошибке форка прокси не уйдёт в живую сеть.
            ARBITRUM_RPC_URL_FALLBACK: '',
            NEXT_PUBLIC_DEFAULT_CHAIN_ID: String(CHAIN_ID),
            NEXT_PUBLIC_E2E: '',
        },
    },
})
