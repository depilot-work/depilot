import type { Address, Hex } from "viem";
import { v4SubgraphUrl } from "@config/subgraphs";
import { stablecoinsFor } from "@config/stablecoins";
import { NATIVE_ADDRESS } from "@/lib/types";
import { poolIdOf } from "@/lib/planner/allocate";
import { verifyPoolKey, yieldToLoop } from "./poolKey";
import { priceOf, pricedTvlUsd, type TvlRejectReason } from "./tvlSanity";
// feeAprPct is re-exported below with the SCALAR signature (feeAprFromDaily) for the discovery
// modules, so the array form must arrive under a different local name — the audit (2026-08, 1.2)
// found two copies of this formula precisely because the same name meant two things.
import { feeAprFromDaily, feeAprLast24h, feeAprWindowAvg } from "@/lib/valuation";

// A hookless pool candidate the create-flow can turn into a PoolConfig.
export type PoolCandidate = {
  poolId?: Hex;
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
  symbol0?: string;
  symbol1?: string;
  decimals0?: number;
  decimals1?: number;
  tvlUsd?: number;
  // Annualized fee APR (%) over the last 24 hours, from fees / TVL. Undefined when the source has no
  // fee/volume data or TVL is zero. Same methodology, and the same single day, as resolvePoolApr —
  // the wizard and the position card must not answer differently about one pool (task_083).
  aprPct?: number;
  // How many days `aprPct` covers. Since task_083 this is 1 on every source — kept as a field, not
  // collapsed to a constant, because it is what fmtAprWindow prints and because a source that can
  // only offer a longer window would have to say so rather than mislabel itself.
  aprWindowDays?: number;
  // The smoothed figure beside the headline: mean daily fees over the whole loaded window (up to 14
  // days), and the real number of days behind it. Undefined on the gateway, which has no per-day
  // history. A 24h APR moves several-fold on one large swap; this is the number that does not.
  aprAvgPct?: number;
  aprAvgWindowDays?: number;
  // Which discovery source produced this candidate. "gateway" pools have tickSpacing recovered from
  // the poolId (0 if it could not be resolved) and no decimals (resolve on-chain when needed).
  source?: "subgraph" | "gateway";
};

const ZERO_HOOKS: Address = "0x0000000000000000000000000000000000000000";

// The one product invariant: we only ever operate on Uniswap **V4** pools. A V4 poolId is a
// bytes32 (0x + 64 hex). V2/V3 pools — in both the subgraph and the explore gateway — are keyed by
// their 20-byte pool *address* (0x + 40 hex), so the id length is a definitive, source-agnostic
// "is this a V4 pool" marker. Every discovery path guards on this so non-V4 pools can never leak
// through (even if a subgraph URL is ever misconfigured to a V2/V3 deployment).
export function isV4PoolId(id: string | undefined | null): boolean {
  return typeof id === "string" && /^0x[0-9a-fA-F]{64}$/.test(id);
}

// `BaseLPManager.MAX_POOLS` — the cap the contract enforces on `initialize`, raised from 8 to 32 in
// task_052 and deployed 2026-09-08. Both products share it: it lives on the base, and `initialize`
// reverts `TooManyPools(n)` past it.
//
// Managers created before that release are still capped at 8 by their own bytecode — clones keep the
// implementation they were made from. That does not matter here: this constant bounds the *creation*
// form, which always deploys from the current implementation. Nothing in the app adds pools to an
// existing manager, because the set is fixed at initialize.
export const MAX_POOLS = 32;
// Stable identity for a candidate (dedupe / selection key): the sorted-agnostic tokens + fee.
// Lowercased on purpose: discovery hands back lowercase subgraph ids while the token list behind
// manual entry hands back checksummed ones, so a case-sensitive key would let the same pool be added
// twice — burning two of the manager's eight slots and encoding the pool twice into initData.
export const poolCandidateKey = (p: PoolCandidate) =>
  `${p.currency0.toLowerCase()}-${p.currency1.toLowerCase()}-${p.fee}`;

// Annualized fee APR (%) from average daily fees and TVL. The formula lives in lib/valuation.ts (one
// home, one isFinite guard) — re-exported under the name the discovery modules already import.
export const feeAprPct = feeAprFromDaily;

// Ticks per 10x price move: log_1.0001(10). A pool's price is token1/token0 in *raw* units, so a
// pair with mismatched decimals sits at tick ≈ (dec1 - dec0) * this, NOT at tick 0. e.g. DAI(18)/
// USDT(6) trades 1:1 at tick ≈ -276324, not 0.
const TICKS_PER_DECADE = Math.log(10) / Math.log(1.0001);

// tickSpacing-aligned tick of the 1:1 real-value price, accounting for the decimal gap between the
// two currencies. Zero when decimals match (or are unknown).
// A tickSpacing we can actually snap to: a finite positive integer. Anything else (0 from an
// unresolved gateway poolId, NaN from `Number(undefined)` on a malformed API row, a hand-typed
// blank field) would silently turn every tick below into NaN, and NaN reaches viem's int24 encoder
// as `BigInt(NaN)` — a RangeError thrown mid-render. Reject it here instead.
function usableSpacing(tickSpacing: number): boolean {
  return Number.isInteger(tickSpacing) && tickSpacing > 0;
}

export function parityTick(tickSpacing: number, decimals0?: number, decimals1?: number): number {
  if (!usableSpacing(tickSpacing)) return 0;
  if (decimals0 == null || decimals1 == null || !Number.isFinite(decimals0) || !Number.isFinite(decimals1)) return 0;
  if (decimals0 === decimals1) return 0;
  const raw = (decimals1 - decimals0) * TICKS_PER_DECADE;
  return Math.round(raw / tickSpacing) * tickSpacing;
}

// Symmetric, tickSpacing-aligned range of ±(spacing*100) centered on a given tick (snapped to
// spacing). Use with the pool's live tick for a range that's guaranteed to contain the price.
// Returns the degenerate {0, 0} when the inputs cannot produce a real range (unusable spacing, or a
// non-finite tick). That is deliberately *not* a valid range — `isValidPoolConfig` rejects it, so the
// caller blocks the pool instead of encoding NaN into calldata.
export function rangeAroundTick(tickSpacing: number, tick: number): { tickLower: number; tickUpper: number } {
  if (!usableSpacing(tickSpacing) || !Number.isFinite(tick)) return { tickLower: 0, tickUpper: 0 };
  const half = tickSpacing * 100;
  const center = Math.round(tick / tickSpacing) * tickSpacing;
  return { tickLower: center - half, tickUpper: center + half };
}

// Symmetric, tickSpacing-aligned default range centered on the 1:1 price. For same-decimal pairs
// that's around tick 0; for mismatched decimals (e.g. DAI 18 / USDT 6) it's centered on the
// decimal-adjusted parity tick, so the range actually contains the live price. Used as the fallback
// when the pool's live tick isn't available (uninitialized pool); prefer rangeAroundTick(liveTick)
// when you have it — it also absorbs depeg. Always valid; the operator narrows it in Advanced mode.
export function defaultTickRange(
  tickSpacing: number,
  decimals0?: number,
  decimals1?: number,
): { tickLower: number; tickUpper: number } {
  return rangeAroundTick(tickSpacing, parityTick(tickSpacing, decimals0, decimals1));
}

// Re-center any pool still on its auto-derived default range onto its live tick, once the on-chain
// tick is known. This is what makes cross-decimal / depegged pools get a range that actually
// contains the price regardless of how they were added (subgraph, gateway, or manual entry, where
// decimals aren't available up front). Pools the operator edited by hand (autoRange === false) are
// left untouched. Returns the same array reference when nothing changed (safe to call in an effect).
export function recenterAutoRanges<
  T extends {
    currency0: Address;
    currency1: Address;
    fee: number;
    tickSpacing: number;
    tickLower: number;
    tickUpper: number;
    autoRange?: boolean;
  },
>(items: T[], ticks: Record<string, number>): T[] {
  let changed = false;
  const next = items.map((s) => {
    if (s.autoRange === false) return s;
    const id = poolIdOf({
      currency0: s.currency0,
      currency1: s.currency1,
      fee: s.fee,
      tickSpacing: s.tickSpacing,
      hooks: ZERO_HOOKS,
    }).toLowerCase();
    const t = ticks[id];
    if (t === undefined) return s;
    const r = rangeAroundTick(s.tickSpacing, t);
    if (r.tickLower === s.tickLower && r.tickUpper === s.tickUpper) return s;
    changed = true;
    return { ...s, ...r };
  });
  return changed ? next : items;
}

// Treat a currency as a "stable" by symbol (best-effort; the on-chain product accepts any pair).
const STABLE_SYMBOLS = /^(usdc|usdt|dai|usde|usds|frax|lusd|gusd|tusd|pyusd|usdc\.e)$/i;
export function looksStable(symbol?: string): boolean {
  return !!symbol && STABLE_SYMBOLS.test(symbol);
}

// One row of `poolDayData` as the fetchPool query asks for it. Every field arrives as a string.
type SubgraphDay = { date: string; volumeUSD: string; feesUSD: string; tvlUSD: string };

type SubgraphToken = { id: string; symbol: string; decimals: string };
type SubgraphPool = {
  id: string;
  feeTier: string;
  tickSpacing: string;
  hooks: string;
  totalValueLockedToken0: string;
  totalValueLockedToken1: string;
  token0: SubgraphToken;
  token1: SubgraphToken;
};

/** `_meta.block.timestamp` from the same response as the data: when the index last saw the chain. */
type SubgraphMeta = { block?: { number?: number; timestamp?: number } };
const indexedAtOf = (meta: SubgraphMeta | undefined): number | undefined => {
  const t = meta?.block?.timestamp;
  return typeof t === "number" && t > 0 ? t : undefined;
};

/**
 * The highest LP fee a listed pool may charge, in PoolKey units (hundredths of a bip; 1 000 000 is
 * 100 %). V4 lets anyone open a pool at any fee up to `LPFeeLibrary.MAX_LP_FEE`, and people do:
 * ETH/CMETH on Ethereum at 999870 (99.987 %) with $67M TVL led the volatile shelf, four USDe/USDC
 * pools on Base at 750000–879900 sat on the STABLE shelf, one of them with a 748 % 24h APR — a
 * single ~$70 swap of which the pool kept $59, annualised over $2.9k of TVL (task_119). Discovery
 * had a floor and a ceiling on TVL and nothing on the fee.
 *
 * 10 % cuts all eleven observed traps (≥ 200000) with no real tier anywhere near it: genuine tiers
 * are ≤ 10000 (1 %), the Base meme pools sit at 20000–30000 (2–3 %). Dynamic-fee pools are hooked
 * and never reach the hookless shelf, so the flag bit is not a concern here.
 *
 * Lives here, not in discover.ts, because since task_126 the subgraph query filters on it too.
 */
export const MAX_LP_FEE = 100_000;

/**
 * No pool the product lists holds ten billion dollars; a figure above it is a mispriced token, ours or
 * the index's. The shelf's query stops the index's figure here, and since task_155 the pool page
 * refuses OUR figure above it too — as `implausible`, the way it refuses a negative balance.
 */
export const MAX_PLAUSIBLE_TVL_USD = 10_000_000_000;
/**
 * How many rows the shelf reads from the subgraph before judging them. The window is still ordered by
 * the index's own `totalValueLockedUSD` — the only order it can give — and on Ethereum 37 of the
 * top 50 by that figure were fee traps or mispriced tokens, so the real pools under $31M never made
 * it into a 50-row window at all (task_126). 200 rows, cut to `first` after our own valuation.
 */
export const SUBGRAPH_WINDOW = 200;
const SUBGRAPH_TIMEOUT_MS = 5_000;
/**
 * The shelf's window query only, per chain, where five seconds is not enough. Base's indexer answers
 * `_meta` in 0.2 s but every `pools` selection with the stable filter in 4.5–11 s (median ≈ 5.5 s,
 * measured 2026-10-07 over 30 runs — with and without a TVL floor, a 50- or 200-row window, any order):
 * not the query of task_126, the indexer. At 5 s the Base shelf fell to the gateway on most cycles and
 * showed 1 pair instead of 8 (task_158). Ten seconds catches the bulk; the probe-facing cost is a cold
 * cache after a deploy, which already shows `discovery:8453` red for a minute.
 *
 * Fifteen since task_164: by 2026-10-11 the same stable window took 8.3–12.3 s (4 runs) and failed every
 * cycle at ten, with ms ≈ 10 001 in the log; the volatile one took 23–30 s and is left to the gateway.
 * The budget only bites on a cold cache — revalidation runs in the background — and a miss no longer
 * replaces the shelf with a poorer gateway one, so this is about how often the carry gets refreshed.
 */
export const SUBGRAPH_WINDOW_TIMEOUT_MS: Record<number, number> = { 8453: 15_000 };
/**
 * Budget for one pool's stats. A live subgraph answers in 0.2–0.3 s on every chain; a gateway with
 * `bad indexers` tries each indexer in turn and answers after 9–11 s, and until task_116 `fetchPool`
 * waited for all of it — on every visit, since a thrown loader is never cached. Three seconds is ten
 * times the healthy round-trip and still lets the page answer from its fallback with a sane TTFB.
 */
export const POOL_STATS_TIMEOUT_MS = 3_000;

/** A window row the shelf could not value by our prices (task_126) — named in `discovery.tvl.rejected`. */
export type TvlRejection = { poolId: Hex; symbol0: string; symbol1: string; reason: TvlRejectReason };

export type HooklessPoolsOpts = {
  first?: number;
  stableOnly?: boolean;
  minTvlUsd?: number;
  /**
   * Token → USD (lowercase address), the map /api/prices serves. A promise is accepted so the caller
   * can start both requests at once: the map is only needed once the rows are in.
   */
  prices: Record<string, number> | Promise<Record<string, number>>;
};

// Discover hookless pools via the official Uniswap V4 subgraph (mainnets only). Returns [] when
// no subgraph/key is configured for the chain (e.g. Unichain Sepolia — use manual entry there).
export async function fetchHooklessPools(chainId: number, opts: HooklessPoolsOpts): Promise<PoolCandidate[]> {
  return (await fetchHooklessPoolsIndexed(chainId, opts)).pools;
}

// One POST to the subgraph with the discovery budget. A gateway that neither answers nor refuses
// would otherwise hold the whole revalidation; the fall-through to the explore gateway in
// discoverPools only helps if this call actually ends. Five seconds, not ten: the health probe gives
// cold discovery eight in total, and the first deploy of task_106 showed exactly that — the unserved
// mainnet subgraph hung for the full ten, the gateway answered in one, and discovery:1 reported a
// TimeoutError on the first request.
async function subgraphData<T>(url: string, query: string, timeoutMs = SUBGRAPH_TIMEOUT_MS): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`subgraph ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message ?? "subgraph error");
  return (json.data ?? {}) as T;
}

/**
 * The same list with the age of the index it came from. `indexedAt` is `_meta.block.timestamp`
 * (unix s) of the response — the time of the DATA, as opposed to `updatedAt` on the route, which is
 * the time of OUR snapshot. The Base index stood still for a day on 2026-09-19 while every shelf
 * and pool page kept serving it as current (task_121); this is the field that lets them say so.
 *
 * `rejected` is every window row our prices could not value (task_126): a token without a price, or
 * a token amount below zero. Neither is shown — not at $0, not at the index's figure — and neither
 * is dropped silently: discoverPools logs them, and backfills the negative ones the gateway knows.
 */
export async function fetchHooklessPoolsIndexed(
  chainId: number,
  opts: HooklessPoolsOpts,
): Promise<{ pools: PoolCandidate[]; indexedAt?: number; rejected: TvlRejection[] }> {
  const url = v4SubgraphUrl(chainId);
  if (!url) return { pools: [], rejected: [] };

  const first = opts.first ?? 100;
  const minTvlUsd = opts.minTvlUsd ?? 0;
  const allowlist = opts.stableOnly ? stablecoinsFor(chainId) : null;

  // Push the stable/stable filter into the query when an allowlist exists: the V4 subgraph stores
  // token0/token1 address-sorted, so the same address set on both token0_in/token1_in selects
  // exactly stable/stable pairs — already TVL-ordered, no need to fish them out of the global top-N.
  const whereParts = [`hooks: "${ZERO_HOOKS}"`];
  if (allowlist) {
    const inList = JSON.stringify(allowlist.map((a) => a.toLowerCase()));
    whereParts.push(`token0_in: ${inList}`, `token1_in: ${inList}`);
  }
  // The fee traps, at the source (task_126). Filtered after the query they still filled the window:
  // on Ethereum 37 of 50 rows were `fee > 100000` pools with a fake TVL. `feeTier` is an effective
  // fee on Base and Arbitrum (625 for 500, 10990 for 10000 — task_105/122), a few per cent above the
  // real one, so real tiers are nowhere near this line. withoutFeeTraps stays as the check.
  whereParts.push(`feeTier_lte: "${MAX_LP_FEE}"`);
  // No floor on the index's TVL any more: it dropped the largest stable pools on Ethereum (their
  // token0 balance is negative in the index) without a trace. The floor is applied to OUR figure
  // below. The ceiling stays: the subgraphs price some tokens from a single thin pool, a $2.3T
  // ETH/1xETH row on Arbitrum and a $23T ETH/mmETH on Base would otherwise head every window.
  whereParts.push(`totalValueLockedUSD_lt: "${MAX_PLAUSIBLE_TVL_USD}"`);
  // No poolDayData here: fourteen days on 200 rows is 240 kB and 2 s on Ethereum against 0.5 s
  // without. It is asked for below, for the rows that make the shelf.
  const query = `{
    _meta { block { number timestamp } }
    pools(first: ${Math.max(first, SUBGRAPH_WINDOW)}, orderBy: totalValueLockedUSD, orderDirection: desc,
          where: { ${whereParts.join(", ")} }) {
      id feeTier tickSpacing hooks totalValueLockedToken0 totalValueLockedToken1
      token0 { id symbol decimals }
      token1 { id symbol decimals }
    }
  }`;
  const data = await subgraphData<{ pools?: SubgraphPool[]; _meta?: SubgraphMeta }>(
    url,
    query,
    SUBGRAPH_WINDOW_TIMEOUT_MS[chainId] ?? SUBGRAPH_TIMEOUT_MS,
  );
  const prices = await opts.prices;

  // V4-only: keep pools whose id is a bytes32 poolId. The V4 subgraph returns only V4 pools, but this
  // makes the invariant explicit and hard-fails safely if the URL ever points at a non-V4 deployment.
  const pools = (data.pools ?? []).filter((p) => isV4PoolId(p.id));
  const indexedAt = indexedAtOf(data._meta);
  const rejected: TvlRejection[] = [];
  // Valued first, keyed second. Pricing is arithmetic; checking a key that does not reproduce is a
  // recovery sweep of up to ~14k keccaks (poolKey.ts), and Arbitrum's effective fees send 24 of 200
  // window rows down it — seconds of blocked event loop, long enough for this very request's
  // timeouts to fire. So only the rows that can make the shelf, best first, are keyed at all.
  const priced: { p: SubgraphPool; currency0: Address; currency1: Address; tvlUsd: number }[] = [];
  for (const p of pools) {
    const currency0 = normalizeCurrency(p.token0.id);
    const currency1 = normalizeCurrency(p.token1.id);
    const tvl = pricedTvlUsd({
      chainId,
      prices,
      currency0,
      currency1,
      amount0: Number(p.totalValueLockedToken0),
      amount1: Number(p.totalValueLockedToken1),
    });
    if ("reason" in tvl) {
      rejected.push({ poolId: p.id as Hex, symbol0: p.token0.symbol, symbol1: p.token1.symbol, reason: tvl.reason });
      continue;
    }
    // Dust/spam: V4 lets anyone open a pool at any fee tier, so a pair has dozens of near-empty
    // deployments. Not an outcome worth a log line — the old floor did the same, on the index's number.
    if (tvl.tvlUsd < minTvlUsd) continue;
    // Allowlist path is already pure stable/stable. Otherwise fall back to the symbol regex
    // (subgraph chains without an allowlist), or pass through for the advanced (non-stable) path.
    if (opts.stableOnly && !allowlist && !(looksStable(p.token0.symbol) && looksStable(p.token1.symbol))) continue;
    priced.push({ p, currency0, currency1, tvlUsd: tvl.tvlUsd });
  }
  // Our figure orders the shelf now; the index's order only chose the window.
  priced.sort((a, b) => b.tvlUsd - a.tvlUsd);

  const kept: PoolCandidate[] = [];
  let unresolved = 0;
  for (const { p, currency0, currency1, tvlUsd } of priced) {
    if (kept.length >= first) break;
    // `feeTier` is not always the PoolKey fee: on Base and Arbitrum the subgraph reports an
    // *effective* fee (10990 for a 10000 pool, 625 for 500) exactly as the explore gateway does, and
    // a key built from it hashes to a poolId that does not exist — an allocation into it reverts
    // with UnknownPool. The poolId is the one field that cannot be wrong, so every row is checked
    // against it and, when it does not reproduce, recovered the same way the gateway rows are.
    // A row that cannot be recovered is dropped: a key the chain will reject is worse than no row.
    await yieldToLoop();
    const key = verifyPoolKey(p.id, currency0, currency1, Number(p.feeTier), Number(p.tickSpacing));
    if (!key) {
      unresolved++;
      continue;
    }
    kept.push({
      poolId: p.id as Hex,
      currency0,
      currency1,
      fee: key.fee,
      tickSpacing: key.tickSpacing,
      hooks: ZERO_HOOKS,
      symbol0: p.token0.symbol,
      symbol1: p.token1.symbol,
      decimals0: Number(p.token0.decimals),
      decimals1: Number(p.token1.decimals),
      tvlUsd,
      source: "subgraph",
    });
  }
  if (unresolved > 0) {
    // Counted, not swallowed: the duty reads this the way it reads cache.revalidate.failed.
    console.warn(JSON.stringify({ evt: "discovery.poolkey.unresolved", chainId, source: "subgraph", dropped: unresolved, kept: kept.length }));
  }

  const days = await fetchFeeDays(url, kept.map((p) => p.poolId as string));
  for (const p of kept) {
    // Newest first (`orderDirection: desc`); which row is the last COMPLETE day depends on how far
    // the index got, not on the position — see feeAprLast24h.
    const d = days.get(p.poolId as string) ?? [];
    p.aprPct = feeAprLast24h(d, p.tvlUsd ?? 0, indexedAt);
    p.aprWindowDays = d.length ? 1 : undefined;
    // The real window, not the 14 we asked for: a pool that has existed for three days is averaged
    // over three, and that is exactly when the caller most needs to know the figure is thin. Calendar
    // days, not rows — a quiet pool's last 14 rows can be a year old (task_156).
    const avg = feeAprWindowAvg(d, p.tvlUsd ?? 0, indexedAt);
    p.aprAvgPct = avg?.pct;
    p.aprAvgWindowDays = avg?.windowDays;
  }
  return { pools: kept, indexedAt, rejected };
}

/**
 * Fourteen days of fees for the rows that made the shelf — one request, by id. The `orderBy` is not
 * decoration: without it the Arbitrum index answers `id_in` over 50 ids in 13 s, with it in 0.3 s
 * (measured 2026-09-28; Ethereum and Base are indifferent). Same in fetchNegativeTvlPoolIds.
 */
async function fetchFeeDays(url: string, ids: string[]): Promise<Map<string, { date: number; feesUsd: number }[]>> {
  const out = new Map<string, { date: number; feesUsd: number }[]>();
  if (ids.length === 0) return out;
  const query = `{
    pools(first: ${ids.length}, orderBy: totalValueLockedUSD, orderDirection: desc, where: { id_in: ${JSON.stringify(ids)} }) {
      id
      poolDayData(first: 14, orderBy: date, orderDirection: desc) { date feesUSD }
    }
  }`;
  const data = await subgraphData<{ pools?: { id: string; poolDayData?: { date: string; feesUSD: string }[] }[] }>(url, query);
  for (const p of data.pools ?? []) {
    out.set(
      p.id,
      (p.poolDayData ?? []).map((d) => ({ date: Number(d.date), feesUsd: Number(d.feesUSD) })),
    );
  }
  return out;
}

/**
 * Which of these pools the index holds with a token balance below zero (task_126). The pools with a
 * negative balance never reach the TVL-ordered window — USDT/USDS on Ethereum sits at −$51.5T — so
 * discoverPools asks about the gateway's pools that are missing from the shelf by id, and backfills
 * the ones this names. Throws like any subgraph call; the caller treats that as "none known".
 */
export async function fetchNegativeTvlPoolIds(chainId: number, ids: string[]): Promise<Set<string>> {
  const url = v4SubgraphUrl(chainId);
  const out = new Set<string>();
  if (!url || ids.length === 0) return out;
  const query = `{
    pools(first: ${ids.length}, orderBy: totalValueLockedUSD, orderDirection: desc, where: { id_in: ${JSON.stringify(ids.map((i) => i.toLowerCase()))} }) {
      id totalValueLockedToken0 totalValueLockedToken1
    }
  }`;
  const data = await subgraphData<{ pools?: { id: string; totalValueLockedToken0: string; totalValueLockedToken1: string }[] }>(url, query);
  for (const p of data.pools ?? []) {
    if (!(Number(p.totalValueLockedToken0) >= 0) || !(Number(p.totalValueLockedToken1) >= 0)) out.add(p.id.toLowerCase());
  }
  return out;
}

// Rich single-pool stats for the pool card (revert.finance-style), straight from the V4 subgraph.
export type PoolDay = {
  date: number;
  volumeUsd: number;
  feesUsd: number;
  /**
   * The index's own USD figure for the day — there are no daily token amounts to price it by our
   * rule. Absent when the index's CURRENT figure disagrees with ours (task_155): an index that prices
   * a token from a thin pool today did so yesterday too, and printed beside our TVL its "$3.19B" rows
   * read as history.
   */
  tvlUsd?: number;
};
export type PoolStats = {
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  symbol0: string;
  symbol1: string;
  decimals0: number;
  decimals1: number;
  /**
   * The PoolKey fee, verified against the poolId — or undefined when the subgraph's `feeTier` does
   * not reproduce it and no hookless key does either. Base's and Arbitrum's subgraphs report an
   * effective fee (625 for a 500 pool), and printing it beside the pair is a plausible wrong number
   * (task_122); the page leaves the field out rather than print one.
   */
  fee?: number;
  tickSpacing: number;
  hooks: Address;
  liquidity: bigint;
  tick: number;
  token0Price: number; // token1 per token0
  token1Price: number;
  /**
   * Token amounts × our price map, by the shelf's rule (task_126/155) — not the index's
   * `totalValueLockedUSD`, which priced RYY from a thin pool at $3.19B on 0.000015 USDC. Absent when
   * either token has no price: "no price = no number", and `unpriced` names the token(s).
   */
  tvlUsd?: number;
  /** Symbols of the tokens our price map does not know — why `tvlUsd` is absent. */
  unpriced?: string[];
  tvlToken0: number;
  tvlToken1: number;
  volumeUsd: number;
  feesUsd: number;
  txCount: number;
  createdAt: number; // unix seconds
  days: PoolDay[]; // most-recent first
  /** When the index last saw the chain (unix seconds) — the age of everything above (task_121). */
  indexedAt?: number;
};

/**
 * The index answered, and what it answered cannot be true (task_125). Thrown by `fetchPool` rather
 * than returned as `null`: `null` means "no such pool", and the page would print "Pool not found."
 * for a $50M pool. Thrown, it takes the road a failed index already takes into `poolError` — the
 * gateway card — but `cachedPoolLoader` keeps it out of the per-CHAIN failure memory: one pool's bad
 * books say nothing about its neighbours, whose figures on the same index are fine.
 */
export type PoolStatsRejectReason = "impossible-balance" | "implausible";

export class PoolStatsRejected extends Error {
  /**
   * `impossible-balance` — a negative token amount (task_125); `implausible` — our own valuation of
   * the amounts is above MAX_PLAUSIBLE_TVL_USD (task_155), a token mispriced somewhere.
   */
  readonly reason: PoolStatsRejectReason;
  /** Which fields were impossible, with their values — for the log line, not for the reader. */
  readonly detail: string;
  constructor(reason: PoolStatsRejectReason, detail: string) {
    super(`${reason}: ${detail}`);
    this.name = "PoolStatsRejected";
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * Why these stats cannot be printed, or undefined when they can. A pool cannot hold a negative
 * amount of either token, and TVL is their sum: the official Ethereum V4 subgraph books USDT/USDS
 * at −51.5 trillion USDT and ETH/USDC at −5,630 ETH (task_125), an accounting error on its side
 * that the page printed verbatim. The token sides are checked even when the USD sum looks sane —
 * ETH/USDC's $13.9M is a real-looking number built from a negative leg.
 *
 * Not repaired by recomputing from `liquidity`: for a stable pool at spacing 1 without position
 * ranges that cannot be done, and amount × price does not help when the amount is the broken part.
 */
export function impossibleBalance(tvl: { tvlUsd: number; tvlToken0: number; tvlToken1: number }): string | undefined {
  // `!(x >= 0)` and not `x < 0`: a NaN from a malformed field is not a balance either (as in pricedTvlUsd).
  const bad = (["tvlUsd", "tvlToken0", "tvlToken1"] as const).filter((k) => !(tvl[k] >= 0));
  return bad.length ? bad.map((k) => `${k} ${tvl[k]}`).join(", ") : undefined;
}

/**
 * Whether the index's USD figures for a pool can stand beside ours: its current TVL within a factor of
 * two of our valuation of the same amounts. The day rows carry only the index's USD, so this is the
 * one check they can get (task_155) — an index that disagrees today priced the same token yesterday.
 */
function indexUsdAgrees(ours: number | undefined, index: number): boolean {
  if (ours === undefined || !(index >= 0)) return false;
  if (ours === 0 || index === 0) return ours === index;
  const ratio = index / ours;
  return ratio >= 0.5 && ratio <= 2;
}

/**
 * What `fetchPool` values the pool's token amounts with. The map /api/prices serves (one cache entry
 * with the shelf — lib/server/tokenPrices.ts); passed in rather than imported because this module is
 * also bundled for the browser, and the price cache is server-only.
 */
export type FetchPoolOpts = { prices: Record<string, number> | Promise<Record<string, number>> };

// Fetch one pool's full stats by poolId. Returns null when no subgraph is configured for the chain.
// Throws `PoolStatsRejected` when the index's balance for the pool is impossible, or our valuation of
// it implausible (see above).
export async function fetchPool(chainId: number, poolId: string, opts: FetchPoolOpts): Promise<PoolStats | null> {
  // Settled now or never awaited (an early null below): a rejected map must not surface as an
  // unhandled rejection. The awaited copy further down still throws.
  const pricesP = Promise.resolve(opts.prices);
  pricesP.catch(() => {});
  const url = v4SubgraphUrl(chainId);
  if (!url) return null;

  const query = `{
    _meta { block { number timestamp } }
    pool(id: "${poolId.toLowerCase()}") {
      id feeTier tickSpacing hooks liquidity tick token0Price token1Price
      volumeUSD feesUSD txCount totalValueLockedUSD totalValueLockedToken0 totalValueLockedToken1
      createdAtTimestamp
      token0 { id symbol decimals }
      token1 { id symbol decimals }
      poolDayData(first: 14, orderBy: date, orderDirection: desc) { date volumeUSD feesUSD tvlUSD }
    }
  }`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
    // The one call task_106 did not give a budget to. A TimeoutError takes the same road into
    // `poolError` as `bad indexers` does.
    signal: AbortSignal.timeout(POOL_STATS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`subgraph ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message ?? "subgraph error");
  const p = json.data?.pool;
  if (!p) return null;
  if (!isV4PoolId(p.id)) return null; // V4-only: never surface a non-V4 pool's stats

  const currency0 = normalizeCurrency(p.token0.id);
  const currency1 = normalizeCurrency(p.token1.id);
  // Same check as the shelf's rows: `feeTier` is an effective fee on some chains, and the poolId is
  // the one field that cannot be wrong. A row that verifies or recovers gets the real key; one that
  // does not keeps its reported tickSpacing and no fee — the page prints nothing sooner than 0.0625 %.
  const key = verifyPoolKey(p.id, currency0, currency1, Number(p.feeTier), Number(p.tickSpacing), p.hooks as Address);

  const indexTvlUsd = Number(p.totalValueLockedUSD);
  const tvlToken0 = Number(p.totalValueLockedToken0);
  const tvlToken1 = Number(p.totalValueLockedToken1);
  // The index's own USD sum is still checked here: below zero it is the same broken books (task_125).
  const impossible = impossibleBalance({ tvlUsd: indexTvlUsd, tvlToken0, tvlToken1 });
  if (impossible) throw new PoolStatsRejected("impossible-balance", impossible);

  // Valued like a shelf row (task_155): the shelf has refused the index's USD since task_126, and the
  // page that one click away printed it — "TVL $3.19B" on a pool holding 0.000015 USDC.
  const prices = await pricesP;
  const priced = pricedTvlUsd({ chainId, prices, currency0, currency1, amount0: tvlToken0, amount1: tvlToken1 });
  const tvlUsd = "tvlUsd" in priced ? priced.tvlUsd : undefined;
  if (tvlUsd !== undefined && tvlUsd > MAX_PLAUSIBLE_TVL_USD) {
    throw new PoolStatsRejected("implausible", `tvlUsd ${tvlUsd} (index ${indexTvlUsd})`);
  }
  const unpriced = [
    priceOf(chainId, prices, currency0) === undefined ? p.token0.symbol : undefined,
    priceOf(chainId, prices, currency1) === undefined ? p.token1.symbol : undefined,
  ].filter((x): x is string => !!x);
  const dayTvlTrusted = indexUsdAgrees(tvlUsd, indexTvlUsd);

  return {
    poolId: p.id as Hex,
    currency0,
    currency1,
    symbol0: p.token0.symbol,
    symbol1: p.token1.symbol,
    decimals0: Number(p.token0.decimals),
    decimals1: Number(p.token1.decimals),
    fee: key?.fee,
    tickSpacing: key?.tickSpacing ?? Number(p.tickSpacing),
    hooks: p.hooks as Address,
    liquidity: BigInt(p.liquidity),
    tick: Number(p.tick),
    token0Price: Number(p.token0Price),
    token1Price: Number(p.token1Price),
    tvlUsd,
    ...(unpriced.length ? { unpriced } : {}),
    tvlToken0,
    tvlToken1,
    volumeUsd: Number(p.volumeUSD),
    feesUsd: Number(p.feesUSD),
    txCount: Number(p.txCount),
    createdAt: Number(p.createdAtTimestamp),
    days: (p.poolDayData ?? []).map((d: SubgraphDay) => ({
      date: Number(d.date),
      volumeUsd: Number(d.volumeUSD),
      feesUsd: Number(d.feesUSD),
      ...(dayTvlTrusted ? { tvlUsd: Number(d.tvlUSD) } : {}),
    })),
    indexedAt: indexedAtOf(json.data?._meta),
  };
}

// The subgraph represents native ETH as the zero address already; guard anyway.
function normalizeCurrency(id: string): Address {
  return (id === "0x0000000000000000000000000000000000000000" ? NATIVE_ADDRESS : id) as Address;
}
