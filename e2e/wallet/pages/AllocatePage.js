import { IdleBalances } from './IdleBalances.js'
import { AllocatePoolCard } from './AllocatePoolCard.js'
import { feeTier } from './PoolSelector.js'

// Вкладка Allocate у Volatile-менеджера: плитка на каждый пул и одна общая кнопка Allocate.
export class AllocatePage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.idle = new IdleBalances(page)
        this.submitButton = page.getByTestId('allocate-submit')
    }

    /** Плитка пула по паре и комиссии: ('ETH/USDC', '0.05%'). */
    pool(pair, fee) {
        return new AllocatePoolCard(
            this.page.locator(`[data-testid="allocate-pool"][data-pair="${pair}"][data-fee="${feeTier(fee)}"]`),
        )
    }

    async clickAllocate() {
        await this.submitButton.click()
    }
}
