import { expect } from '@playwright/test'
import { AppHeader } from './AppHeader.js'
import { CreateManagerDialog } from './CreateManagerDialog.js'

// Страница /app — «Your managers» с кнопкой Create manager.
export class ManagersPage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.header = new AppHeader(page)
        this.createManagerButton = page.getByRole('button', { name: 'Create manager', exact: true })
    }

    /** @param {{mode?: 'retail' | 'advanced'}} [opts] Режим интерфейса: Lite (retail) или Advanced. */
    async open({ mode = 'retail' } = {}) {
        // ?mode= — штатная share-ссылка ModeProvider: переключателя режимов на /app нет.
        await this.page.goto(`/app?mode=${mode}`)
    }

    async clickCreateManager() {
        await this.createManagerButton.click()
    }

    /**
     * Пройти мастер целиком и открыть страницу нового менеджера. Для тестов, которым менеджер нужен как
     * исходное состояние: сам мастер проверяет create-manager.spec.js.
     * @param {{type: 'Stable' | 'Volatile', name: string, pools: {pair: string, fee: string}[]}} manager
     * @param {import('./MetaMaskPopup.js').MetaMaskPopup} wallet
     */
    async createManager({ type, name, pools }, wallet) {
        const dialog = new CreateManagerDialog(this.page)
        await this.clickCreateManager()
        await dialog.selectType(type)
        await dialog.fillName(name)
        await dialog.goToPools()
        for (const { pair, fee } of pools) await dialog.pools.select(pair, fee)
        await dialog.goToReview()
        await dialog.clickDeploy()
        await wallet.approveTransaction()
        await expect(dialog.deployedPopup.title).toBeVisible({ timeout: 120_000 })
        await dialog.deployedPopup.openManager()
    }
}
