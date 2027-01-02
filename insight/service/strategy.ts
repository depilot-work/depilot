import type { Address, Hex } from "viem";
import { feeAprLast24h } from "@/lib/valuation";
import { fetchPool, rangeAroundTick, type PoolStats } from "@/lib/data/pools";
import { fetchGatewayTokenPrices, gatewayPriceMap, gatewayStale } from "@/lib/data/gatewayPrices";
import { fetchGatewayPoolAprs, type GatewayPoolFacts } from "@/lib/data/exploreGateway";
import { GATEWAY_CHAINS } from "@config/discovery";
import { getTickAtSqrtRatio, poolIdOf } from "@/lib/planner/allocate";
import { sharesCurrency, slotOf } from "@/lib/planner/currency";
import { bridgeRoutes, type BridgeRoute } from "@/lib/planner/move";
import type { MoveSupport } from "@/lib/moveSupport";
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
 * **And only pools the position can reach.** A move re-deploys what the position frees; a destination
 * trading neither of its two tokens can only owe what the manager does not hold — unless the manager
 * was created from v2.2, whose `moveLiquidity` can bridge through another of its own pools (task_058).
 * So a pool with no shared currency is a candidate exactly when the manager has the bridge overload and
 * one of its priced pools connects a currency the position holds to one the destination trades. The
 * ranking still lists every pool — the number is real and worth seeing — but a pool that cannot be moved
 * into is not a suggestion.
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
  /**
   * Annualised fee APR (%) over the last 24 hours. From the Uniswap interface gateway (its rolling 24h
   * volume × fee, over its TVL) wherever the gateway lists the pool; from the analytics subgraph's last
   * COMPLETE day only for a pool the gateway does not list (task_190). Never a multi-day average.
   */
  feeAprPct?: number;
  /** Which source `feeAprPct` and `tvlUsd` came from. */
  aprSource?: "gateway" | "subgraph";
  /**
   * `tvlUsd` (and so `feeAprPct`) was valued with the prices of a gateway snapshot older than
   * GATEWAY_STALE_MS (task_219). Present only when true.
   */
  tvlStale?: boolean;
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
  /** The gateway snapshot's own clock for this chain (ISO, UTC), when it carried one (task_219). */
  gatewayDataAt?: string;
  /** The gateway's snapshot for this chain is older than GATEWAY_STALE_MS: its APRs, TVLs and prices are frozen. */
  gatewayStale?: boolean;
  /** What the ranking cannot vouch for; present only when there is something to say. */
  caveats?: string[];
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
  /**
   * Which `moveLiquidity` forms the manager's own code has (src/lib/moveSupport.ts). Optional: absent,
   * or failing, the manager is taken as unable to bridge — the answer that can only under-suggest.
   */
  moveSupport?(chainId: number, manager: Address): Promise<MoveSupport>;
};

/** Injected so tests do not need a subgraph; the real one is `fetchPool`. */
export type PoolStatsFetcher = (chainId: number, poolId: string) => Promise<PoolStats | null>;

/**
 * Injected so tests do not need the network; the real one is `fetchGatewayPoolAprs` — every V4 pool the
 * Uniswap interface gateway lists for the chain, keyed by lowercase poolId. `{}` on a non-gateway chain.
 */
export type GatewayStatsFetcher = (chainId: number) => Promise<Record<string, GatewayPoolFacts>>;

export type RankDeps = { lens: LensReader; stats?: PoolStatsFetcher; gateway?: GatewayStatsFetcher };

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

/**
 * The gateway's pool map for one ranking, bounded by the same budget as the price map: a hung gateway
 * must not hang the ranking. Unlike `rankingPrices` a failure is kept, not swallowed — it is half of the
 * reason a pool ends up unranked when the subgraph cannot answer either.
 */
export function rankingGatewayStats(
  chainId: number,
  fetchStats: GatewayStatsFetcher = fetchGatewayPoolAprs,
  timeoutMs = RANK_PRICES_TIMEOUT_MS,
): Promise<Record<string, GatewayPoolFacts>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`explore gateway timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([fetchStats(chainId), expired]).finally(() => clearTimeout(timer));
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A gateway row the ranking can stand on: a TVL above zero and an APR computed over it. */
function usableGatewayRow(row: GatewayPoolFacts | undefined): row is GatewayPoolFacts & { tvlUsd: number; aprPct: number } {
  return !!row && typeof row.tvlUsd === "number" && row.tvlUsd > 0 && typeof row.aprPct === "number" && Number.isFinite(row.aprPct);
}

export async function rankPools(chainId: number, manager: Address, deps: RankDeps): Promise<Ranking> {
  return (await rankWithConfig(chainId, manager, deps)).ranking;
}

/** `rankPools`, plus the manager config it read — suggestMove needs the pool set for bridge routes. */
async function rankWithConfig(
  chainId: number,
  manager: Address,
  deps: RankDeps,
): Promise<{ ranking: Ranking; config: ManagerConfig }> {
  // Two sources, in a fixed order (task_190).
  //
  // The Uniswap interface gateway first: one ExploreStats request per ranking covers every pool it
  // lists on the chain, with its own TVL and a 24h fee APR — the figure the app shows for the same pool.
  // Before task_190 the ranking read only The Graph, so when the Graph key ran out of credit ("payment
  // required") every pool of every manager came back unranked although the gateway knew them all.
  //
  // The subgraph is the reserve, asked only for a pool the gateway does not list (or lists with no TVL),
  // and only when a key is configured — `fetchPool` answers null without one, before any request. Its
  // TVL is valued by the app's own price map (task_155), fetched only if the reserve is actually used.
  let prices: Promise<Record<string, number>> | undefined;
  // The map's own clock, kept so a reserve TVL valued with a frozen snapshot's prices says so (task_219).
  let pricesDataAt: number | undefined;
  const loadPrices = (c: number) =>
    rankingPrices(c, (cc) =>
      gatewayPriceMap(cc).then((m) => {
        pricesDataAt = m.dataAt;
        return m.prices;
      }),
    );
  const fetchStats =
    deps.stats ?? ((c: number, id: string) => fetchPool(c, id, { prices: (prices ??= loadPrices(c)) }));
  const [config, gw] = await Promise.all([
    deps.lens.managerConfig(chainId, manager),
    rankingGatewayStats(chainId, deps.gateway).then(
      (rows) => ({ rows, error: undefined as string | undefined }),
      (err) => ({ rows: {} as Record<string, GatewayPoolFacts>, error: errText(err) }),
    ),
  ]);
  const gatewayChain = !!deps.gateway || GATEWAY_CHAINS.has(chainId);

  const ranked: RankedPool[] = [];
  const unranked: Unranked[] = [];

  for (const pool of config.pools) {
    const poolId = poolIdOf(pool.key);
    // The live tick from the lens read that produced the pool list — authoritative and current, which
    // neither source's tick is. The subgraph's is the fallback for a pool the lens reports unpriced.
    const lensTick = pool.sqrtPriceX96 > 0n ? getTickAtSqrtRatio(pool.sqrtPriceX96) : undefined;
    const base = { poolId, key: pool.key, fee: pool.key.fee, tickSpacing: pool.key.tickSpacing };

    const row = gw.rows[poolId.toLowerCase()];
    if (usableGatewayRow(row)) {
      ranked.push({
        ...base,
        symbol0: row.symbol0,
        symbol1: row.symbol1,
        tvlUsd: row.tvlUsd,
        feeAprPct: row.aprPct,
        aprSource: "gateway",
        tick: lensTick,
      });
      continue;
    }
    // Why the gateway did not settle it — the first half of an unranked reason, should the reserve fail.
    const gatewayWhy = !gatewayChain
      ? undefined
      : gw.error
        ? `gateway: ${gw.error}`
        : row?.aprStale
          ? // A frozen snapshot withholds the APR (task_218); the pool may well have liquidity (task_219).
            frozenSince(row.dataAt)
          : row
          ? "gateway lists it with no TVL"
          : "not listed by the Uniswap gateway";
    const withGateway = (why: string) => (gatewayWhy ? `${gatewayWhy}; subgraph: ${why}` : why);

    let stats: PoolStats | null = null;
    try {
      stats = await fetchStats(chainId, poolId);
    } catch (err) {
      unranked.push({ poolId, reason: `stats lookup failed: ${withGateway(errText(err))}` });
      continue;
    }
    if (!stats) {
      // No subgraph key or no subgraph for the chain, rather than anything about the pool.
      unranked.push({
        poolId,
        reason: gatewayWhy ? `stats lookup failed: ${withGateway("not configured")}` : "no pool statistics source for this chain",
      });
      continue;
    }
    if (stats.tvlUsd === undefined) {
      // A pool we cannot value has no APR base; ranking it on the index's opinion is what task_155 removed.
      unranked.push({ poolId, reason: withGateway(`TVL not valued: no USD price for ${stats.unpriced?.join(", ") || "a token"}`) });
      continue;
    }
    const feeApr = feeAprLast24h(stats.days, stats.tvlUsd, stats.indexedAt);
    if (feeApr === undefined) {
      unranked.push({ poolId, reason: withGateway("no complete day of fee data, or zero TVL") });
      continue;
    }
    ranked.push({
      // Fee from the manager's own PoolKey, not the subgraph row: since task_122 `stats.fee` is absent
      // when the row's feeTier does not reproduce the poolId, and the key is what the chain accepts.
      ...base,
      symbol0: stats.symbol0,
      symbol1: stats.symbol1,
      tvlUsd: stats.tvlUsd,
      feeAprPct: feeApr,
      aprSource: "subgraph",
      tick: lensTick ?? stats.tick,
    });
  }

  ranked.sort((a, b) => (b.feeAprPct ?? 0) - (a.feeAprPct ?? 0));

  // Freshness of the gateway for this chain (task_219). The pool map and the price map are the same
  // ExploreStats snapshot; either one known to be old makes every figure valued from it old.
  const rows = Object.values(gw.rows);
  const rowsDataAt = rows.reduce<number | undefined>((m, r) => (r.dataAt !== undefined && (m === undefined || r.dataAt > m) ? r.dataAt : m), undefined);
  const rowsStale = rows.some((r) => r.aprStale);
  const pricesStale = gatewayStale(pricesDataAt, Date.now());
  const stale = rowsStale || pricesStale;
  const dataAt = rowsStale ? rowsDataAt : pricesStale ? pricesDataAt : (rowsDataAt ?? pricesDataAt);
  const ranking: Ranking = { chainId, manager, ranked, unranked };
  if (dataAt !== undefined) ranking.gatewayDataAt = isoAt(dataAt);
  if (dataAt !== undefined || stale) ranking.gatewayStale = stale;
  if (stale) {
    // A reserve TVL is valued with the gateway's price map — the same frozen snapshot.
    for (const p of ranked) if (p.aprSource === "subgraph") p.tvlStale = true;
    ranking.caveats = [staleCaveat(dataAt)];
  }
  return { ranking, config };
}

const isoAt = (ms: number) => new Date(ms).toISOString();

const frozenSince = (dataAt: number | undefined) => `gateway data frozen${dataAt !== undefined ? ` since ${isoAt(dataAt)}` : ""}`;

const staleCaveat = (dataAt: number | undefined) =>
  `The Uniswap gateway's data for this chain is stale (${frozenSince(dataAt)}): its APRs are withheld and its TVLs and token prices are that old snapshot's. Pools are ranked on the subgraph reserve where it answered, and any TVL valued with the gateway's prices (\`tvlStale\`) is as old as the snapshot.`;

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
    /**
     * Present when the move bridges (v2.2 managers only): the destination shares no currency with the
     * position, or shares one and a pool connects the other side (task_336) — the pool `propose_move`
     * is expected to bridge through, and what it would sell and buy there. The local
     * server picks and sizes the bridge itself; this says the move is reachable and how.
     */
    bridge?: { poolId: Hex; sell: Address; buy: Address };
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
const BASE_CAVEATS = [
  "Fee APR is the last 24 hours annualised (the Uniswap gateway's figure; the subgraph's last complete day for a pool the gateway does not list), not a forecast — a pool that paid well yesterday may not today.",
  "Fees already earned are realised by the move, not carried: the destination starts from zero.",
  "The comparison ignores impermanent loss and any price divergence between the two pools.",
  "Only the currency the two pools share re-deploys directly. If they share one, the other side is bridged on a v2.2 manager when one of its pools connects it (see `bridge`); otherwise it lands on the manager as an idle balance and stops earning until it is allocated or swapped.",
  "The destination range is a symmetric default around the live tick; a narrower range earns more while it stays in range and nothing once it leaves.",
  "Moving costs gas and briefly crosses the spread on any pre-swap the destination needs.",
];

/** Added when the suggestion needs a bridge: what that costs and what it needs. */
const BRIDGE_CAVEATS = [
  "The move bridges: a side of the position the destination does not trade is swapped, in one of the manager's own pools, into one it does; a side no pool connects stays on the manager as idle. The bridge converts at that pool's price and pays its fee and price impact (it is how a manager's ETH and WETH pools reach each other: an operator cannot wrap).",
  "An operator's bridge swap is checked by the price oracle on the bridge pool, which needs fresh USD feeds for both of its currencies.",
];

/**
 * The bridge `propose_move` would take into `dest`, or undefined: a route from a currency the position
 * holds (any amount, when the lens did not report amounts) to one the destination trades, preferring the
 * side worth more at the source pool's price.
 */
function bridgeFor(position: PositionView, dest: PoolKey, pools: ManagerConfig["pools"]): BridgeRoute | undefined {
  const held = (r: BridgeRoute) => {
    const amt = slotOf(position.key, r.sell) === 0 ? position.amount0 : position.amount1;
    return amt === undefined ? 1 : Number(amt) * (slotOf(position.key, r.sell) === 0 ? srcPrice(position) : 1);
  };
  let best: BridgeRoute | undefined;
  for (const r of bridgeRoutes(position.key, dest, pools)) {
    if (!(held(r) > 0)) continue;
    if (!best || held(r) > held(best)) best = r;
  }
  return best;
}

const srcPrice = (p: PositionView) => (p.sqrtPriceX96 ? (Number(p.sqrtPriceX96) / 2 ** 96) ** 2 : 1);

export async function suggestMove(
  chainId: number,
  manager: Address,
  salt: Hex,
  deps: RankDeps & { minGainPct?: number },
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

  const { ranking, config } = await rankWithConfig(chainId, manager, deps);
  const CAVEATS = ranking.caveats ? [...BASE_CAVEATS, ...ranking.caveats] : BASE_CAVEATS;
  const current =ranking.ranked.find((p) => p.poolId.toLowerCase() === currentPoolId.toLowerCase());
  // Asked only when some better-paying pool shares nothing with the position: the answer is one more
  // pair of eth_getCode reads, and a failed read means "cannot bridge" — it can only under-suggest.
  // task_336: also when a pool shares only one currency — a v2.2 manager bridges the other side instead
  // of leaving it idle (WETH/USDC → ETH/USDC), which the suggestion should say.
  const needsAsk = ranking.ranked.some(
    (p) => !sharesCurrency(position.key, p.key) || bridgeRoutes(position.key, p.key, config.pools).length > 0,
  );
  const canBridge =
    needsAsk && deps.lens.moveSupport
      ? await deps.lens.moveSupport(chainId, manager).then((s) => s.bridge, () => false)
      : false;
  const bridgeTo = (p: RankedPool) => (canBridge ? bridgeFor(position, p.key, config.pools) : undefined);
  // The ranking keeps every pool; the candidates are the ones this position can actually reach. The
  // current pool shares both currencies with itself, so the "already in the best pool" branch below
  // still fires when it should.
  const reachable = ranking.ranked.filter((p) => sharesCurrency(position.key, p.key) || !!bridgeTo(p));
  const best = reachable[0];

  const from = {
    salt,
    poolId: currentPoolId,
    liquidity: position.liquidity.toString(),
    feeAprPct: current?.feeAprPct,
  };

  if (!best) {
    const reason = ranking.ranked.length
      ? `no scored pool in this manager shares a currency with this position${canBridge ? " or is one bridge swap away from it" : ""}, so there is nothing it can be moved into`
      : "no pool in this manager could be scored";
    return { chainId, manager, from, holdReason: reason, ranking, caveats: CAVEATS };
  }
  if (best.poolId.toLowerCase() === currentPoolId.toLowerCase()) {
    // "Best of what it can reach" and "best in the manager" are different claims, and reporting the
    // second when only the first is true reads as "nothing better exists" when something better does.
    const betterButUnreachable = ranking.ranked.find(
      (p) => (p.feeAprPct ?? 0) > (best.feeAprPct ?? 0) && !reachable.includes(p),
    );
    const why = canBridge
      ? "and none of the manager's other pools connects the two for a bridge swap"
      : "and this manager was created before v2.2, so its move cannot bridge through another pool";
    const holdReason = betterButUnreachable
      ? `the position is already in the best-paying pool it can reach; ${betterButUnreachable.poolId} pays more but shares no currency with it, ${why}, so a move could not be funded`
      : "the position is already in the best-paying pool of this manager";
    return { chainId, manager, from, holdReason, ranking, caveats: CAVEATS };
  }
  // A comparison standing on a frozen gateway snapshot — its APR, or a TVL valued with its prices — is
  // not a reason to move real liquidity (task_219). Err only towards holding: an unscored current pool
  // on a frozen chain holds for this reason too.
  const onFrozen = (p: RankedPool | undefined) => !p || p.aprSource === "gateway" || !!p.tvlStale;
  if (ranking.gatewayStale && (onFrozen(best) || onFrozen(current))) {
    const at = ranking.gatewayDataAt ? Date.parse(ranking.gatewayDataAt) : undefined;
    return {
      chainId,
      manager,
      from,
      holdReason: `${frozenSince(at)}: the pools' figures on this chain are valued from that snapshot, so no move is suggested until it refreshes`,
      ranking,
      caveats: CAVEATS,
    };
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
  if (best.tick === undefined) {
    // Neither the lens nor a source gave the destination's price; a range centred on tick 0 would be a
    // guess that, for any non-parity pair, lies nowhere near the market.
    return { chainId, manager, from, holdReason: "the destination pool's live price could not be read, so no range can be centred on it", ranking, caveats: CAVEATS };
  }
  const range = rangeAroundTick(best.tickSpacing, best.tick);
  const bridge = bridgeTo(best);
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
      ...(bridge ? { bridge: { poolId: poolIdOf(bridge.pool.key), sell: bridge.sell, buy: bridge.buy } } : {}),
    },
    ranking,
    caveats: bridge ? [...CAVEATS, ...BRIDGE_CAVEATS] : CAVEATS,
  };
}
