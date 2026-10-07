import type { Address, Hex } from "viem";
import { feeAprLast24h } from "@/lib/valuation";
import { fetchPool, rangeAroundTick, type PoolStats } from "@/lib/data/pools";
import { fetchGatewayTokenPrices } from "@/lib/data/gatewayPrices";
import { poolIdOf } from "@/lib/planner/allocate";
import { sharesCurrency } from "@/lib/planner/currency";
import type { ManagerConfig, PoolKey, PositionView } from "@/lib/types";

/**
 * The strategy side: which of a manager's pools is currently paying best, and whether that is worth
 * moving to.
 *
 * Two rules run through everything here.
 *
 * **Only the manager's own pools are candidates.** `moveLiquidity` can target a pool only if it is in
 * the set the owner fixed when the manager was created — anything else reverts `UnknownPool`. A
 * suggestion that named the highest-yielding pool on the chain would look smarter and be useless, so
 * the candidate set is read from the manager itself, not from a market-wide ranking.
 *
 * **And only pools that share a currency with the position.** A move re-deploys what the position
 * frees; a destination trading neither of its two tokens can only owe what the manager does not hold.
 * The ranking still lists every pool — the number is real and worth seeing — but a pool that cannot be
 * moved into is not a suggestion.
 *
 * **This returns numbers, never calldata.** The suggestion is `poolId`, ticks and an amount; turning
 * that into a transaction happens in the local server that holds the key, which re-derives every one of
 * them against chain state and passes them through the same policy and oracle guard as a hand-written
 * call. A wrong suggestion here costs a rejected proposal, not funds.
 */

export type RankedPool = {
  poolId: Hex;
  /** The pool's key — what decides whether a given position can actually be moved into it. */
  key: PoolKey;
  fee: number;
  tickSpacing: number;
  symbol0?: string;
  symbol1?: string;
  tvlUsd?: number;
  /** Annualised fee APR (%) over the last COMPLETE day — the same figure the app headlines. */
  feeAprPct?: number;
  /** Live tick, used to centre a destination range. */
  tick?: number;
};

export type Unranked = { poolId: Hex; reason: string };

export type Ranking = {
  chainId: number;
  manager: Address;
  ranked: RankedPool[];
  /** Pools that could not be scored, and why — a pool missing from a ranking is not a bad pool. */
  unranked: Unranked[];
};

export type ContractClient = {
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }): Promise<unknown>;
};

export type LensReader = {
  managerConfig(chainId: number, manager: Address): Promise<ManagerConfig>;
  positions(chainId: number, manager: Address): Promise<readonly PositionView[]>;
};

/** Injected so tests do not need a subgraph; the real one is `fetchPool`. */
export type PoolStatsFetcher = (chainId: number, poolId: string) => Promise<PoolStats | null>;

/**
 * How long a ranking waits for the gateway's price map. ExploreStats is ~1 s on a good hour and ten on
 * a bad one; past this the pools are valued with no map, as the app does when /api/prices fails.
 */
export const RANK_PRICES_TIMEOUT_MS = 5_000;

/**
 * The gateway price map, or `{}` when the gateway refuses or hangs. Taken bare, a gateway 5xx sent every
 * pool of the manager to `unranked` ("stats lookup failed: explore gateway 5xx") although the subgraph
 * had answered, and a hung gateway hung the ranking (hygiene 35.1). The app reads the same map with
 * `tokenPricesUsd(c).catch(() => ({}))`.
 */
export function rankingPrices(
  chainId: number,
  fetchPrices: (chainId: number) => Promise<Record<string, number>> = fetchGatewayTokenPrices,
  timeoutMs = RANK_PRICES_TIMEOUT_MS,
): Promise<Record<string, number>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<Record<string, number>>((resolve) => {
    timer = setTimeout(() => resolve({}), timeoutMs);
  });
  return Promise.race([fetchPrices(chainId).catch(() => ({})), expired]).finally(() => clearTimeout(timer));
}

export async function rankPools(
  chainId: number,
  manager: Address,
  deps: { lens: LensReader; stats?: PoolStatsFetcher },
): Promise<Ranking> {
  // The pool's TVL by the app's own price map, as the shelf and the pool page value it (task_155) —
  // one gateway request per ranking, made only if a pool actually needs it. Not the index's USD figure:
  // a $3.19B TVL on a dust pool ranks it by a fee APR of nothing.
  let prices: Promise<Record<string, number>> | undefined;
  const fetchStats =
    deps.stats ?? ((c: number, id: string) => fetchPool(c, id, { prices: (prices ??= rankingPrices(c)) }));
  const config = await deps.lens.managerConfig(chainId, manager);

  const ranked: RankedPool[] = [];
  const unranked: Unranked[] = [];

  for (const pool of config.pools) {
    const poolId = poolIdOf(pool.key);
    let stats: PoolStats | null = null;
    try {
      stats = await fetchStats(chainId, poolId);
    } catch (err) {
      unranked.push({ poolId, reason: `stats lookup failed: ${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    if (!stats) {
      // Usually "this chain has no analytics subgraph configured" rather than anything about the pool.
      unranked.push({ poolId, reason: "no pool statistics source for this chain" });
      continue;
    }
    if (stats.tvlUsd === undefined) {
      // A pool we cannot value has no APR base; ranking it on the index's opinion is what task_155 removed.
      unranked.push({ poolId, reason: `TVL not valued: no USD price for ${stats.unpriced?.join(", ") || "a token"}` });
      continue;
    }
    const feeApr = feeAprLast24h(stats.days, stats.tvlUsd, stats.indexedAt);
    if (feeApr === undefined) {
      unranked.push({ poolId, reason: "no complete day of fee data, or zero TVL" });
      continue;
    }
    ranked.push({
      poolId,
      key: pool.key,
      // From the manager's own PoolKey, not the subgraph row: since task_122 `stats.fee` is absent
      // when the row's feeTier does not reproduce the poolId, and the key is what the chain accepts.
      fee: pool.key.fee,
      tickSpacing: pool.key.tickSpacing,
      symbol0: stats.symbol0,
      symbol1: stats.symbol1,
      tvlUsd: stats.tvlUsd,
      feeAprPct: feeApr,
      tick: stats.tick,
    });
  }

  ranked.sort((a, b) => (b.feeAprPct ?? 0) - (a.feeAprPct ?? 0));
  return { chainId, manager, ranked, unranked };
}

export type MoveSuggestion = {
  chainId: number;
  manager: Address;
  /** The position as it is now. */
  from: { salt: Hex; poolId: Hex; liquidity: string; feeAprPct?: number };
  /** Present only when moving is worth it by the stated threshold. */
  move?: {
    toPoolId: Hex;
    tickLower: number;
    tickUpper: number;
    /** Whole position. Base units as a decimal string, as everywhere else. */
    liquidityToPull: string;
    feeAprPct: number;
    gainPct: number;
  };
  /** Why there is no suggestion, when there is none. */
  holdReason?: string;
  /** The full ranking, so the decision can be disagreed with rather than taken on faith. */
  ranking: Ranking;
  /** Everything this comparison does NOT account for. Not boilerplate — see the note below. */
  caveats: string[];
};

/**
 * The caveats are part of the answer, not a disclaimer.
 *
 * An agent reading a single APR number will treat it as a forecast unless told otherwise, and each of
 * these is a way the number can be right and the decision still wrong. They are returned with every
 * suggestion because the one time they are omitted is the time they mattered.
 */
const CAVEATS = [
  "Fee APR is measured over the last complete day, not forecast — a pool that paid well yesterday may not today.",
  "Fees already earned are realised by the move, not carried: the destination starts from zero.",
  "The comparison ignores impermanent loss and any price divergence between the two pools.",
  "Only the currency the two pools share re-deploys. If they share one, the other side lands on the manager as an idle balance and stops earning until it is allocated or swapped.",
  "The destination range is a symmetric default around the live tick; a narrower range earns more while it stays in range and nothing once it leaves.",
  "Moving costs gas and briefly crosses the spread on any pre-swap the destination needs.",
];

export async function suggestMove(
  chainId: number,
  manager: Address,
  salt: Hex,
  deps: { lens: LensReader; stats?: PoolStatsFetcher; minGainPct?: number },
): Promise<MoveSuggestion> {
  // A threshold rather than "any improvement": the difference between two pools' daily APR is noisy,
  // and moving is not free. One percentage point is a starting default, not a discovered constant.
  const minGain = deps.minGainPct ?? 1;

  const positions = await deps.lens.positions(chainId, manager);
  const position = positions.find((p) => p.salt.toLowerCase() === salt.toLowerCase());
  if (!position) {
    throw new Error(`No open position ${salt} on manager ${manager}. It may have been closed.`);
  }
  const currentPoolId = poolIdOf(position.key);

  const ranking = await rankPools(chainId, manager, deps);
  const current = ranking.ranked.find((p) => p.poolId.toLowerCase() === currentPoolId.toLowerCase());
  // The ranking keeps every pool; the candidates are the ones this position can actually reach. The
  // current pool shares both currencies with itself, so the "already in the best pool" branch below
  // still fires when it should.
  const reachable = ranking.ranked.filter((p) => sharesCurrency(position.key, p.key));
  const best = reachable[0];

  const from = {
    salt,
    poolId: currentPoolId,
    liquidity: position.liquidity.toString(),
    feeAprPct: current?.feeAprPct,
  };

  if (!best) {
    const reason = ranking.ranked.length
      ? "no scored pool in this manager shares a currency with this position, so there is nothing it can be moved into"
      : "no pool in this manager could be scored";
    return { chainId, manager, from, holdReason: reason, ranking, caveats: CAVEATS };
  }
  if (best.poolId.toLowerCase() === currentPoolId.toLowerCase()) {
    // "Best of what it can reach" and "best in the manager" are different claims, and reporting the
    // second when only the first is true reads as "nothing better exists" when something better does.
    const betterButUnreachable = ranking.ranked.find(
      (p) => (p.feeAprPct ?? 0) > (best.feeAprPct ?? 0) && !sharesCurrency(position.key, p.key),
    );
    const holdReason = betterButUnreachable
      ? `the position is already in the best-paying pool it can reach; ${betterButUnreachable.poolId} pays more but shares no currency with it, so a move could not be funded`
      : "the position is already in the best-paying pool of this manager";
    return { chainId, manager, from, holdReason, ranking, caveats: CAVEATS };
  }
  if (current?.feeAprPct === undefined) {
    // Without a figure for where it is now there is no gain to measure. Refusing beats comparing
    // against an assumed zero, which would make every unmeasurable pool look worth leaving.
    return { chainId, manager, from, holdReason: "the current pool could not be scored, so there is nothing to compare against", ranking, caveats: CAVEATS };
  }

  const gain = (best.feeAprPct ?? 0) - current.feeAprPct;
  if (gain < minGain) {
    return {
      chainId,
      manager,
      from,
      holdReason: `the best pool pays ${gain.toFixed(2)} points more, under the ${minGain} point threshold`,
      ranking,
      caveats: CAVEATS,
    };
  }

  // Centred on the destination's live tick, using the same helper the app uses, so a suggestion and a
  // range picked by hand in the UI agree about what "default" means.
  const range = rangeAroundTick(best.tickSpacing, best.tick ?? 0);
  return {
    chainId,
    manager,
    from,
    move: {
      toPoolId: best.poolId,
      tickLower: range.tickLower,
      tickUpper: range.tickUpper,
      liquidityToPull: position.liquidity.toString(),
      feeAprPct: best.feeAprPct ?? 0,
      gainPct: gain,
    },
    ranking,
    caveats: CAVEATS,
  };
}
