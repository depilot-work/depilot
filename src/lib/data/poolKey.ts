import { type Address, keccak256, encodeAbiParameters } from "viem";

// PoolKey ↔ poolId arithmetic shared by every discovery source. In V4
//   poolId = keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks))
// with currency0 < currency1. Neither the explore gateway nor the official subgraphs can be trusted
// for `fee`: both report an *effective* fee on some chains (task_021, task_105), and the gateway omits
// tickSpacing altogether. The poolId is the one field that cannot lie, so every candidate is either
// verified against it or recovered from it here.

export const ZERO_HOOKS: Address = "0x0000000000000000000000000000000000000000";
const TICK_SPACING_MAX = 2000; // covers every real stable-pool spacing (1, 10, 60, 200, customs)
// Static fee tiers a V4 pool may have been created at, to try when the gateway's reported fee does
// not reproduce the poolId. 0 covers zero-fee pools.
const STATIC_FEE_TIERS = [100, 200, 300, 400, 500, 1000, 2500, 3000, 5000, 10000, 20000, 30000, 0];
// Spacings those tiers are created with in practice. Probing the tier×spacing grid is ~180 hashes
// and, measured against every hookless V4 pool the gateway lists on all four chains, recovers
// exactly what an exhaustive tier×1..2000 sweep does (234/234) — for 1/25th of the time (4.1 s vs
// 104 s). Widening this list is cheap; widening the sweep is not.
const COMMON_TICK_SPACINGS = [1, 2, 4, 8, 10, 20, 40, 50, 60, 100, 200, 400, 600, 1200];
const POOL_KEY_ABI = [
  { type: "address" }, // currency0
  { type: "address" }, // currency1
  { type: "uint24" }, //  fee
  { type: "int24" }, //   tickSpacing
  { type: "address" }, // hooks
] as const;

// How far below the reported fee the third probe looks. The effective fee the gateway (and the
// official subgraphs) report sits a fixed fraction ABOVE the PoolKey fee — observed ×1.25 on every
// chain (5 → 6, 8 → 10, 25 → 31, 45 → 57, 68 → 86, 100 → 125, 500 → 625, 10000 → 10990 is ×1.10) —
// so the real fee is always close underneath, and a descending sweep hits within a few steps. The
// band is capped so a genuine miss (a hooked pool with an exotic key, e.g. Base 900100/18000) costs
// FEE_BAND × |COMMON_TICK_SPACINGS| = 14k hashes (~0.5 s) and not millions; a fee more than 1000
// below its effective value would be a ×1.25 of a fee above 4000, and those are static tiers the
// first probe already covers.
const FEE_BAND = 1000;

/// Recover a hookless pool's PoolKey fee + tickSpacing by matching its poolId, or null when no
/// hooks=0 key reproduces it (the pool is hooked, or its spacing is outside the searched range).
///
/// Three probes, in this order:
///  1. the static tier × common spacing grid — what an effective-fee row resolves to
///     (3499 → 3000/60, 625 → 500/10, 125 → 100/1, 20980 → 20000/400);
///  2. `gatewayFee` swept across the spacing range — where the gateway reports the true PoolKey fee
///     it is often a non-standard value no tier list would contain (Unichain USDC/USDT0 at
///     18/20/29/40, mainnet USDE/USDC at 25), and the spacing is then almost always 1, so the sweep
///     exits on its first iteration;
///  3. every fee from `gatewayFee - 1` down through a band of FEE_BAND, × common spacings — the
///     effective-fee row whose PoolKey fee is itself non-standard (mainnet USDT/USDS 6 → 5/1,
///     USDC/USDT 9 → 7/1 and 12 → 10/1, DAI/USDT 86 → 68/1). Until 2026-09-16 these were dropped
///     as "hooked", which on mainnet was all eight stable pools the gateway lists — the shelf showed
///     one pool and `discovery:1` went red every cycle (task_105, task_106).
///
/// Order is a pure speed choice: a poolId has exactly one preimage, so whichever probe hits is the
/// right answer, and a miss is proof the pool is hooked rather than a guess gone wrong.
export function resolvePoolKeyParams(
  poolId: string,
  currency0: Address,
  currency1: Address,
  gatewayFee: number,
): { fee: number; tickSpacing: number } | null {
  const memoKey = `${poolId.toLowerCase()}|${currency0.toLowerCase()}|${currency1.toLowerCase()}|${gatewayFee}`;
  const known = resolved.get(memoKey);
  if (known !== undefined) return known;
  const answer = sweep(poolId, currency0, currency1, gatewayFee);
  if (resolved.size >= RESOLVED_MAX) resolved.clear();
  resolved.set(memoKey, answer);
  return answer;
}

/**
 * Answers of {@link resolvePoolKeyParams}, misses included, for the life of the process (task_166).
 *
 * A poolId has exactly one preimage, so for the same inputs the answer can never change — and the
 * sweep is synchronous keccak, up to ~16k hashes for a row that does not reproduce. Every discovery
 * cycle re-ran it for the same Arbitrum and Base rows: on 2026-10-11, eight shelves revalidating
 * together stopped the event loop for 4.1–4.3 s per round, which fired every timer in the process that
 * late — the subgraph window budget among them (`ms` 22 644 against a 10 000 budget, task_164). Now the
 * sweep runs once per pool per process. `gatewayFee` is part of the key because it decides the bands
 * searched, and so whether a miss is final.
 */
const resolved = new Map<string, { fee: number; tickSpacing: number } | null>();
/** A few thousand distinct pools exist across the four chains; this only bounds a pathological feed. */
const RESOLVED_MAX = 50_000;

/**
 * Hand the event loop back between rows of a sweep. The memo makes every cycle after the first free,
 * but the first one after a start still hashes every new row: 13.3 s of blocked loop on 2026-10-11 with
 * eight shelves cold. Yielding per row bounds a stall to the slowest single row (~0.5 s for a full miss)
 * instead of the sum of all of them, so timers and requests get in between (task_166).
 */
export const yieldToLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

function sweep(
  poolId: string,
  currency0: Address,
  currency1: Address,
  gatewayFee: number,
): { fee: number; tickSpacing: number } | null {
  const target = poolId.toLowerCase();
  const idOf = (fee: number, ts: number) =>
    keccak256(encodeAbiParameters(POOL_KEY_ABI, [currency0, currency1, fee, ts, ZERO_HOOKS])).toLowerCase();

  for (const fee of STATIC_FEE_TIERS) {
    for (const tickSpacing of COMMON_TICK_SPACINGS) {
      if (idOf(fee, tickSpacing) === target) return { fee, tickSpacing };
    }
  }
  for (let ts = 1; ts <= TICK_SPACING_MAX; ts++) {
    if (idOf(gatewayFee, ts) === target) return { fee: gatewayFee, tickSpacing: ts };
  }
  const floor = Math.max(0, Math.floor(gatewayFee) - FEE_BAND);
  for (let fee = Math.floor(gatewayFee) - 1; fee >= floor; fee--) {
    for (const tickSpacing of COMMON_TICK_SPACINGS) {
      if (idOf(fee, tickSpacing) === target) return { fee, tickSpacing };
    }
  }
  return null;
}

/// True when `(currency0, currency1, fee, tickSpacing, hooks)` hashes to `poolId` — the one check
/// that separates a PoolKey the chain will accept from a plausible-looking one it will not.
export function poolIdMatches(
  poolId: string,
  currency0: Address,
  currency1: Address,
  fee: number,
  tickSpacing: number,
  hooks: Address = ZERO_HOOKS,
): boolean {
  return (
    keccak256(encodeAbiParameters(POOL_KEY_ABI, [currency0, currency1, fee, tickSpacing, hooks])).toLowerCase() ===
    poolId.toLowerCase()
  );
}

/// The fee and tickSpacing a subgraph row REALLY has: the reported pair when it reproduces the poolId,
/// the recovered pair when it does not (an effective-fee row, see above), null when no key does.
///
/// One helper for both readers of a subgraph row. `fetchHooklessPools` has checked its rows this way
/// since task_105; `fetchPool` — the pool page — kept printing `feeTier` as is, so the shelf called
/// Arbitrum USDC/USDT a 0.05 % pool and the page for the same poolId said 0.0625 % (task_122).
/// Recovery only searches hookless keys, so a hooked pool is verified as reported or not at all.
export function verifyPoolKey(
  poolId: string,
  currency0: Address,
  currency1: Address,
  fee: number,
  tickSpacing: number,
  hooks: Address = ZERO_HOOKS,
): { fee: number; tickSpacing: number } | null {
  if (poolIdMatches(poolId, currency0, currency1, fee, tickSpacing, hooks)) return { fee, tickSpacing };
  if (hooks.toLowerCase() !== ZERO_HOOKS) return null;
  return resolvePoolKeyParams(poolId, currency0, currency1, fee);
}
