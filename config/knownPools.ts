import type { Address } from "viem";

// Hookless stable V4 pools the Stable shelf can offer on chains where no listing reaches them (task_195).
//
// Base is why this exists. Its stable pools sit below ExploreStats' cross-version top-100, the
// interface GraphQL (`topV4Pools`, `v4Pool`) answers `Forbidden` to us since 2026-10-22 or earlier,
// and the Graph key is unpaid. With every listing empty the shelf froze on its last snapshot and
// `/api/health` stayed degraded for days.
//
// These keys are checked live on every discovery cycle: StateView must report the pool initialised
// with non-zero active liquidity, otherwise the pool is dropped. The list only says where to look.
//
// How the Base list was built (2026-10-27): every pair of USDC, USDbC, USDT, DAI, USDe, USDS and USDz
// at fees 1–10000 on their usual spacings was hashed to a poolId and read through StateView. 18 were
// initialised. The ones below hold more than dust (roughly $25+ of liquidity per tick at the peg); ordered
// by that depth, deepest first. USDC/USDT 100, USDe/USDC 100 and the rest fell under it.
// Re-run that sweep when a new stable shows up on the chain. Keys are PoolKey-ordered (currency0 < currency1).
export type KnownPool = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  symbol0: string;
  symbol1: string;
  decimals0: number;
  decimals1: number;
};

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDBC_BASE = "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA";
const USDT_BASE = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
const DAI_BASE = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";

const usdcUsdt = (fee: number, tickSpacing: number): KnownPool => ({
  currency0: USDC_BASE,
  currency1: USDT_BASE,
  fee,
  tickSpacing,
  symbol0: "USDC",
  symbol1: "USDT",
  decimals0: 6,
  decimals1: 6,
});

export const KNOWN_STABLE_POOLS: Record<number, KnownPool[]> = {
  8453: [
    { currency0: DAI_BASE, currency1: USDC_BASE, fee: 500, tickSpacing: 10, symbol0: "DAI", symbol1: "USDC", decimals0: 18, decimals1: 6 },
    usdcUsdt(7, 1),
    usdcUsdt(8, 1),
    { currency0: USDC_BASE, currency1: USDBC_BASE, fee: 100, tickSpacing: 1, symbol0: "USDC", symbol1: "USDbC", decimals0: 6, decimals1: 6 },
    { currency0: DAI_BASE, currency1: USDBC_BASE, fee: 3000, tickSpacing: 60, symbol0: "DAI", symbol1: "USDbC", decimals0: 18, decimals1: 6 },
    usdcUsdt(5, 1),
    { currency0: DAI_BASE, currency1: USDC_BASE, fee: 100, tickSpacing: 1, symbol0: "DAI", symbol1: "USDC", decimals0: 18, decimals1: 6 },
    usdcUsdt(500, 10),
  ],
};

export function knownStablePools(chainId: number): KnownPool[] {
  return KNOWN_STABLE_POOLS[chainId] ?? [];
}
