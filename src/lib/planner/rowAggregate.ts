import type { Address } from "viem";
import type { Flow } from "@/lib/tx/transfers";

// What Stable's and Volatile's allocate plans do identically: fold the per-pool rows into batch
// totals and a per-token consumption map, then compare that map to idle. Both derivations carried a
// verbatim copy of this — including the `active`/`legs`/`opens`/`topups` block and the `consumed`
// loop — with the real differences (Stable's single-source mode, Volatile's duplicate-salt guard)
// bolted on either side of it. Only the shared middle lives here.

/** The row shape both products emit. `L` is the product's leg type; Volatile adds a `salt`. */
export type AllocRowBase<L> = {
  leg: L;
  deployUsd: number;
  swapUsd: number;
  topup: boolean;
  c0: Address;
  c1: Address;
  used0: bigint;
  used1: bigint;
};

export type RowAggregate<R extends AllocRowBase<unknown>> = {
  active: R[];
  legs: R["leg"][];
  opens: number;
  topups: number;
  totalDeploy: number;
  totalSwap: number;
  /** lowercased token address -> total drawn from idle across every active row */
  consumed: Record<string, bigint>;
};

/** Fold the rows a user has filled in (deployUsd > 0) into batch totals and per-token consumption. */
export function aggregateRows<R extends AllocRowBase<unknown>>(rows: Record<string, R>): RowAggregate<R> {
  const active = Object.values(rows).filter((r) => r.deployUsd > 0);

  const consumed: Record<string, bigint> = {};
  for (const r of active) {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    consumed[a0] = (consumed[a0] ?? 0n) + r.used0;
    consumed[a1] = (consumed[a1] ?? 0n) + r.used1;
  }

  return {
    active,
    legs: active.map((r) => r.leg),
    opens: active.filter((r) => !r.topup).length,
    topups: active.filter((r) => r.topup).length,
    totalDeploy: active.reduce((s, r) => s + r.deployUsd, 0),
    totalSwap: active.reduce((s, r) => s + r.swapUsd, 0),
    consumed,
  };
}

/** Tokens the batch would draw more of than the manager holds idle — the UI blocks on this. */
export function overspentTokens(
  tokens: readonly Address[],
  consumed: Record<string, bigint>,
  idle: Record<string, bigint>,
): Address[] {
  return tokens.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > (idle[a.toLowerCase()] ?? 0n));
}

/** The "you spend" list: every token with a non-zero draw, in the caller's token order. */
export function spendList(tokens: readonly Address[], consumed: Record<string, bigint>): Flow[] {
  return tokens
    .filter((a) => (consumed[a.toLowerCase()] ?? 0n) > 0n)
    .map((a) => ({ token: a, value: consumed[a.toLowerCase()] }));
}
