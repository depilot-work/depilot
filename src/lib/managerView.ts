import type { Address } from "viem";
import type { ManagerPool, ManagerView, PoolKey } from "@/lib/types";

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
export function idleView(v?: ManagerView): { tokens: Address[]; balances: bigint[] } {
  const tokens = [...(v?.managedStables ?? []), ...(v?.idleExtra ?? []).map((e) => e.token)];
  const balances = [...(v?.idleBalances ?? []), ...(v?.idleExtra ?? []).map((e) => e.balance)];
  return { tokens, balances };
}
