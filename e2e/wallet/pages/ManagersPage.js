import { AppHeader } from './AppHeader.js'

// Страница /app — «Your managers» с кнопкой Create manager.
export class ManagersPage {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.header = new AppHeader(page)
        this.createManagerButton = page.getByRole('button', { name: 'Create manager', exact: true })
    }

    /** @param {{mode?: 'retail' | 'advanced'}} [opts] Режим интерфейса: Lite (retail) или Advanced. */
    async open({ mode = 'retail' } = {}) {
        // ?mode= — штатная share-ссылка ModeProvider: переключателя режимов на /app нет.
        await this.page.goto(`/app?mode=${mode}`)
    }

    async clickCreateManager() {
        await this.createManagerButton.click()
    }
}
