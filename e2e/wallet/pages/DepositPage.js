// Вкладка Deposit: перевод токена с кошелька на баланс менеджера.
export class DepositPage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.amountInput = page.getByTestId('deposit-amount')
        this.tokenSelect = page.getByTestId('deposit-token')
        this.submitButton = page.getByTestId('deposit-submit')
        this.confirmedToast = page.getByText('Deposit confirmed', { exact: true })
    }

    /** Заполнить форму и отправить транзакцию — дальше её надо подтвердить в кошельке. */
    async deposit(token, amount) {
        await this.tokenSelect.selectOption({ label: token })
        await this.amountInput.fill(amount)
        await this.submitButton.click()
    }
}
