import type { Address, Hex } from "viem";
import type { PoolKey, PositionView } from "@/lib/types";

// Shared test fixtures. The PositionView factory below was written out in five test files, each
// enumerating all eleven fields, so adding a field to the type meant five edits — and the copies had
// already drifted into three different salt/sqrtPrice conventions, one of them a `salt: "0x0"` that
// is not a valid bytes32. The addresses had likewise scattered into three casings and two different
// "USDC" across the suite.
//
// Anything genuinely specific to one test still belongs in that test; this is only for the values
// that carry no meaning of their own and just have to be *something* valid.

export const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** 2^96 — the sqrtPriceX96 of a 1:1 pool, the neutral price for a same-decimals pair. */
export const Q96 = 1n << 96n;

/** A valid, obviously-fake bytes32 salt. */
export const SALT = ("0x" + "11".repeat(32)) as Hex;
export const SALT2 = ("0x" + "22".repeat(32)) as Hex;

// Mainnet, checksummed. Use these rather than inventing another casing: several tests key maps by
// lowercased address, so a mixed-casing fixture hides real bugs.
export const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
export const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as Address;
export const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;

// Arbitrum One (42161), checksummed — the chain the live managers and most tx-path tests are on. The
// suite had these written out per file in both casings, and 0xFd08… named FRAX in one file and USDT in
// another (the audit's M10). It is USD₮0, Arbitrum's USDT. Address order, which decides currency0:
// ARB_WBTC < ARB_WETH < ARB_ARB < ARB_USDC < ARB_DAI < ARB_USDT.
export const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
export const ARB_USDT = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" as Address;
export const ARB_DAI = "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1" as Address;
export const ARB_WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1" as Address;
export const ARB_WBTC = "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" as Address;
export const ARB_ARB = "0x912CE59144191C1204E64559FE8253a0e49E6548" as Address;

/** A hookless stable/stable PoolKey (fee 100 / spacing 1), the shape most planner tests want. */
export function poolKey(currency0: Address = USDC, currency1: Address = USDT, over: Partial<PoolKey> = {}): PoolKey {
  return { currency0, currency1, fee: 100, tickSpacing: 1, hooks: ZERO, ...over };
}

/**
 * An open position. Defaults describe the least interesting case possible — a 1:1 price, a symmetric
 * range, no accrued fees — so a test only states what it is actually about.
 */
export function positionView(over: Partial<PositionView> = {}): PositionView {
  return {
    salt: SALT,
    key: poolKey(),
    tickLower: -60,
    tickUpper: 60,
    liquidity: 1_000_000n,
    openedAt: 0n,
    sqrtPriceX96: Q96,
    amount0: 0n,
    amount1: 0n,
    fees0: 0n,
    fees1: 0n,
    ...over,
  };
}
