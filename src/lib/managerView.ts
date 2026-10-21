import type { Address } from "viem";
import type { ManagerConfig, ManagerPool, ManagerView, PoolKey } from "@/lib/types";

// Pure assembly of a ManagerView from raw manager reads. Mirrors the on-chain UniLens.managerInfo, but
// built from direct reads so the portfolio survives a stale/incompatible deployed lens (the arbitrum
// lens reverts on volatile managers — see useManagerInfo). Kept side-effect-free for unit testing.

/** Idle balance of the manager per token address (native handled by the caller before this runs). */
export type BalanceOf = (token: Address) => bigint;

export function assembleManagerView(args: {
  owner: Address;
  protocolFeeBps: number;
  treasury: Address;
  managedStables: readonly Address[];
  pools: readonly PoolKey[];
  balanceOf: BalanceOf;
  extraStables?: readonly Address[]; // chain stablecoins to probe for unmanaged idle
}): ManagerView {
  const managed = new Set(args.managedStables.map((a) => a.toLowerCase()));
  const idleBalances = args.managedStables.map((a) => args.balanceOf(a));
  // `pools(uint256)` is identity-only: it returns the PoolKey and nothing else. The range the
  // manager holds its position at stays unknown here, and is left undefined rather than filled with
  // a placeholder — see ManagerPool. This path also has no price (the lens path does).
  const pools: ManagerPool[] = args.pools.map((key) => ({ key }));
  const idleExtra = (args.extraStables ?? [])
    .filter((a) => !managed.has(a.toLowerCase()))
    .map((token) => ({ token, balance: args.balanceOf(token) }))
    .filter((e) => e.balance > 0n);
  return {
    owner: args.owner,
    protocolFeeBps: args.protocolFeeBps,
    treasury: args.treasury,
    managedStables: args.managedStables,
    idleBalances,
    pools,
    idleExtra,
  };
}

/**
 * The full idle surface to display / withdraw: every managed stable (index-aligned to its idle
 * balance) followed by the unmanaged idle tokens. Deposit/allocate keep using `managedStables` alone —
 * only the idle panel, withdraw, and TVL use this union.
 */
/**
 * The lens's `managerConfig` in the shape the pages consume. Extracted so a *fresh* read can be mapped
 * outside React's render — `useManagerInfo.refetch()` returns one, and the withdraw flow plans against
 * it at signing time rather than against whatever the form last rendered (task_051).
 */
export function viewFromConfig(config: ManagerConfig): ManagerView {
  return {
    owner: config.owner,
    protocolFeeBps: config.protocolFeeBps,
    treasury: config.treasury,
    managedStables: config.managed.map((m) => m.currency),
    idleBalances: config.managed.map((m) => m.idle),
    // Keep the price + depth the lens already returned per pool: it is the fallback price source where
    // StateView is absent or still in flight. The range stays undefined — the manager does not expose it.
    pools: config.pools.map((p) => ({ key: p.key, sqrtPriceX96: p.sqrtPriceX96, liquidity: p.liquidity })),
    idleExtra: config.extra.map((e) => ({ token: e.currency, balance: e.idle })),
  };
}

/** One token's idle balance out of a view's managed + unmanaged halves (0 when it holds none). */
export function idleOf(v: ManagerView | undefined, token: Address): bigint {
  const t = token.toLowerCase();
  const { tokens, balances } = idleView(v);
  const i = tokens.findIndex((a) => a.toLowerCase() === t);
  return i >= 0 ? (balances[i] ?? 0n) : 0n;
}

export function idleView(v?: ManagerView): { tokens: Address[]; balances: bigint[] } {
  const tokens = [...(v?.managedStables ?? []), ...(v?.idleExtra ?? []).map((e) => e.token)];
  const balances = [...(v?.idleBalances ?? []), ...(v?.idleExtra ?? []).map((e) => e.balance)];
  return { tokens, balances };
}

/**
 * Active liquidity of the pool a position sits in, as the manager read reported it.
 *
 * Matched on the whole PoolKey rather than on the currency pair: the same pair exists at several fee
 * tiers, and picking the wrong one would bound a swap by a stranger's depth. Undefined when the pool is
 * not in the list or the read did not produce liquidity — callers treat that as "no bound", never zero.
 */
export function poolLiquidityFor(pools: readonly ManagerPool[] | undefined, key: PoolKey): bigint | undefined {
  return poolFor(pools, key)?.liquidity;
}

/** The lens's live price of `key` among the manager's pools — a bridge swap is sized against it. */
export function poolPriceFor(pools: readonly ManagerPool[] | undefined, key: PoolKey): bigint | undefined {
  return poolFor(pools, key)?.sqrtPriceX96;
}

function poolFor(pools: readonly ManagerPool[] | undefined, key: PoolKey): ManagerPool | undefined {
  const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
  return pools?.find(
    (p) =>
      same(p.key.currency0, key.currency0) &&
      same(p.key.currency1, key.currency1) &&
      p.key.fee === key.fee &&
      p.key.tickSpacing === key.tickSpacing &&
      same(p.key.hooks, key.hooks),
  );
}
