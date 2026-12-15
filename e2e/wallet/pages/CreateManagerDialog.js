import { PoolSelector } from './PoolSelector.js'
import { SelectedPoolsList } from './SelectedPoolsList.js'
import { ManagerDeployedPopup } from './ManagerDeployedPopup.js'

// Мастер «Create manager»: шаг 1 (тип, имя, владелец) -> шаг 2 (пулы) -> шаг 3 (Deploy) -> шаг 4 (успех).
export class CreateManagerDialog {
    /** @param {import('@playwright/test').Page} page */
    constructor(page) {
        this.page = page
        this.root = page.getByTestId('create-manager-dialog')

        // шаг 1
        this.nameInput = this.root.getByTestId('manager-name-input')
        this.ownerInput = this.root.getByTestId('owner-input') // только в режиме Advanced
        this.continueButton = this.root.getByRole('button', { name: 'Continue', exact: true })

        // шаг 2
        this.pools = new PoolSelector(this.root)
        this.selected = new SelectedPoolsList(this.root)
        this.reviewButton = this.root.getByRole('button', { name: /^Review \(\d+ selected\)$/ })

        // шаг 3
        this.deployButton = this.root.getByTestId('deploy-manager')

        // шаг 4
        this.deployedPopup = new ManagerDeployedPopup(this.root)
    }

    /** @param {'Stable' | 'Volatile'} type */
    async selectType(type) {
        await this.root.getByRole('button', { name: type, exact: true }).click()
    }

    async fillName(name) {
        await this.nameInput.fill(name)
    }

    async goToPools() {
        await this.continueButton.click()
    }

    async goToReview() {
        await this.reviewButton.click()
    }

    async clickDeploy() {
        await this.deployButton.click()
    }
}
