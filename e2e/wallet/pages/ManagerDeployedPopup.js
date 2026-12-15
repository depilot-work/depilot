// Финальный экран мастера: «Manager deployed», адрес менеджера, ссылка на транзакцию.
export class ManagerDeployedPopup {
    /** @param {import('@playwright/test').Locator} dialog */
    constructor(dialog) {
        this.root = dialog.getByTestId('manager-deployed')
        this.title = this.root.getByText('Manager deployed', { exact: true })
        this.managerAddress = this.root.getByTestId('deployed-manager-address')
        this.transactionLink = this.root.getByRole('link', { name: 'View transaction' })
    }

    /** Полный адрес менеджера (на экране он сокращён до 0x1234…abcd). */
    async fullManagerAddress() {
        return this.managerAddress.getAttribute('data-address')
    }
}
