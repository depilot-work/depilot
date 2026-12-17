// Цена и тики Uniswap: цена token0 в token1 = 1.0001^tick * 10^(decimals0 - decimals1).

/**
 * Тик цены, отстоящей от текущей на offset (в token1), округлённый до шага пула: ползунок границы
 * ходит только по таким тикам.
 * @param {number} currentTick
 * @param {number} offset например -100 — на 100 USDC ниже текущей цены
 * @param {{decimals0: number, decimals1: number, tickSpacing: number}} pool
 */
export function tickAtPriceOffset(currentTick, offset, { decimals0, decimals1, tickSpacing }) {
    const scale = 10 ** (decimals0 - decimals1)
    const price = 1.0001 ** currentTick * scale + offset
    const tick = Math.log(price / scale) / Math.log(1.0001)
    return Math.round(tick / tickSpacing) * tickSpacing
}
