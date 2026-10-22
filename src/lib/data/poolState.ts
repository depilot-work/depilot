import type { Address, Hex } from "viem";
import { StateViewAbi } from "@/lib/abi/stateView";
import { isV4PoolId } from "./pools";

// A pool's live state, read from the chain (task_191): Uniswap v4's StateView, the same contract the
// allocate screens read (hooks/usePoolsLiquidity.ts). The pool page used to take price, current tick
// and liquidity from The Graph — which went unpaid on 2026-10-22, and which the gateway, now the
// primary source (task_189), does not carry. The chain always has them.
//
// The reader is passed in rather than built here: this module is shared with the browser bundle and
// must not know RPC URLs. The page hands it a viem client on the server's RPC (lib/server/poolStateRpc.ts).

export type PoolChainState = {
  sqrtPriceX96: bigint;
  tick: number;
  /** The LP fee in force now, in hundredths of a bip — for a dynamic-fee pool, what slot0 says. */
  lpFee: number;
  /** Liquidity active at the current tick (`getLiquidity`), not the pool's total. */
  liquidity: bigint;
};

/** What `unstable_cache` can store: `JSON.stringify` throws on a bigint (task_074). */
export type WirePoolChainState = Omit<PoolChainState, "sqrtPriceX96" | "liquidity"> & { sqrtPriceX96: string; liquidity: string };

export const toWireState = (s: PoolChainState): WirePoolChainState => ({
  ...s,
  sqrtPriceX96: s.sqrtPriceX96.toString(),
  liquidity: s.liquidity.toString(),
});
export const fromWireState = (w: WirePoolChainState): PoolChainState => ({
  ...w,
  sqrtPriceX96: BigInt(w.sqrtPriceX96),
  liquidity: BigInt(w.liquidity),
});

/** The two calls the page needs, in the shape of viem's `readContract`. */
export type StateViewReader = {
  readContract: (args: {
    address: Address;
    abi: typeof StateViewAbi;
    functionName: "getSlot0" | "getLiquidity";
    args: readonly [Hex];
  }) => Promise<unknown>;
};

/**
 * slot0 + active liquidity for one pool, or null when the pool is not initialised (sqrtPrice 0 —
 * StateView answers zeroes for an id nobody created) or the id is not a V4 poolId. Throws on an RPC
 * failure, which the caller reports as "the chain did not answer".
 */
export async function readPoolState(reader: StateViewReader, stateView: Address, poolId: string): Promise<PoolChainState | null> {
  if (!isV4PoolId(poolId)) return null;
  const id = poolId.toLowerCase() as Hex;
  const [slot0, liquidity] = await Promise.all([
    reader.readContract({ address: stateView, abi: StateViewAbi, functionName: "getSlot0", args: [id] }),
    reader.readContract({ address: stateView, abi: StateViewAbi, functionName: "getLiquidity", args: [id] }),
  ]);
  const [sqrtPriceX96, tick, , lpFee] = slot0 as readonly [bigint, number, number, number];
  if (sqrtPriceX96 === 0n) return null;
  return { sqrtPriceX96, tick: Number(tick), lpFee: Number(lpFee), liquidity: liquidity as bigint };
}

const Q96 = 2 ** 96;

/**
 * Human price of token0 in token1 (token1 per token0) from sqrtPriceX96, adjusted for decimals.
 * Undefined without both decimals — a raw ratio printed as a price is a plausible wrong number.
 */
export function priceFromSqrt(sqrtPriceX96: bigint, decimals0: number | undefined, decimals1: number | undefined): number | undefined {
  if (decimals0 === undefined || decimals1 === undefined) return undefined;
  // Split the square before converting: sqrtPriceX96 can exceed 2^53 by far, so convert the ratio, not the raw.
  const ratio = Number(sqrtPriceX96) / Q96;
  const p = ratio * ratio * 10 ** (decimals0 - decimals1);
  return Number.isFinite(p) && p > 0 ? p : undefined;
}

/** "1.000425", "3,412.18", "0.00002931" — enough significant digits at any magnitude. */
export function fmtPrice(p: number): string {
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(6);
  return p.toPrecision(4);
}
