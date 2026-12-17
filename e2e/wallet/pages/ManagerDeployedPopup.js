// Финальный экран мастера: «Manager deployed», адрес менеджера, ссылка на транзакцию.
export class ManagerDeployedPopup {
    /** @param {import('@playwright/test').Locator} dialog */
    constructor(dialog) {
        this.root = dialog.getByTestId('manager-deployed')
        this.title = this.root.getByText('Manager deployed', { exact: true })
        this.managerAddress = this.root.getByTestId('deployed-manager-address')
        this.transactionLink = this.root.getByRole('link', { name: 'View transaction' })
        this.openManagerButton = this.root.getByRole('button', { name: 'Open manager', exact: true })
    }

    /** Полный адрес менеджера (на экране он сокращён до 0x1234…abcd). */
    async fullManagerAddress() {
        return this.managerAddress.getAttribute('data-address')
    }

    /** Перейти на страницу созданного менеджера. */
    async openManager() {
        await this.openManagerButton.click()
    }
}
