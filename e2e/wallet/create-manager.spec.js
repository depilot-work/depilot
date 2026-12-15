// Создание Volatile-менеджера на форке Arbitrum с настоящим MetaMask (task_293).
import { ActionApprovalType, BaseActionType } from '@coinbase/onchaintestkit'
import { test, expect } from './fixtures/walletTest.js'
import { ManagersPage, CreateManagerDialog } from './pages/index.js'
import { WALLET_ADDRESS } from './config/walletConfig.js'

// Форк лениво подтягивает состояние из удалённого RPC: первая транзакция в фабрику идёт долго.
test.setTimeout(300_000)

const MANAGER_NAME = 'E2E manager'
// На Arbitrum USDT называется USD₮0 (USDT0) — так пару и показывает мастер.
const POOLS = [
    { pair: 'ETH/USDC', fee: '0.05%' },
    { pair: 'ETH/USD₮0', fee: '0.05%' },
]

let managersPage
let dialog

test.beforeEach(async ({ page }) => {
    managersPage = new ManagersPage(page)
    dialog = new CreateManagerDialog(page)
    // Advanced: только в нём мастер показывает поле Owner.
    await managersPage.open({ mode: 'advanced' })
})

test('Volatile-менеджер создаётся из MetaMask и показывает адрес и транзакцию', async ({ metamask }) => {
    // Подключаем кошелёк: Connect -> окно MetaMask -> разрешить.
    await managersPage.header.clickConnect()
    await metamask.handleAction(BaseActionType.CONNECT_TO_DAPP)
    await expect(managersPage.header.networkButton).toHaveAttribute('aria-label', /^Arbitrum/)

    // Шаг 1: тип Volatile, имя, владелец по умолчанию — подключённый кошелёк.
    await managersPage.clickCreateManager()
    await dialog.selectType('Volatile')
    await dialog.fillName(MANAGER_NAME)
    await expect(dialog.ownerInput).toHaveAttribute('placeholder', WALLET_ADDRESS)

    // Шаг 2: выбираем пулы — каждый появляется в разделе Selected.
    await dialog.goToPools()
    for (const { pair, fee } of POOLS) {
        await dialog.pools.select(pair, fee)
        await expect(dialog.selected.row(pair, fee)).toBeVisible()
    }
    await expect(dialog.selected.rows).toHaveCount(POOLS.length)

    // Шаг 3: Deploy -> кнопка ждёт подтверждения в кошельке -> подтверждаем транзакцию.
    await dialog.goToReview()
    await dialog.clickDeploy()
    await expect(dialog.deployButton).toHaveText('Confirm in wallet…')
    await metamask.handleAction(BaseActionType.HANDLE_TRANSACTION, { approvalType: ActionApprovalType.APPROVE })

    // Шаг 4: «Manager deployed», адрес менеджера и ссылка на транзакцию.
    const popup = dialog.deployedPopup
    await expect(popup.title).toBeVisible({ timeout: 120_000 })
    await expect(popup.managerAddress).toHaveText(/^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/)
    expect(await popup.fullManagerAddress()).toMatch(/^0x[0-9a-fA-F]{40}$/)
    await expect(popup.transactionLink).toHaveAttribute('href', /\/tx\/0x[0-9a-fA-F]{64}$/)
})
