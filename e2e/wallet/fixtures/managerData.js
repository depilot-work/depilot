// Тестовые данные для create-manager.spec.js.

export const VOLATILE_MANAGER = {
    type: 'Volatile',
    name: 'E2E manager',
    // Пары и комиссии — как их пишет человек. На Arbitrum USDT называется USD₮0 (USDT0),
    // так пару и показывает мастер.
    pools: [
        { pair: 'ETH/USDC', fee: '0.05%' },
        { pair: 'ETH/USD₮0', fee: '0.05%' },
    ],
}
