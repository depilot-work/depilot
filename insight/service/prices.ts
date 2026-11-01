import { zeroAddress } from "viem";
import { fetchGatewayTokenPricesStrict, gatewayStale } from "@/lib/data/gatewayPrices";
import { WETH_BY_CHAIN } from "@config/tokens";

/**
 * What things are worth, for an agent deciding whether an operation pays (task_199).
 *
 * The local MCP server speaks in base units and the ranking speaks in APR; neither can say that a
 * recenter costs $0.04 and the fees it buys back are $0.30. Every economic rule of a strategy — fees over
 * gas, payback, "idle above $5", a daily gas budget — needs exactly two numbers it did not have: a
 * token's USD price and the USD cost of an operation. This is both, per chain.
 *
 * Prices are the Uniswap gateway's map, the same one the app and the ranking value pools with; the native
 * token is priced as the chain's WETH (the gateway lists the wrapped token, the manager holds the native
 * one as address zero). Gas is the chain's current price times the gas an operator operation typically
 * uses — measured on Arbitrum for the task_193 bot, rounded up — so a caller can weigh an action before
 * it has simulated one. A simulation's own estimate is better and replaces this as soon as there is one.
 *
 * Both are cached in memory: prices for five minutes (the gateway map moves slower than that and costs
 * a second), gas for thirty seconds. A refresh that fails serves the last good copy marked `stale`, so a
 * gateway hiccup degrades the answer instead of failing it.
 */

/** Gas units an operator operation typically uses. Estimates, not quotes — a simulation's estimate wins. */
export const OP_GAS_UNITS = {
  recenter: 500_000,
  move: 700_000,
  allocate: 400_000,
  reinvest: 300_000,
  claim: 200_000,
} as const;
export type OpName = keyof typeof OP_GAS_UNITS;

export const PRICES_TTL_MS = 5 * 60_000;
export const GAS_TTL_MS = 30_000;

export type GasClient = { getGasPrice(): Promise<bigint> };

export type PricesAnswer = {
  chainId: number;
  /** Lowercase token address → USD. Address zero is the native token, priced as the chain's WETH. */
  prices: Record<string, number>;
  /** "none" for a chain the gateway does not serve: no prices by configuration, not a failure. */
  source: "gateway" | "none";
  pricesUpdatedAt?: number;
  /** Tokens asked for by `tokens` that the map does not price. */
  unpriced?: string[];
  /**
   * Known stablecoins the gateway did not price, priced from a gateway-priced stablecoin they are
   * pooled with (task_196). Present only when there are any (among `tokens`, when given).
   */
  derived?: string[];
  native?: { usd: number };
  gas?: {
    gwei: number;
    updatedAt: number;
    /** Typical USD cost of each operator operation at this gas price; absent without a native price. */
    opsUsd?: Record<OpName, number>;
  };
  /**
   * The gateway snapshot's own clock (ISO, UTC), when the answer carries one (task_219). Distinct from
   * `pricesUpdatedAt`, which is when this server last fetched it: a frozen gateway answers every fetch
   * with the same old snapshot.
   */
  gatewayDataAt?: string;
  /** `gatewayDataAt` is older than GATEWAY_STALE_MS (3 h): the prices are the frozen snapshot's. */
  gatewayStale?: boolean;
  /** Set when a refresh failed and an earlier copy is being served, or a part could not be read. */
  stale?: boolean;
  degraded?: string[];
};

export type PricesDeps = {
  clientFor: (chainId: number) => GasClient | undefined;
  fetchPrices?: (chainId: number) => Promise<{ prices: Record<string, number>; source: "gateway" | "none"; derived?: string[]; dataAt?: number }>;
  now?: () => number;
};

type Cached<T> = { at: number; value: T };

export function makePrices(deps: PricesDeps) {
  const fetchPrices = deps.fetchPrices ?? fetchGatewayTokenPricesStrict;
  const now = deps.now ?? Date.now;
  const priceCache = new Map<number, Cached<{ prices: Record<string, number>; source: "gateway" | "none"; derived: string[]; dataAt?: number }>>();
  const gasCache = new Map<number, Cached<bigint>>();

  async function priceMap(chainId: number) {
    const hit = priceCache.get(chainId);
    if (hit && now() - hit.at < PRICES_TTL_MS) return { ...hit, stale: false };
    try {
      const fresh = await fetchPrices(chainId);
      const prices: Record<string, number> = {};
      for (const [k, v] of Object.entries(fresh.prices)) prices[k.toLowerCase()] = v;
      const weth = WETH_BY_CHAIN[chainId]?.toLowerCase();
      if (weth && prices[weth] !== undefined) prices[zeroAddress] = prices[weth];
      const entry = { at: now(), value: { prices, source: fresh.source, derived: (fresh.derived ?? []).map((a) => a.toLowerCase()), dataAt: fresh.dataAt } };
      priceCache.set(chainId, entry);
      return { ...entry, stale: false };
    } catch (e) {
      if (hit) return { ...hit, stale: true, error: (e as Error).message };
      return { error: (e as Error).message };
    }
  }

  async function gasPrice(chainId: number) {
    const hit = gasCache.get(chainId);
    if (hit && now() - hit.at < GAS_TTL_MS) return { ...hit, stale: false };
    const client = deps.clientFor(chainId);
    if (!client) return hit ? { ...hit, stale: true, error: "no RPC for this chain" } : { error: "no RPC for this chain" };
    try {
      const entry = { at: now(), value: await client.getGasPrice() };
      gasCache.set(chainId, entry);
      return { ...entry, stale: false };
    } catch (e) {
      if (hit) return { ...hit, stale: true, error: (e as Error).message };
      return { error: (e as Error).message };
    }
  }

  return async function getPrices(chainId: number, tokens?: readonly string[]): Promise<PricesAnswer> {
    const [p, g] = await Promise.all([priceMap(chainId), gasPrice(chainId)]);
    const degraded: string[] = [];
    if ("error" in p && p.error) degraded.push(`prices: ${p.error}`);
    if ("error" in g && g.error) degraded.push(`gas: ${g.error}`);

    const all = "value" in p && p.value ? p.value.prices : {};
    let prices = all;
    let unpriced: string[] | undefined;
    if (tokens?.length) {
      prices = {};
      unpriced = [];
      for (const t of tokens.map((x) => x.toLowerCase())) {
        if (all[t] !== undefined) prices[t] = all[t];
        else unpriced.push(t);
      }
    }
    const nativeUsd = all[zeroAddress];
    const dataAt = "value" in p && p.value ? p.value.dataAt : undefined;
    const derived = ("value" in p && p.value ? p.value.derived : []).filter((a) => prices[a] !== undefined);
    const out: PricesAnswer = {
      chainId,
      prices,
      source: "value" in p && p.value ? p.value.source : "gateway",
      ...("at" in p && p.at !== undefined ? { pricesUpdatedAt: p.at } : {}),
      ...(unpriced?.length ? { unpriced } : {}),
      ...(derived.length ? { derived } : {}),
      ...(nativeUsd !== undefined ? { native: { usd: nativeUsd } } : {}),
      // Judged at answer time, not fetch time: a cached copy ages too (task_219).
      ...(dataAt !== undefined ? { gatewayDataAt: new Date(dataAt).toISOString(), gatewayStale: gatewayStale(dataAt, now()) } : {}),
    };
    if ("value" in g && g.value !== undefined) {
      const wei = Number(g.value);
      out.gas = { gwei: wei / 1e9, updatedAt: g.at };
      if (nativeUsd !== undefined) {
        const ops = {} as Record<OpName, number>;
        for (const [op, units] of Object.entries(OP_GAS_UNITS)) ops[op as OpName] = (wei * units * nativeUsd) / 1e18;
        out.gas.opsUsd = ops;
      }
    }
    if (("stale" in p && p.stale) || ("stale" in g && g.stale)) out.stale = true;
    if (degraded.length) out.degraded = degraded;
    return out;
  };
}
