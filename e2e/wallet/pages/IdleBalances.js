// Панель «Idle on manager»: свободные средства менеджера. Есть на его странице и на вкладке Allocate.
export class IdleBalances {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
    }

    /** Точный остаток токена числом (на экране он сокращён до двух знаков). */
    async amount(symbol) {
        const chip = this.page.locator(`[data-testid="idle-balance"][data-symbol="${symbol}"]`)
        return Number(await chip.getAttribute('data-amount'))
    }
}
