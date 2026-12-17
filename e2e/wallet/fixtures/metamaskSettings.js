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
    const setting = metamaskPage.getByTestId('autoDetectTokens')
    const checkbox = setting.locator('input[type="checkbox"]')
    // Сразу после импорта кошелька MetaMask может сам вернуться с настроек на главный экран, даже
    // посреди клика. Тогда открываем настройки снова; уже выключенный переключатель не трогаем.
    await expect(async () => {
        await metamaskPage.goto(`${home}#settings/security`)
        await expect(checkbox).toHaveValue(/^(true|false)$/, { timeout: 5_000 })
        if ((await checkbox.inputValue({ timeout: 1_000 })) === 'true') {
            await setting.locator('.toggle-button').click({ timeout: 3_000 })
        }
        await expect(checkbox).toHaveValue('false', { timeout: 3_000 })
    }).toPass({ timeout: 45_000 })
    await metamaskPage.goto(`${home}#`)
}
