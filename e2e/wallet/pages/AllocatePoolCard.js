// Плитка пула на вкладке Allocate, пока позиций в нём нет: сумма и диапазон цен новой позиции.
// Диапазон виден только в режиме Advanced.
export class AllocatePoolCard {
    /** @param {import('@playwright/test').Locator} root */
    constructor(root) {
        this.root = root
        this.amountInput = root.getByTestId('allocate-amount')
        this.maxButton = root.getByRole('button', { name: 'MAX', exact: true })
        this.lowerSlider = root.getByTestId('range-lower')
        this.upperSlider = root.getByTestId('range-upper')
        this.lowerTick = root.getByTestId('range-tick-min')
        this.currentTick = root.getByTestId('range-tick-current')
        this.upperTick = root.getByTestId('range-tick-max')
    }

    async clickMax() {
        await this.maxButton.click()
    }

    /** Текущий тик пула — от него отсчитываются границы. */
    async readCurrentTick() {
        return Number(await this.currentTick.textContent())
    }

    async setLowerTick(tick) {
        await this.lowerSlider.fill(String(tick))
    }

    async setUpperTick(tick) {
        await this.upperSlider.fill(String(tick))
    }
}
