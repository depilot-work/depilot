// HTTP-моки e2e: подменяем ответы, которые приложение собирает из сервисов Uniswap.
//
// Браузер ходит только в API приложения; уже его сервер обращается к Uniswap:
//   /api/pools/<chainId>  -> Uniswap Data API (резерв — V4 subgraph)
//   /api/tokens/<chainId> -> tokens.uniswap.org
//   /api/prices/<chainId> и /api/pool/<chainId>/<poolId> -> Uniswap Data API (цены, APR пула)
// Отдаём их из снимков в ../fixtures, чтобы тест не зависел от доступности и выдачи Uniswap.
// Блокчейн (/api/rpc/<chainId>) не трогаем — он идёт в локальный форк.
// Новые моки добавляем сюда.
import { CHAIN_ID } from '../config/walletConfig.js'
// Снимки ответов unisafe.envelop.is, урезанные до первых 12 пулов и их токенов.
import pools from '../fixtures/uniswapPools.arbitrum.json'
import tokens from '../fixtures/uniswapTokens.arbitrum.json'
import prices from '../fixtures/uniswapPrices.arbitrum.json'

// Цену ETH не подменяем: в снимке она застыла, а пулы форка живут по настоящей. Без неё приложение
// само берёт курс из пула ETH/USDC, и суммы в долларах сходятся с тем, что увидит контракт.
const ETH_ADDRESSES = [
    '0x0000000000000000000000000000000000000000', // ETH
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', // WETH
]
const pricesWithoutEth = Object.fromEntries(
    Object.entries(prices.prices).filter(([address]) => !ETH_ADDRESSES.includes(address)),
)

/** @param {import('@playwright/test').Page} page */
export async function setupHttpMocks(page) {
    // Время снимка — «сейчас», иначе приложение пометит APR как устаревший.
    await page.route(`**/api/pools/${CHAIN_ID}?*`, (route) => {
        const now = Date.now()
        route.fulfill({
            json: {
                ...pools,
                updatedAt: now,
                dataAt: now,
                pools: pools.pools.map((pool) => ({ ...pool, dataAt: now })),
            },
        })
    })
    await page.route(`**/api/tokens/${CHAIN_ID}`, (route) => {
        route.fulfill({ json: { ...tokens, updatedAt: Date.now() } })
    })
    await page.route(`**/api/prices/${CHAIN_ID}`, (route) => {
        const now = Date.now()
        route.fulfill({ json: { ...prices, prices: pricesWithoutEth, updatedAt: now, dataAt: now } })
    })
    // Статистика одного пула: APR берём из того же снимка, что и список.
    await page.route(`**/api/pool/${CHAIN_ID}/*`, (route) => {
        const poolId = route.request().url().split('/').pop().toLowerCase()
        const pool = pools.pools.find((p) => p.poolId.toLowerCase() === poolId)
        if (!pool) return route.continue()
        return route.fulfill({
            json: {
                pool: null,
                apr: { pct: pool.aprPct, windowDays: pool.aprWindowDays, source: 'gateway' },
                days: [],
                daysSource: 'gateway',
            },
        })
    })
}
