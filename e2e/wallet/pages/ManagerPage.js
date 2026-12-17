import { ManagerPoolsSection } from './ManagerPoolsSection.js'
import { OpenPositionsSection } from './OpenPositionsSection.js'

// Страница менеджера /manager/<chainId>/<address>. Адреса показаны целиком только в режиме Advanced.
export class ManagerPage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.name = page.getByTestId('manager-name')
        this.address = page.getByTestId('manager-address')
        this.owner = page.getByTestId('manager-owner')
        this.availablePools = new ManagerPoolsSection(page)
        this.openPositions = new OpenPositionsSection(page)
    }
}
