"use client";

import type { Address } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import { useManagerInfo } from "@/hooks/useManagerInfo";

export type ManagerRole = "owner" | "operator" | "visitor";

/**
 * Who the connected wallet is to this manager (task_248): the NFT holder, one of its operators, or a
 * visitor. The page uses it to show only what the wallet can do — an owner-only button in front of a
 * visitor is a revert waiting to be signed.
 *
 * The owner comes from the same lens read the manager screens already make (`useManagerInfo`, so the
 * query is shared, not repeated). The operator bit is the contract's own `operators(address)` — the
 * mapping `onlyAuthorized` checks — read only for a connected wallet that is not the owner. No wallet,
 * no reads at all: that is a visitor, known at once.
 *
 * `loading` is true until the answer is known; callers show nothing role-dependent until then, so an
 * owner never sees buttons appear and a visitor never sees them flash and vanish.
 */
export function useManagerRole(chainId: number, manager: Address | undefined, enabled = true) {
  const { address } = useAccount();
  const ask = enabled && !!address && !!manager;
  const { data: info } = useManagerInfo(ask ? manager : undefined, chainId);
  const owner = info?.owner;
  const isOwner = ask && !!owner && owner.toLowerCase() === address!.toLowerCase();
  const op = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "operators",
    args: address ? [address] : undefined,
    chainId: chainId as SupportedChainId,
    query: { enabled: ask && !!owner && !isOwner, retry: false, staleTime: 15_000 },
  });
  const r = resolveRole({ account: address, enabled, owner, operator: op.isError ? false : (op.data as boolean | undefined) });
  return { ...r, isOwner: !r.loading && r.role === "owner", canOperate: !r.loading && r.role !== "visitor" };
}

/**
 * The decision itself, kept pure for the tests. `operator` undefined means the read has not answered
 * yet; a failed read is passed as false (a contract that cannot say is not trusted to allow).
 */
export function resolveRole(s: { account?: string; enabled?: boolean; owner?: string; operator?: boolean }): { role: ManagerRole; loading: boolean } {
  if (s.enabled === false) return { role: "visitor", loading: true };
  if (!s.account) return { role: "visitor", loading: false };
  if (!s.owner) return { role: "visitor", loading: true };
  if (s.owner.toLowerCase() === s.account.toLowerCase()) return { role: "owner", loading: false };
  if (s.operator === undefined) return { role: "visitor", loading: true };
  return { role: s.operator ? "operator" : "visitor", loading: false };
}

