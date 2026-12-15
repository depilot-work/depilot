// HTTP-моки e2e: подменяем ответы, которые приложение собирает из сервисов Uniswap.
//
// Браузер ходит только в API приложения; уже его сервер обращается к Uniswap:
//   /api/pools/<chainId>  -> Uniswap Data API (резерв — V4 subgraph)
//   /api/tokens/<chainId> -> tokens.uniswap.org
// Отдаём их из снимков в ../fixtures, чтобы тест не зависел от доступности и выдачи Uniswap.
// Блокчейн (/api/rpc/<chainId>) не трогаем — он идёт в локальный форк.
// Новые моки добавляем сюда.
import { CHAIN_ID } from '../config/walletConfig.js'
// Снимки ответов unisafe.envelop.is, урезанные до первых 12 пулов и их токенов.
import pools from '../fixtures/uniswapPools.arbitrum.json'
import tokens from '../fixtures/uniswapTokens.arbitrum.json'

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
}
