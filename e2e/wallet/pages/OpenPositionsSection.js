// Раздел «Open positions · N» на странице менеджера.
export class OpenPositionsSection {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.root = page.getByTestId('open-positions')
    }

    /** Заголовок с количеством позиций. Число появляется, только когда позиции прочитаны из сети. */
    title(count) {
        return this.root.getByRole('heading', { name: `Open positions · ${count}`, exact: true })
    }

    /** Подсказка вместо списка, когда позиций нет. */
    notice(text) {
        return this.root.getByText(text, { exact: true })
    }
}
