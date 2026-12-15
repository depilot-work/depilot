// Шапка приложения: текущая сеть и кнопка Connect (injected-коннектор wagmi -> MetaMask).
export class AppHeader {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.root = page.getByRole('navigation', { name: 'Main' })
        this.connectButton = this.root.getByRole('button', { name: 'Connect', exact: true })
        // Кнопка выбора сети подписана именем активной сети (aria-label), например «Arbitrum One».
        this.networkButton = this.root.locator('button[aria-label]').first()
    }

    async clickConnect() {
        await this.connectButton.click()
    }
}
