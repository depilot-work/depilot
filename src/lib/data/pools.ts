import type { Address, Hex } from "viem";
import { v4SubgraphUrl } from "@config/subgraphs";
import { stablecoinsFor } from "@config/stablecoins";
import { NATIVE_ADDRESS } from "@/lib/types";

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
};

const ZERO_HOOKS: Address = "0x0000000000000000000000000000000000000000";

// Symmetric, tickSpacing-aligned default range around the 1:1 tick. Always valid; the
// operator narrows it later. Advanced mode lets the user override before submit.
export function defaultTickRange(tickSpacing: number): { tickLower: number; tickUpper: number } {
  const half = tickSpacing * 100;
  return { tickLower: -half, tickUpper: half };
}

// Treat a currency as a "stable" by symbol (best-effort; the on-chain product accepts any pair).
const STABLE_SYMBOLS = /^(usdc|usdt|dai|usde|usds|frax|lusd|gusd|tusd|pyusd|usdc\.e)$/i;
export function looksStable(symbol?: string): boolean {
  return !!symbol && STABLE_SYMBOLS.test(symbol);
}

type SubgraphPool = {
  id: string;
  feeTier: string;
  tickSpacing: string;
  hooks: string;
  totalValueLockedUSD: string;
  token0: { id: string; symbol: string; decimals: string };
  token1: { id: string; symbol: string; decimals: string };
};

// Discover hookless pools via the official Uniswap V4 subgraph (mainnets only). Returns [] when
// no subgraph/key is configured for the chain (e.g. Unichain Sepolia — use manual entry there).
export async function fetchHooklessPools(
  chainId: number,
  opts: { first?: number; stableOnly?: boolean; minTvlUsd?: number } = {},
): Promise<PoolCandidate[]> {
  const url = v4SubgraphUrl(chainId);
  if (!url) return [];

  const first = opts.first ?? 100;
  const allowlist = opts.stableOnly ? stablecoinsFor(chainId) : null;

  // Push the stable/stable filter into the query when an allowlist exists: the V4 subgraph stores
  // token0/token1 address-sorted, so the same address set on both token0_in/token1_in selects
  // exactly stable/stable pairs — already TVL-ordered, no need to fish them out of the global top-N.
  const whereParts = [`hooks: "${ZERO_HOOKS}"`];
  if (allowlist) {
    const inList = JSON.stringify(allowlist.map((a) => a.toLowerCase()));
    whereParts.push(`token0_in: ${inList}`, `token1_in: ${inList}`);
  }
  // Drop dust/spam pools at the source. V4 lets anyone open a pool at any fee tier, so a stable
  // pair has dozens of near-empty ($0–$3 TVL) deployments; a TVL floor keeps the list meaningful.
  if (opts.minTvlUsd) whereParts.push(`totalValueLockedUSD_gte: "${opts.minTvlUsd}"`);
  const query = `{
    pools(first: ${first}, orderBy: totalValueLockedUSD, orderDirection: desc,
          where: { ${whereParts.join(", ")} }) {
      id feeTier tickSpacing hooks totalValueLockedUSD
      token0 { id symbol decimals }
      token1 { id symbol decimals }
    }
  }`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`subgraph ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message ?? "subgraph error");

  const pools: SubgraphPool[] = json.data?.pools ?? [];
  const mapped = pools.map(
    (p): PoolCandidate => ({
      poolId: p.id as Hex,
      currency0: normalizeCurrency(p.token0.id),
      currency1: normalizeCurrency(p.token1.id),
      fee: Number(p.feeTier),
      tickSpacing: Number(p.tickSpacing),
      hooks: ZERO_HOOKS,
      symbol0: p.token0.symbol,
      symbol1: p.token1.symbol,
      decimals0: Number(p.token0.decimals),
      decimals1: Number(p.token1.decimals),
      tvlUsd: Number(p.totalValueLockedUSD),
    }),
  );

  // Allowlist path is already pure stable/stable. Otherwise fall back to the symbol regex
  // (subgraph chains without an allowlist), or pass through for the advanced (non-stable) path.
  if (allowlist) return mapped;
  return opts.stableOnly
    ? mapped.filter((p) => looksStable(p.symbol0) && looksStable(p.symbol1))
    : mapped;
}

// The subgraph represents native ETH as the zero address already; guard anyway.
function normalizeCurrency(id: string): Address {
  return (id === "0x0000000000000000000000000000000000000000" ? NATIVE_ADDRESS : id) as Address;
}
