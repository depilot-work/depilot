import { IdleBalances } from './IdleBalances.js'
import { ManagerPoolsSection } from './ManagerPoolsSection.js'
import { OpenPositionsSection } from './OpenPositionsSection.js'

// Страница менеджера /manager/<chainId>/<address>. Адреса показаны целиком только в режиме Advanced.
export class ManagerPage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.depositTab = page.getByRole('link', { name: 'Deposit', exact: true })
        this.allocateTab = page.getByRole('link', { name: 'Allocate', exact: true })
        this.name = page.getByTestId('manager-name')
        this.address = page.getByTestId('manager-address')
        this.owner = page.getByTestId('manager-owner')
        this.idle = new IdleBalances(page)
        this.availablePools = new ManagerPoolsSection(page)
        this.openPositions = new OpenPositionsSection(page)
    }

    async openDeposit() {
        await this.depositTab.click()
        await this.page.waitForURL(/\/deposit$/)
    }

    async openAllocate() {
        await this.allocateTab.click()
        await this.page.waitForURL(/\/allocate$/)
    }
}
