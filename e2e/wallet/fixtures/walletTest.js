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
import { buildWalletConfig, CHAIN_NAME, FORK_PORT } from '../config/walletConfig.js'
import { selectMetaMaskNetwork } from './metamaskNetwork.js'
import { disableTokenAutodetection } from './metamaskSettings.js'
import { setupHttpMocks } from '../mocks/httpMocks.js'

export const test = base.extend({
    wallet: [
        async ({}, use) => {
            const config = buildWalletConfig()
            const walletConfig = config.wallets.metamask
            const node = new LocalNodeManager(config.nodeConfig)
            const profileDir = await mkdtemp(path.join(tmpdir(), 'unisafe-mm-'))
            let context

            // finally — чтобы при ошибке подготовки anvil не остался висеть и не занял порт
            // следующему прогону.
            try {
                // 1. Форк Arbitrum на фиксированном порту — в него же смотрит RPC-прокси приложения.
                await node.start()
                // Если порт занят, kit молча берёт соседний, и приложение читает чужой форк.
                if (node.port !== FORK_PORT) {
                    throw new Error(
                        `Порт форка ${FORK_PORT} занят (возможно, остался старый anvil: ss -ltnp | grep ${FORK_PORT}). ` +
                            'Освободите его или задайте E2E_FORK_PORT.',
                    )
                }
                // В блоках Arbitrum нет excessBlobGas, и под cancun anvil на каждый eth_call отвечает
                // «Excess blob gas not set», пока последний блок чужой. Выпускаем один свой.
                await node.mine(1)

                // 2. Браузер с расширением MetaMask.
                const { metamaskContext, metamaskPage } = await MetaMask.initialize(undefined, profileDir, walletConfig)
                context = metamaskContext
                const extensionId = await getExtensionId(metamaskContext, 'MetaMask')
                const metamask = new MetaMask(walletConfig, metamaskContext, metamaskPage, extensionId)

                // 3. Импорт seed, пароль, добавление сети Arbitrum -> форк.
                await walletConfig.walletSetup(metamask, { localNodePort: node.port })

                // 4. Без автопоиска токенов — до переключения на форк, иначе поиск успеет начаться.
                await disableTokenAutodetection(metamaskPage)

                // 5. Arbitrum — сеть по умолчанию в кошельке: с ней приложение и подключится.
                await selectMetaMaskNetwork(metamaskPage, CHAIN_NAME)

                await use({ context: metamaskContext, metamask })
            } finally {
                await context?.close().catch(() => {})
                await node.stop()
                await rm(profileDir, { recursive: true, force: true }).catch(() => {})
            }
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
    // Пулы и токены Uniswap — из снимков, не из живых сервисов.
    await setupHttpMocks(page)
})

test.afterEach(async ({ page }) => {
    // Отзываем доступ сайта к кошельку: иначе следующий тест не увидит окно подключения MetaMask.
    if (page.isClosed()) return
    await page
        .evaluate(() =>
            window.ethereum?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }),
        )
        .catch(() => {})
    await page.unrouteAll({ behavior: 'ignoreErrors' })
})

export { expect } from '@playwright/test'
