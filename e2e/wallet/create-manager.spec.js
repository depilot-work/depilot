// Создание Volatile-менеджера на форке Arbitrum с настоящим MetaMask (task_293).
import { test, expect } from './fixtures/walletTest.js'
import { VOLATILE_MANAGER as MANAGER } from './fixtures/managerData.js'
import { ManagersPage, CreateManagerDialog, MetaMaskPopup } from './pages/index.js'
import { CHAIN_NAME, WALLET_ADDRESS } from './config/walletConfig.js'

// Форк лениво подтягивает состояние из удалённого RPC: первая транзакция в фабрику идёт долго.
test.setTimeout(300_000)

let managersPage
let dialog
let wallet

test.beforeEach(async ({ page, metamask }) => {
    managersPage = new ManagersPage(page)
    dialog = new CreateManagerDialog(page)
    wallet = new MetaMaskPopup(metamask)
    // Advanced: только в нём мастер показывает поле Owner.
    await managersPage.open({ mode: 'advanced' })
})

test('Volatile-менеджер создаётся из MetaMask и показывает адрес и транзакцию', async () => {
    // Подключаем кошелёк — приложение работает в сети кошелька, Arbitrum.
    await managersPage.header.connectWallet(wallet)
    await expect(managersPage.header.networkButton).toHaveAttribute('aria-label', new RegExp(`^${CHAIN_NAME}`))

    // Шаг 1: тип, имя, владелец по умолчанию — подключённый кошелёк.
    await managersPage.clickCreateManager()
    await dialog.selectType(MANAGER.type)
    await dialog.fillName(MANAGER.name)
    await expect(dialog.ownerInput).toHaveAttribute('placeholder', WALLET_ADDRESS)

    // Шаг 2: выбираем пулы — каждый появляется в разделе Selected.
    await dialog.goToPools()
    for (const { pair, fee } of MANAGER.pools) {
        await dialog.pools.select(pair, fee)
        await expect(dialog.selected.row(pair, fee)).toBeVisible()
    }
    await expect(dialog.selected.rows).toHaveCount(MANAGER.pools.length)

    // Шаг 3: Deploy -> кнопка ждёт подтверждения в кошельке -> подтверждаем транзакцию.
    await dialog.goToReview()
    await dialog.clickDeploy()
    await expect(dialog.deployButton).toHaveText('Confirm in wallet…')
    await wallet.approveTransaction()

    // Шаг 4: «Manager deployed», адрес менеджера и ссылка на транзакцию.
    const popup = dialog.deployedPopup
    await expect(popup.title).toBeVisible({ timeout: 120_000 })
    await expect(popup.managerAddress).toHaveText(/^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/)
    expect(await popup.fullManagerAddress()).toMatch(/^0x[0-9a-fA-F]{40}$/)
    await expect(popup.transactionLink).toHaveAttribute('href', /\/tx\/0x[0-9a-fA-F]{64}$/)
})
