// Переключение выбранной сети в самом MetaMask (task_293).
//
// В onchaintestkit 1.2.1 HomePage.switchNetwork — заглушка: пишет «Switching to network…» в лог и
// ничего не делает, поэтому после walletSetup кошелёк остаётся на Ethereum Mainnet, и приложение
// подключается к настоящему mainnet, а не к форку. Делаем то же, что сделал бы человек: открываем
// список сетей и выбираем нужную. Селектор `network-display` — тот же, что kit использует в addNetwork.
import { expect } from '@playwright/test'

/**
 * @param {import('@playwright/test').Page} metamaskPage страница расширения MetaMask
 * @param {string} networkName имя сети, как её добавил walletSetup
 */
export async function selectMetaMaskNetwork(metamaskPage, networkName) {
    const networkDisplay = metamaskPage.getByTestId('network-display')
    await networkDisplay.click()
    await metamaskPage.getByRole('dialog').getByText(networkName, { exact: true }).click()
    await expect(networkDisplay).toContainText(networkName)
}
