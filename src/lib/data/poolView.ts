import { resolvePoolApr, type PoolApr } from "@/lib/data/poolApr";
import { withholdStaleFacts, type GatewayPoolDetail, type GatewayPoolFacts } from "@/lib/data/exploreGateway";
import { gatewayStale } from "@/lib/data/gatewayPrices";
import { PoolStatsRejected, type PoolCandidate, type PoolDay, type PoolStats } from "@/lib/data/pools";
import { v4SubgraphUrl } from "@config/subgraphs";
import type { PoolChainState } from "@/lib/data/poolState";
import { fmtUsd } from "@/lib/format";

// Что вообще известно про один пул — собранное из всех источников, которые могут ответить.
//
// Появилось в task_066 против конкретного дефекта: устойчивость к отказу сабграфа была написана
// дважды — в `discoverPools` (task_029) и в `/api/pool/[chainId]/[poolId]/route.ts` (task_056), — а
// страница `/pool/...`, выросшая из того же `fetchPool`, осталась без неё. В итоге на трёх сетях из
// пяти карточка пула не показывалась НИКОГДА (у них нет сабграфа в `config/subgraphs.ts`), а на
// четвёртой она 29 часов отдавала «Failed to load pool.», пока индексеры The Graph лежали, — при
// том что соседний роут в ту же секунду отвечал 200 и отдавал APR с гейтвея.
//
// Поэтому логика живёт здесь, а не у одного из потребителей: чинить дрейф копий, создавая третью
// копию, — это не чинить его. Зависимости передаются снаружи (тот же приём, что в `poolApr.ts`:
// «kept out of the route handler so it is testable without Next's cache»), потому что у роута и у
// страницы РАЗНЫЕ политики кэширования, и это единственное, что у них должно остаться разным.

/**
 * What is known about the pool from the gateway (or, failing it, from discovery). Every field is
 * optional — and that is the point, not carelessness: the sources know different things, and a card
 * must leave out what it does not know rather than print a plausible zero.
 */
export type PoolFacts = {
  currency0?: string;
  currency1?: string;
  symbol0?: string;
  symbol1?: string;
  decimals0?: number;
  decimals1?: number;
  /** The PoolKey fee, verified against the poolId — never the gateway's effective fee. */
  fee?: number;
  tickSpacing?: number;
  hooks?: string;
  tvlUsd?: number;
  tvlToken0?: number;
  tvlToken1?: number;
  volume24hUsd?: number;
  /** Fees over the same 24 hours: volume × the gateway's effective fee. */
  fees24hUsd?: number;
  txCount?: number;
  /** Unix seconds. */
  createdAt?: number;
};

/** Where the backup index stands when it was needed: off (no key / key refused) or failed. */
export type ReserveState = "off" | "failed";

export type PoolView = {
  /**
   * The subgraph's full record, or null. The Graph is a RESERVE since task_189: asked only when the
   * per-pool gateway has no answer, so on a healthy day this is null and `facts` carries the pool.
   * Never synthesised — see the comment in the route.
   */
  pool: PoolStats | null;
  /** The pool as the gateway (or discovery) knows it. Absent when nobody does. */
  facts?: PoolFacts;
  apr?: PoolApr;
  /**
   * No APR, because the ExploreStats snapshot that would give it is frozen (task_218): epoch ms of
   * that snapshot. Absent whenever `apr` is present.
   */
  aprStaleSince?: number;
  /**
   * The pool's live state from the chain (StateView, task_191): price, current tick, active liquidity.
   * Absent when the chain cannot be read here or the pool is not initialised.
   */
  state?: PoolChainState;
  /** The chain was asked and did not answer. */
  stateError?: string;
  /** Daily volume and fees, newest first — from the gateway, else from the reserve. */
  days?: PoolDay[];
  daysSource?: "gateway" | "subgraph";
  /** The per-pool gateway was asked and did not answer (as opposed to not listing the pool). */
  gatewayError?: string;
  /** The reserve was asked and failed. Not fatal — rides along beside whatever did answer. */
  poolError?: string;
  /** Set when the reserve was needed and is off or failed — so copy can say which. */
  reserve?: ReserveState;
  /**
   * Set beside `poolError` when the index DID answer and its record was refused (task_125): the
   * page must not tell the reader the index is "not answering" when it answered a negative balance.
   */
  reason?: PoolStatsRejected["reason"];
};

export type PoolViewDeps = {
  /** The reserve: usually `fetchPool`, wrapped in the caller's cache. Throws — that is part of its contract. */
  loadPool: (chainId: number, poolId: string) => Promise<PoolStats | null>;
  loadGatewayAprs: (chainId: number) => Promise<Record<string, GatewayPoolFacts>>;
  /**
   * The per-pool gateway record (task_189) — the primary source. Optional so a caller that predates it
   * keeps the old behaviour (the subgraph first); both the route and the page pass it.
   */
  loadGatewayPool?: (chainId: number, poolId: string) => Promise<GatewayPoolDetail | null>;
  /**
   * Whether the reserve can be asked at all on this chain (a configured subgraph id AND a key).
   * Defaults to `v4SubgraphUrl`; injected by tests. False means `loadPool` is not called.
   */
  reserveOn?: (chainId: number) => boolean;
  /**
   * The pool's live state from the chain (task_191). Optional: the route's wire format does not carry
   * it; the page does. Runs alongside the gateway, not after it.
   */
  loadPoolState?: (chainId: number, poolId: string) => Promise<PoolChainState | null>;
  /**
   * The chain's discovery list. Optional: the route does not need it, the page does — for the facts
   * card when neither the gateway's per-pool record nor the reserve has the pool.
   */
  loadCandidates?: (chainId: number) => Promise<PoolCandidate[]>;
};

/** A Graph that refuses the key is OFF, not down: waiting will not bring it back (2026-10-22). */
const KEY_REFUSED = /payment required|auth error|api key/i;

export async function loadPoolView(
  chainId: number,
  poolId: string,
  deps: PoolViewDeps,
): Promise<PoolView> {
  const wanted = poolId.toLowerCase();
  // The gateway's answers are judged on this request's clock (task_222): the cache may hold one from
  // before the service stopped answering, and its APR must not print as today's.
  const now = Date.now();
  const loadGatewayAprs = (c: number) => deps.loadGatewayAprs(c).then((m) => withholdStaleFacts(m, now));

  // 0. The chain, started first and awaited last: it answers in parallel with every source below.
  const stateP: Promise<{ state?: PoolChainState; stateError?: string }> = deps.loadPoolState
    ? deps.loadPoolState(chainId, poolId).then(
        (s) => (s ? { state: s } : {}),
        (e) => ({ stateError: e instanceof Error ? e.message : "chain read failed" }),
      )
    : Promise.resolve({});

  // 1. The gateway's per-pool record — the primary since task_189.
  let gateway: GatewayPoolDetail | null = null;
  let gatewayError: string | undefined;
  if (deps.loadGatewayPool) {
    try {
      gateway = await deps.loadGatewayPool(chainId, poolId);
    } catch (e) {
      gatewayError = e instanceof Error ? e.message : "gateway failed";
    }
  }

  // 2. The reserve — only when the gateway had no answer, and only when it can be asked at all. A
  //    caller without `loadGatewayPool` keeps the pre-189 order (its `gateway` is always null).
  let pool: PoolStats | null = null;
  let poolError: string | undefined;
  let reason: PoolView["reason"];
  let reserve: ReserveState | undefined;
  if (!gateway) {
    const reserveOn = deps.reserveOn ?? ((c: number) => !!v4SubgraphUrl(c));
    if (deps.loadGatewayPool && !reserveOn(chainId)) {
      reserve = "off";
    } else {
      try {
        pool = await deps.loadPool(chainId, poolId);
      } catch (e) {
        poolError = e instanceof Error ? e.message : "pool fetch failed";
        if (e instanceof PoolStatsRejected) reason = e.reason;
        else reserve = KEY_REFUSED.test(poolError) ? "off" : "failed";
      }
    }
  }

  const gatewayPct = gateway && !gatewayStale(gateway.dataAt, now) ? gateway.aprPct : undefined;
  const apr = await resolvePoolApr(chainId, poolId, pool, loadGatewayAprs, { gatewayPct });
  // "—" for a reason the page can name: the map knows the pool but withheld its APR as too old.
  let aprStaleSince: number | undefined;
  if (!apr) {
    try {
      const g = (await loadGatewayAprs(chainId))[wanted];
      // `aprStale` is only ever set from a known clock (gatewayStale), so `dataAt` is there with it.
      if (g?.aprStale && g.dataAt !== undefined) aprStaleSince = g.dataAt;
    } catch {
      // No map, no reason to give: the plain "—" stands.
    }
  }

  // 3. Facts. The gateway record when there is one — it is the pool. Otherwise, with no reserve record
  //    either, two narrower sources, and the order between them matters: the discovery list is richer
  //    (it carries a verified tickSpacing) but narrow — hookless only; the per-chain map covers every
  //    V4 pool of its pages, hooked too, and carries the pair in the same request.
  let facts: PoolFacts | undefined;
  if (gateway) {
    facts = {
      currency0: gateway.currency0,
      currency1: gateway.currency1,
      symbol0: gateway.symbol0,
      symbol1: gateway.symbol1,
      decimals0: gateway.decimals0,
      decimals1: gateway.decimals1,
      fee: gateway.fee,
      tickSpacing: gateway.tickSpacing,
      hooks: gateway.hooks,
      tvlUsd: gateway.tvlUsd,
      tvlToken0: gateway.tvlToken0,
      tvlToken1: gateway.tvlToken1,
      volume24hUsd: gateway.volume24hUsd,
      fees24hUsd:
        gateway.volume24hUsd !== undefined && gateway.feeTier !== undefined ? (gateway.volume24hUsd * gateway.feeTier) / 1e6 : undefined,
      txCount: gateway.txCount,
      createdAt: gateway.createdAt,
    };
  } else if (!pool) {
    if (deps.loadCandidates) {
      try {
        const c = (await deps.loadCandidates(chainId)).find((x) => x.poolId?.toLowerCase() === wanted);
        if (c) {
          facts = {
            currency0: c.currency0,
            currency1: c.currency1,
            symbol0: c.symbol0,
            symbol1: c.symbol1,
            fee: c.fee,
            tickSpacing: c.tickSpacing,
            hooks: c.hooks,
            tvlUsd: c.tvlUsd,
          };
        }
      } catch {
        // A failed discovery is not a failed request: there is a second source below.
      }
    }

    if (!facts) {
      try {
        const g = (await loadGatewayAprs(chainId))[wanted];
        if (g && (g.symbol0 || g.tvlUsd !== undefined)) {
          facts = {
            currency0: g.currency0,
            currency1: g.currency1,
            symbol0: g.symbol0,
            symbol1: g.symbol1,
            // `fee` is deliberately NOT taken from here: it is reported, not verified against the
            // poolId (ExploreStats reported effective fees — 9 for a 5 pool, task_021).
            hooks: g.hooks,
            tvlUsd: g.tvlUsd,
          };
        }
      } catch {
        // Same principle: no second source, nothing to show.
      }
    }
  }

  const days = gateway ? gateway.days : pool?.days;
  const daysSource = gateway ? "gateway" : pool ? "subgraph" : undefined;

  const { state, stateError } = await stateP;

  return {
    pool,
    ...(facts ? { facts } : {}),
    ...(state ? { state } : {}),
    ...(stateError !== undefined ? { stateError } : {}),
    ...(apr ? { apr } : {}),
    ...(aprStaleSince !== undefined ? { aprStaleSince } : {}),
    ...(days !== undefined ? { days, daysSource } : {}),
    ...(gatewayError !== undefined ? { gatewayError } : {}),
    ...(poolError !== undefined ? { poolError } : {}),
    ...(reserve ? { reserve } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** ", and the backup index (The Graph) is off" — or nothing, when the backup is not the story. */
function backupClause(reserve: ReserveState | undefined): string {
  if (reserve === "off") return ", and the backup index (The Graph) is off";
  if (reserve === "failed") return ", and the backup index (The Graph) is not answering";
  return "";
}

/**
 * What the pool page says under the facts when it cannot show daily history. Since task_189 the
 * history is the gateway's first and the backup's second, so the sentence names both — and says the
 * backup is OFF when it is (an unpaid key is not "temporarily unavailable"; nothing comes back by
 * waiting a minute).
 */
export function feeHistoryUnavailableCopy(a: {
  /** The gateway serves this chain at all. */
  gatewayServed: boolean;
  /** The gateway was asked for this pool and did not answer. */
  gatewayFailed: boolean;
  reserve?: ReserveState;
  reason?: PoolView["reason"];
}): string {
  // task_125: the backup answered with a balance no pool can have. "Not answering" would send the
  // reader to wait for a recovery that is not coming.
  if (a.reason === "impossible-balance")
    return "The backup index reports an impossible balance for this pool (a negative token amount), so its figures and daily history are not shown.";
  // task_155: the amounts are sane, and valued at our prices they come to more than any real pool holds.
  if (a.reason === "implausible")
    return "This pool's holdings in the backup index value to an implausible TVL at current token prices (a token is mispriced), so its figures and daily history are not shown.";
  const backup = backupClause(a.reserve);
  if (!a.gatewayServed) return `Daily history is not available on this network: Uniswap's pool analytics does not cover it${backup}.`;
  if (a.gatewayFailed) return `Daily history could not be loaded: Uniswap's pool analytics did not answer${backup}.`;
  return `Daily history is not available for this pool: Uniswap's pool analytics does not list it${backup}.`;
}

/**
 * What the pool page says when no source knows the pool. Not "Failed to load pool." — that names the
 * page as the culprit, and the page is fine (task_116).
 */
export function poolUnavailableCopy(a: { gatewayServed: boolean; gatewayFailed: boolean; reserve?: ReserveState; reason?: PoolView["reason"] }): string {
  if (a.reason === "impossible-balance")
    return "This pool cannot be shown: the backup index reports an impossible balance for it (a negative token amount), and Uniswap's pool analytics does not list it.";
  if (a.reason === "implausible")
    return "This pool cannot be shown: its holdings in the backup index value to an implausible TVL at current token prices, and Uniswap's pool analytics does not list it.";
  const backup = backupClause(a.reserve);
  if (!a.gatewayServed) return `This pool cannot be shown: Uniswap's pool analytics does not cover this network${backup}.`;
  if (a.gatewayFailed) return `This pool cannot be shown right now: Uniswap's pool analytics did not answer${backup}.`;
  return `This pool cannot be shown: Uniswap's pool analytics does not list it${backup}.`;
}

/**
 * What the pool page says under a card built from the chain alone (task_191): which source could
 * have named the pair and why it did not, and that the numbers shown are the chain's own.
 */
export function chainOnlyCopy(a: { gatewayServed: boolean; gatewayFailed: boolean; reserve?: ReserveState }): string {
  const backup = backupClause(a.reserve);
  const why = !a.gatewayServed
    ? `Uniswap's pool analytics does not cover this network${backup}`
    : a.gatewayFailed
      ? `Uniswap's pool analytics did not answer${backup}`
      : `Uniswap's pool analytics does not list this pool${backup}`;
  return `${why}, so its pair, TVL, APR and daily history are not known here. The figures above are read from the chain.`;
}

/**
 * One day's TVL in the pool page's history table. A negative day is the same accounting error
 * `fetchPool` refuses at the pool level (task_125), surfacing in a row the pool-level check does not
 * cover — the current balance can be sane while an older day's is not. "—" is "we do not know", which
 * is true; "−$51.5T" would be a well-formatted wrong number. Absent is the same "—": `fetchPool`
 * drops the day figures of an index whose current USD disagrees with our valuation (task_155).
 */
export function fmtDayTvl(tvlUsd: number | undefined): string {
  return tvlUsd !== undefined && Number.isFinite(tvlUsd) && tvlUsd >= 0 ? fmtUsd(tvlUsd) : "—";
}

/** How old the index may be before the pool page says so (seconds). Two hours: a live index is seconds behind. */
export const INDEX_AGE_NOTICE_SECONDS = 2 * 3600;

/**
 * The caption over the day table and the APR when the index behind them is not today's — or
 * undefined when it is. "data as of Sep 19, 09:49 UTC — the index is behind": the same tone as the
 * "unavailable" panel (task_080), and the one thing that stops a frozen index's yesterday reading
 * as "24h" (task_121). Takes `now` so the server render is reproducible in a test.
 */
export function indexAgeNotice(indexedAt: number | undefined, nowSeconds: number = Date.now() / 1000): string | undefined {
  if (indexedAt === undefined || nowSeconds - indexedAt <= INDEX_AGE_NOTICE_SECONDS) return undefined;
  const when = new Date(indexedAt * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `data as of ${when} UTC — the index is behind`;
}
