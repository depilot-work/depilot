import { erc20Abi, formatUnits, zeroAddress, type Address, type Hex } from "viem";
import { tickFromSqrtPriceX96 } from "@/lib/format";
import { poolIdOf } from "@/lib/planner/allocate";
import type { ChainRuntime } from "./runtime.js";
import type { ManagerEntry } from "./config.js";
import type { EngineState, EngineStore } from "./engine.store.js";
import { managerKey, positionKey } from "./engine.store.js";
import type { IdleObs, ManagerObs, PositionObs } from "./engine.decide.js";
import { hourlyVolatility } from "./engine.decide.js";
import type { ResolvedStrategy } from "./strategy.js";
import type { ManagerRun } from "./engine.config.js";
import { redactUrls } from "./json.js";

// Everything decide() needs about one manager, read once per pass (task_202): the positions and idle
// balances from the chain (UniLens), the oracle reference per pool, the pool tick (recorded as a sample
// for the volatility estimate), and from the hosted insight the USD prices, the gas cost of each
// operation and each position's fee history. Insight is advisory: when it does not answer, values are
// unknown and the rules hold — they never act on a guess.

const HOUR = 3_600_000;

export type InsightPrices = {
  prices: Record<string, number>;
  gas?: { gwei: number; opsUsd?: Record<string, number> };
};

type HistoryLife = { openedAt: number; closed: boolean; lifetimeFees0?: string; lifetimeFees1?: string };
type HistoryPosition = { salt: string; openedAt: number; lifetimeFees0?: string; lifetimeFees1?: string; lives?: HistoryLife[] };

export class InsightClient {
  constructor(
    readonly origin: string,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async get<T>(path: string): Promise<T | undefined> {
    try {
      const res = await this.fetchFn(`${this.origin}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      return res.ok ? ((await res.json()) as T) : undefined;
    } catch {
      return undefined;
    }
  }

  prices(chainId: number) {
    return this.get<InsightPrices>(`/v2/prices/${chainId}`);
  }
  history(chainId: number, manager: Address) {
    return this.get<{ positions?: HistoryPosition[] }>(`/v2/managers/${chainId}/${manager}/history`);
  }
  pools(chainId: number, manager: Address) {
    return this.get<{ ranked?: { poolId: string; feeAprPct?: number }[] }>(`/v2/managers/${chainId}/${manager}/pools`);
  }
}

const decimalsCache = new Map<string, number>();
async function decimalsOf(rt: ChainRuntime, token: Address): Promise<number | undefined> {
  if (token === zeroAddress) return 18;
  const k = `${rt.chain.chainId}:${token.toLowerCase()}`;
  if (!decimalsCache.has(k)) {
    try {
      decimalsCache.set(k, Number(await rt.clients.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })));
    } catch {
      return undefined;
    }
  }
  return decimalsCache.get(k);
}

export async function usdOf(rt: ChainRuntime, prices: Record<string, number>, token: Address, amount: bigint): Promise<number | undefined> {
  if (amount === 0n) return 0;
  const price = prices[token.toLowerCase()];
  const dec = await decimalsOf(rt, token);
  if (price === undefined || dec === undefined) return undefined;
  return Number(formatUnits(amount, dec)) * price;
}

export type Scope = { pools: string[]; salts?: string[]; from: "config" | "strategy" };

/**
 * The positions a manager's strategy may touch (task_230): the config's `scope`, else a catalogue
 * strategy's own pools, else undefined — the whole manager, as a bundled strategy always ran.
 */
export function scopeFor(mr: Pick<ManagerRun, "scope">, strategy: Pick<ResolvedStrategy, "source">): Scope | undefined {
  if (mr.scope) return { pools: mr.scope.pools.map((p) => p.toLowerCase()), salts: mr.scope.salts?.map((x) => x.toLowerCase()), from: "config" };
  if (strategy.source) return { pools: strategy.source.pools.map((p) => p.toLowerCase()), from: "strategy" };
  return undefined;
}

export function inScope(scope: Scope | undefined, poolId: string, salt: string): boolean {
  if (!scope) return true;
  if (!scope.pools.includes(poolId.toLowerCase())) return false;
  return !scope.salts || scope.salts.includes(salt.toLowerCase());
}

/** The oracle reference for one pool; `blocked` = an operator cannot act there. */
async function refOf(rt: ChainRuntime, manager: Address, key: PositionObs["key"]): Promise<PositionObs["ref"]> {
  try {
    const r = await rt.reader.oracleReference(manager, key);
    const blocked = r.missing.length
      ? `no oracle feed for ${r.missing.join(", ")}`
      : r.stale?.length
        ? `oracle feed stale for ${r.stale.join(", ")}`
        : r.tick === undefined
          ? "no oracle reference"
          : undefined;
    return { tick: r.tick, tickExact: r.tickExact, maxMidOffsetBps: r.maxMidOffsetBps, blocked };
  } catch (e) {
    return { blocked: `oracle read failed: ${redactUrls((e as Error).message).slice(0, 120)}` }; // task_212: viem puts the RPC URL (key) in the message
  }
}

const add = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : a + b);

export async function observe(args: {
  rt: ChainRuntime;
  entry: ManagerEntry;
  strategy: ResolvedStrategy;
  insight: InsightClient;
  store?: EngineStore;
  state: EngineState;
  now: number;
  /** Record this pass's pool ticks as volatility samples (the executor does; a read-only brief does not). */
  sample?: boolean;
  /** Only these positions are observed, and so only they can be acted on. */
  scope?: Scope;
}): Promise<ManagerObs & { prices: Record<string, number>; outOfScope: number }> {
  const { rt, entry, strategy, insight, store, state, now } = args;
  const chainId = rt.chain.chainId;
  const manager = entry.address as Address;

  const [portfolio, config, priced, history, pools] = await Promise.all([
    rt.reader.portfolio(manager),
    rt.reader.managerConfig(manager),
    insight.prices(chainId),
    insight.history(chainId, manager),
    insight.pools(chainId, manager),
  ]);
  const prices = priced?.prices ?? {};
  const apr = new Map((pools?.ranked ?? []).map((r) => [r.poolId.toLowerCase(), r.feeAprPct]));
  const hist = new Map((history?.positions ?? []).map((h) => [h.salt.toLowerCase(), h]));

  const refs = new Map<string, PositionObs["ref"]>();
  const sampled = new Set<string>();
  const positions: PositionObs[] = [];
  let outOfScope = 0;
  for (const p of portfolio) {
    const poolId = poolIdOf(p.key);
    if (!inScope(args.scope, poolId, p.salt)) {
      outOfScope++;
      continue;
    }
    const tick = tickFromSqrtPriceX96(p.sqrtPriceX96);
    if (!refs.has(poolId)) refs.set(poolId, await refOf(rt, manager, p.key));
    if (store && args.sample && !sampled.has(poolId)) {
      store.recordTick(chainId, poolId, tick, now);
      sampled.add(poolId);
    }
    const volHours = strategy.width.volWindowHours ?? 72;
    const vol = store ? hourlyVolatility(store.ticks(chainId, poolId, now - volHours * HOUR), now - volHours * HOUR) : undefined;

    const valueUsd = add(await usdOf(rt, prices, p.key.currency0, p.amount0), await usdOf(rt, prices, p.key.currency1, p.amount1));
    const feesUsd = add(await usdOf(rt, prices, p.key.currency0, p.fees0), await usdOf(rt, prices, p.key.currency1, p.fees1));

    // Fee rate over the current opening: what it collected plus what it holds uncollected, per day.
    let feeUsdPerDay: number | undefined;
    const h = hist.get(p.salt.toLowerCase());
    const life = h?.lives?.filter((l) => !l.closed).at(-1) ?? h;
    if (life && life.openedAt) {
      const days = (now / 1000 - life.openedAt) / 86_400;
      const collected = add(
        await usdOf(rt, prices, p.key.currency0, BigInt(life.lifetimeFees0 ?? "0")),
        await usdOf(rt, prices, p.key.currency1, BigInt(life.lifetimeFees1 ?? "0")),
      );
      const total = add(collected, feesUsd);
      // Under a day the rate is noise (and a fresh position has earned nothing yet).
      if (total !== undefined && days >= 1) feeUsdPerDay = total / days;
    }

    positions.push({
      salt: p.salt,
      poolId,
      key: p.key,
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      tick,
      valueUsd,
      feesUsd,
      feeUsdPerDay,
      poolAprPct: apr.get(poolId.toLowerCase()),
      ref: refs.get(poolId),
      vol,
      rec: state.positions[positionKey(chainId, manager, p.salt)] ?? { recenters: [] },
    });
  }

  // Stable: the configured pools with no position yet, at their fixed range — where idle_above opens a
  // fresh manager's first position. A pool whose range cannot be read is left out, never guessed.
  const openable: PositionObs[] = [];
  if (entry.type === "stable") {
    const held = new Set(portfolio.map((p) => poolIdOf(p.key).toLowerCase()));
    for (const pool of config.pools) {
      const poolId = poolIdOf(pool.key);
      if (held.has(poolId.toLowerCase()) || !inScope(args.scope, poolId, poolId)) continue;
      const range = await rt.reader.stableRange(manager, poolId).catch(() => undefined);
      if (!range) continue;
      if (!refs.has(poolId)) refs.set(poolId, await refOf(rt, manager, pool.key));
      openable.push({
        salt: poolId,
        poolId,
        key: pool.key,
        tickLower: range.tickLower,
        tickUpper: range.tickUpper,
        tick: tickFromSqrtPriceX96(pool.sqrtPriceX96),
        valueUsd: 0,
        feesUsd: 0,
        poolAprPct: apr.get(poolId.toLowerCase()),
        ref: refs.get(poolId),
        rec: state.positions[positionKey(chainId, manager, poolId)] ?? { recenters: [] },
      });
    }
  }

  const idle: IdleObs[] = [];
  for (const s of [...config.managed, ...config.extra]) {
    if (s.idle === 0n) continue;
    idle.push({ currency: s.currency, amount: s.idle, decimals: s.decimals, symbol: s.symbol, usd: await usdOf(rt, prices, s.currency, s.idle) });
  }

  const mRec = state.managers[managerKey(chainId, manager)] ?? { ops: [], failures: 0 };
  return {
    chainId,
    manager,
    type: entry.type,
    label: entry.label ?? `${manager.slice(0, 10)} (${chainId})`,
    positions,
    openable,
    idle,
    opsUsd: priced?.gas?.opsUsd,
    rec: mRec as ManagerObs["rec"],
    now,
    prices,
    outOfScope,
  };
}

export type { Hex };
