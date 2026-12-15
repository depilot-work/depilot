// Список доступных пулов на вкладке «Select pools» (шаг 2 мастера).
export class PoolSelector {
    /** @param {import('@playwright/test').Locator} dialog */
    constructor(dialog) {
        this.dialog = dialog
        this.tab = dialog.getByRole('button', { name: 'Select pools', exact: true })
        this.list = dialog.getByTestId('available-pools')
        this.rows = this.list.getByTestId('pool-candidate')
    }

    /**
     * Строка пула по паре и комиссии, как их пишет человек: ('ETH/USDC', '0.05%').
     * В интерфейсе комиссия выводится как «0.0500%», поэтому сравниваем по fee tier (500).
     * Если пулов с такой парой и комиссией несколько (разные hooks), берём первый — список
     * отсортирован по TVL.
     */
    row(pair, fee) {
        return this.list.locator(`[data-testid="pool-candidate"][data-pair="${pair}"][data-fee="${feeTier(fee)}"]`).first()
    }

    async select(pair, fee) {
        await this.tab.click()
        await this.row(pair, fee).click()
    }
}

/** '0.05%' -> 500 (сотые доли базисного пункта, как fee в Uniswap). */
export function feeTier(fee) {
    return Math.round(parseFloat(fee) * 10_000)
}
