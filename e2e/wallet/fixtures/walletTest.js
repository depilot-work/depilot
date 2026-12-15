// Общий test для e2e с настоящим MetaMask (task_293), по схеме one-page-v0.
//
// Здесь только инфраструктура, нужная любому spec'у: форк Arbitrum (anvil), браузер с расширением
// MetaMask и импортированным кошельком, объект `metamask` для подтверждений. Page Object'ы тут не
// живут — они в ../pages.
//
// createOnchainTest из kit'а держит кошелёк и ноду test-scoped: на каждый тест заново ставит
// расширение и импортирует seed. Здесь это worker-фикстура — при workers: 1 настройка выполняется
// один раз на прогон, а между тестами закрывается только вкладка приложения.
import { test as base } from '@playwright/test'
import { MetaMask } from '@coinbase/onchaintestkit'
// Не из публичного index, но доступны через exports "./*" пакета.
import { LocalNodeManager } from '@coinbase/onchaintestkit/node/LocalNodeManager.js'
import { getExtensionId } from '@coinbase/onchaintestkit/utils/extensionManager.js'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { buildWalletConfig, CHAIN_NAME } from '../config/walletConfig.js'
import { selectMetaMaskNetwork } from './metamaskNetwork.js'

export const test = base.extend({
    wallet: [
        async ({}, use) => {
            const config = buildWalletConfig()
            const walletConfig = config.wallets.metamask

            // 1. Форк Arbitrum на фиксированном порту — в него же смотрит RPC-прокси приложения.
            const node = new LocalNodeManager(config.nodeConfig)
            await node.start()

            // 2. Браузер с расширением MetaMask.
            const profileDir = await mkdtemp(path.join(tmpdir(), 'unisafe-mm-'))
            const { metamaskContext, metamaskPage } = await MetaMask.initialize(undefined, profileDir, walletConfig)
            const extensionId = await getExtensionId(metamaskContext, 'MetaMask')
            const metamask = new MetaMask(walletConfig, metamaskContext, metamaskPage, extensionId)

            // 3. Импорт seed, пароль, добавление сети Arbitrum -> форк.
            await walletConfig.walletSetup(metamask, { localNodePort: node.port })

            // 4. Arbitrum — сеть по умолчанию в кошельке: с ней приложение и подключится.
            await selectMetaMaskNetwork(metamaskPage, CHAIN_NAME)

            await use({ context: metamaskContext, metamask })

            await metamaskContext.close()
            await node.stop()
            await rm(profileDir, { recursive: true, force: true }).catch(() => {})
        },
        { scope: 'worker', timeout: 180_000 },
    ],

    // Новая вкладка приложения на каждый тест в общем контексте с MetaMask.
    page: async ({ wallet }, use) => {
        const page = await wallet.context.newPage()
        await use(page)
        if (!page.isClosed()) await page.close()
    },

    metamask: async ({ wallet }, use) => {
        await use(wallet.metamask)
    },
})

test.beforeEach(async ({ page }) => {
    // Контекст переживает тесты — каждый тест начинаем с чистого состояния приложения
    // (иначе wagmi переподключит кошелёк сам, без кнопки Connect).
    await page.addInitScript(() => {
        try {
            localStorage.clear()
            sessionStorage.clear()
        } catch {}
    })
})

test.afterEach(async ({ page }) => {
    // Отзываем доступ сайта к кошельку: иначе следующий тест не увидит окно подключения MetaMask.
    if (page.isClosed()) return
    await page
        .evaluate(() =>
            window.ethereum?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }),
        )
        .catch(() => {})
})

export { expect } from '@playwright/test'
