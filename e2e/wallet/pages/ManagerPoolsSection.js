import { feeTier } from './PoolSelector.js'

// Раздел «Available pools · N» на странице менеджера: пулы, в которые он может размещать ликвидность.
export class ManagerPoolsSection {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.root = page.getByTestId('manager-pools')
        this.rows = this.root.getByTestId('manager-pool')
    }

    /** Заголовок раздела с количеством пулов. */
    title(count) {
        return this.root.getByText(`Available pools · ${count}`, { exact: true })
    }

    /** Пул по паре и комиссии: ('ETH/USDC', '0.05%'). */
    row(pair, fee) {
        return this.root.locator(`[data-testid="manager-pool"][data-pair="${pair}"][data-fee="${feeTier(fee)}"]`)
    }
}
