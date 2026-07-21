import { formatUnits } from "viem";

// USD pricing core (pure). The pricing service resolves a token's USD in a strict fallback order —
// Uniswap API → Uniswap pool spot → Chainlink oracle — and these helpers are the building blocks used
// by each source plus the resolver. All display USD flows through here; executable pull sizing keeps
// using the live pool price directly (see planner/withdraw.ts:otherToStable).

/** USD value of a raw token amount at a per-whole-token USD price. */
export function valueUsd(raw: bigint, decimals: number, priceUsd: number): number {
  return Number(formatUnits(raw, decimals)) * priceUsd;
}

/**
 * Chainlink `latestRoundData()` → USD, applying the on-chain guard's freshness rules
 * (ChainlinkPriceOracle._read): reject non-positive answers, a zero/future timestamp, and answers older
 * than the feed heartbeat. Returns `undefined` (no opinion) on any of those — never a stale price.
 */
export function chainlinkPriceUsd(args: {
  answer: bigint;
  feedDecimals: number;
  updatedAt: bigint;
  heartbeat: number;
  nowSec: bigint;
}): number | undefined {
  const { answer, feedDecimals, updatedAt, heartbeat, nowSec } = args;
  if (answer <= 0n) return undefined;
  if (updatedAt === 0n || updatedAt > nowSec) return undefined;
  if (nowSec - updatedAt > BigInt(heartbeat)) return undefined;
  return Number(answer) / 10 ** feedDecimals;
}

/**
 * Derive a token's USD from a Uniswap pool's live spot, given the OTHER leg's USD price (typically a
 * $1 stable, or a token already priced by a higher source). `sqrtPriceX96` is the pool price; the human
 * ratio currency1/currency0 is `(sqrtP/2^96)^2 · 10^(dec0-dec1)`. Returns `undefined` without a live
 * price or a positive anchor.
 */
export function poolTokenUsd(args: {
  sqrtPriceX96: bigint;
  tokenIsCurrency0: boolean;
  dec0: number;
  dec1: number;
  otherUsd: number;
}): number | undefined {
  const { sqrtPriceX96, tokenIsCurrency0, dec0, dec1, otherUsd } = args;
  if (sqrtPriceX96 <= 0n || !(otherUsd > 0)) return undefined;
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  const priceC1PerC0 = ratio * ratio * 10 ** (dec0 - dec1); // human currency1 per human currency0
  if (!(priceC1PerC0 > 0) || !Number.isFinite(priceC1PerC0)) return undefined;
  // token = currency0 → 1 c0 buys priceC1PerC0 c1 (each worth otherUsd). token = currency1 → inverse.
  return tokenIsCurrency0 ? priceC1PerC0 * otherUsd : otherUsd / priceC1PerC0;
}

/** First positive, defined price across the source order (Uniswap API → pool → oracle). */
export function resolvePriceUsd(...sources: Array<number | undefined>): number | undefined {
  for (const s of sources) if (s !== undefined && Number.isFinite(s) && s > 0) return s;
  return undefined;
}
