// Депозит и открытие позиции в пуле ETH/USDC на форке Arbitrum с настоящим MetaMask (task_297).
import { test, expect } from './fixtures/walletTest.js'
import { VOLATILE_MANAGER } from './fixtures/managerData.js'
import { ETH_USDC_POSITION as POSITION } from './fixtures/positionData.js'
import { ManagersPage, ManagerPage, DepositPage, AllocatePage, MetaMaskPopup } from './pages/index.js'
import { tickAtPriceOffset } from './utils/ticks.js'

// Три транзакции подряд, и каждая впервые тянет своё состояние из удалённого RPC.
test.setTimeout(300_000)

let managerPage
let depositPage
let allocatePage
let wallet

test.beforeEach(async ({ page, metamask }) => {
    managerPage = new ManagerPage(page)
    depositPage = new DepositPage(page)
    allocatePage = new AllocatePage(page)
    wallet = new MetaMaskPopup(metamask)

    // Advanced: только в нём на Allocate видны границы диапазона.
    const managersPage = new ManagersPage(page)
    await managersPage.open({ mode: 'advanced' })
    await managersPage.header.connectWallet(wallet)
    await managersPage.createManager(VOLATILE_MANAGER, wallet)
})

test('Депозит 1 ETH размещается в пул ETH/USDC в диапазоне ±100 USD', async ({ page }) => {
    const { deposit, pool } = POSITION

    // Шаг 1: депозит с кошелька на баланс менеджера.
    await managerPage.openDeposit()
    await depositPage.deposit(deposit.token, deposit.amount)
    await wallet.approveTransaction()
    await expect(depositPage.confirmedToast).toBeVisible({ timeout: 60_000 })

    // Шаг 2: на менеджере лежит весь депозит, MAX подставляет его в долларах.
    await managerPage.openAllocate()
    await expect.poll(() => allocatePage.idle.amount(deposit.token)).toBe(Number(deposit.amount))
    const poolCard = allocatePage.pool(pool.pair, pool.fee)
    await poolCard.clickMax()
    await expect(poolCard.amountInput).toHaveValue(/^[1-9]\d*(\.\d+)?$/)

    // Шаг 3: границы -100 и +100 USD от текущей цены — двигается только своя граница.
    const currentTick = await poolCard.readCurrentTick()
    const lowerTick = tickAtPriceOffset(currentTick, POSITION.lowerOffset, pool)
    const upperTick = tickAtPriceOffset(currentTick, POSITION.upperOffset, pool)
    const initialUpperTick = await poolCard.upperTick.textContent()
    await expect(poolCard.lowerTick).not.toHaveText(String(lowerTick))
    expect(initialUpperTick).not.toBe(String(upperTick))

    await poolCard.setLowerTick(lowerTick)
    await expect(poolCard.lowerTick).toHaveText(String(lowerTick))
    await expect(poolCard.upperTick).toHaveText(initialUpperTick)

    await poolCard.setUpperTick(upperTick)
    await expect(poolCard.upperTick).toHaveText(String(upperTick))
    await expect(poolCard.lowerTick).toHaveText(String(lowerTick))

    // Шаг 4: Allocate -> подтверждение в MetaMask -> приложение само открывает страницу менеджера.
    await allocatePage.clickAllocate()
    await wallet.approveTransaction()
    await page.waitForURL(/\/manager\/\d+\/0x[0-9a-fA-F]{40}$/, { timeout: 120_000 })

    // Шаг 5: депозит ушёл в позицию — свободного ETH стало меньше. Ноль не ждём: приложение
    // оставляет небольшой запас, и его размер зависит от цены.
    await expect.poll(() => managerPage.idle.amount(deposit.token)).toBeLessThan(Number(deposit.amount))

    // ВРЕМЕННО: пауза, чтобы посмотреть на результат. Заменить проверками открытой позиции.
    await page.waitForTimeout(5_000)
})
