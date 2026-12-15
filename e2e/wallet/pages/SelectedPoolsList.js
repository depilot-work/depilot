import { feeTier } from './PoolSelector.js'

// Раздел «Selected (N/M)» под списком пулов — с чем менеджер будет создан.
export class SelectedPoolsList {
    /** @param {import('@playwright/test').Locator} dialog */
    constructor(dialog) {
        this.list = dialog.getByTestId('selected-pools')
        this.rows = this.list.getByTestId('selected-pool')
    }

    row(pair, fee) {
        return this.list.locator(`[data-testid="selected-pool"][data-pair="${pair}"][data-fee="${feeTier(fee)}"]`)
    }
}
