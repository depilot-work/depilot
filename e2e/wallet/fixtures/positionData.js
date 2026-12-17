// Тестовые данные для open-position.spec.js.

export const ETH_USDC_POSITION = {
    deposit: { token: 'ETH', amount: '1' },
    // Пул есть в VOLATILE_MANAGER; tickSpacing 10 — у комиссии 0.05%.
    pool: { pair: 'ETH/USDC', fee: '0.05%', decimals0: 18, decimals1: 6, tickSpacing: 10 },
    // Границы диапазона относительно текущей цены, USD.
    lowerOffset: -100,
    upperOffset: 100,
}
