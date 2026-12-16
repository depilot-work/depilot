// Настройки MetaMask, без которых прогон на форке нестабилен (task_293).
import { expect } from '@playwright/test'

/**
 * Выключить «Autodetect tokens». Автопоиск одним eth_call читает баланс по всему списку токенов сети
 * (для Arbitrum — тысячи контрактов). На форке каждый из них докачивается из удалённого RPC, и anvil,
 * пока занят этим, не берёт в блок нашу транзакцию: минута ожидания, а на медленной сети — таймаут.
 * @param {import('@playwright/test').Page} metamaskPage страница расширения MetaMask
 */
export async function disableTokenAutodetection(metamaskPage) {
    const home = metamaskPage.url().split('#')[0]
    await metamaskPage.goto(`${home}#settings/security`)
    const setting = metamaskPage.getByTestId('autoDetectTokens')
    const checkbox = setting.locator('input[type="checkbox"]')
    await expect(checkbox).toHaveValue('true')
    await setting.locator('.toggle-button').click()
    await expect(checkbox).toHaveValue('false')
    await metamaskPage.goto(`${home}#`)
}
