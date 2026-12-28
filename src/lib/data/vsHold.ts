import type { Address } from "viem";
import { valueUsd } from "@/lib/pricing/usd";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { PositionView } from "@/lib/types";

// The manager against simply holding what was put in (task_289): everything it holds now — positions,
// uncollected fees after the protocol's share, idle balances — against the net deposits (deposited −
// withdrawn, per currency) at today's prices. The question a person actually asks: "did I lose money?"
// A loss of the market itself (the deposited tokens got cheaper) is in neither side's favour, so it
// cancels out; what is left is what the pools, the swaps and the fees did.

// `pct` is undefined when the net deposit is zero or negative — more withdrawn than put in (task_325):
// there is nothing to divide by, but the dollar amounts still hold and the Result tile needs them.
export type VsHold = { holdingsUsd: number; hodlUsd: number; deltaUsd: number; pct: number | undefined };

export function vsHold(args: {
  flows: Map<string, { deposited: bigint; withdrawn: bigint }>;
  positions: readonly PositionView[] | undefined;
  idleTokens: readonly Address[] | undefined;
  idleBalances: readonly bigint[] | undefined;
  protocolFeeBps: number;
  get: MetaGet;
  price: PriceGet;
}): VsHold | undefined {
  const { flows, positions, idleTokens, idleBalances, protocolFeeBps, get, price } = args;
  if (!flows.size || !positions) return undefined;
  const usd = (raw: bigint, token: Address): number | undefined => {
    if (raw === 0n) return 0;
    const p = price(token);
    return p === undefined ? undefined : valueUsd(raw, get(token).decimals, p);
  };

  // Only currencies the holdings side can see (task_292): money the manager does not count as held —
  // say ETH a stable manager no longer shows as idle (zero balance after an escape-hatch withdrawal) —
  // must not count as put in either (task_298: while it is idle, it counts on both sides).
  const seen = new Set<string>([
    ...(idleTokens ?? []).map((t) => t.toLowerCase()),
    ...positions.flatMap((p) => [p.key.currency0.toLowerCase(), p.key.currency1.toLowerCase()]),
  ]);
  let hodlUsd = 0;
  let counted = false;
  for (const [currency, f] of flows) {
    if (!seen.has(currency.toLowerCase())) continue;
    const v = usd(f.deposited - f.withdrawn, currency as Address);
    if (v === undefined) return undefined; // a deposit we cannot price makes the comparison meaningless
    hodlUsd += v;
    counted = true;
  }

  let holdingsUsd = 0;
  const keep = BigInt(10_000 - protocolFeeBps);
  for (const p of positions) {
    for (const [raw, token] of [
      [p.amount0 + (p.fees0 * keep) / 10_000n, p.key.currency0],
      [p.amount1 + (p.fees1 * keep) / 10_000n, p.key.currency1],
    ] as const) {
      const v = usd(raw, token as Address);
      if (v === undefined) return undefined;
      holdingsUsd += v;
    }
  }
  (idleTokens ?? []).forEach((t, i) => {
    const v = usd(idleBalances?.[i] ?? 0n, t);
    holdingsUsd += v ?? NaN;
  });
  // No deposit the holdings side can see is no comparison at all; an unpriced holding is none either.
  if (!counted || !Number.isFinite(holdingsUsd)) return undefined;
  return { holdingsUsd, hodlUsd, deltaUsd: holdingsUsd - hodlUsd, pct: hodlUsd > 0 ? holdingsUsd / hodlUsd - 1 : undefined };
}
