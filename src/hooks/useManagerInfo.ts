"use client";

import { useMemo } from "react";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { erc20Abi, type Address } from "viem";
import { StableLPManagerAbi, UniLensAbi } from "@abi/index";
import { stablecoinsFor } from "@config/stablecoins";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import { isNative, NATIVE_ADDRESS, type ManagerConfig, type ManagerView, type PoolKey } from "@/lib/types";
import { assembleManagerView } from "@/lib/managerView";

// Manager config + idle balances. PRIMARY path: one `UniLens.managerConfig(manager, extraTokens)` call
// (owner/fee/treasury + managed stables with idle + configured pools + any unmanaged stray idle). FALLBACK
// (if the lens is missing or reverts — e.g. a stale deployment on some chain): read the manager contract
// directly in three multicall phases. This keeps the page resilient to a bad lens while collapsing the
// happy path from ~4 round-trips to one. Selectors are shared by Stable/Volatile, so one ABI reads both.
// Returns the mapped ManagerView plus the raw `config` (product tag, decimals/symbol, live pool prices)
// for callers that want the richer fields without another read.
export function useManagerInfo(manager?: Address, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  // Candidates probed for *unmanaged* idle. Native leads the list: a manager with no native pool
  // never has address(0) in `managedStables`, so ETH sent to it (gas refunds, a mistaken transfer,
  // the factory's creation funding) is invisible unless we name it here. The lens drops a candidate
  // that is already managed or has a zero balance, so this never double-counts.
  const extraTokens = useMemo(
    () => [NATIVE_ADDRESS, ...((stablecoinsFor(chainId ?? 0) ?? []) as readonly Address[])],
    [chainId],
  );

  // ---- Primary: UniLens.managerConfig (one call) ----
  const cfgQuery = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "managerConfig",
    args: manager ? [manager, extraTokens] : undefined,
    chainId: cid,
    query: { enabled: !!lens && !!manager },
  });
  const config = cfgQuery.data as ManagerConfig | undefined;
  // Only fall back to direct reads once the lens has actually failed (or there is no lens for the chain).
  const useDirect = !lens || cfgQuery.isError;

  // ---- Fallback: read the manager directly (3 phases), only when the lens can't serve ----
  const base = { address: manager, abi: StableLPManagerAbi, chainId: cid } as const;
  const meta = useReadContracts({
    contracts: [
      { ...base, functionName: "ownerOf", args: [1n] },
      { ...base, functionName: "PROTOCOL_FEE_BPS" },
      { ...base, functionName: "PROTOCOL_TREASURY" },
      { ...base, functionName: "managedStablesCount" },
      { ...base, functionName: "poolCount" },
    ],
    query: { enabled: !!manager && useDirect },
  });
  const sCount = Number((meta.data?.[3]?.result as bigint | undefined) ?? 0n);
  const pCount = Number((meta.data?.[4]?.result as bigint | undefined) ?? 0n);

  const lists = useReadContracts({
    contracts: [
      ...Array.from({ length: sCount }, (_, i) => ({ ...base, functionName: "managedStables", args: [BigInt(i)] })),
      ...Array.from({ length: pCount }, (_, i) => ({ ...base, functionName: "pools", args: [BigInt(i)] })),
    ],
    query: { enabled: !!manager && useDirect && meta.isSuccess && sCount + pCount > 0 },
  });
  const managedStables = useMemo(
    () => (lists.data?.slice(0, sCount).map((r) => r.result as Address) ?? []).filter(Boolean),
    [lists.data, sCount],
  );
  const dPools = useMemo(
    () => (lists.data?.slice(sCount, sCount + pCount).map((r) => r.result as unknown as PoolKey) ?? []).filter(Boolean),
    [lists.data, sCount, pCount],
  );
  const extras = useMemo(() => {
    const managed = new Set(managedStables.map((a) => a.toLowerCase()));
    return extraTokens.filter((a) => !managed.has(a.toLowerCase()));
  }, [managedStables, extraTokens]);
  // Native is stripped from both halves: `erc20Abi.balanceOf` against address(0) is not a call that
  // can succeed. It comes back in via `useBalance` below — which has to watch `extras` too, or the
  // one case extraTokens was extended for (stray ETH, unmanaged) would silently read as zero.
  const erc20Idle = useMemo(
    () => [...managedStables, ...extras].filter((a) => !isNative(a)),
    [managedStables, extras],
  );
  const hasNative = managedStables.some(isNative) || extras.some(isNative);

  const balances = useReadContracts({
    contracts: erc20Idle.map(
      (address) => ({ abi: erc20Abi, address, functionName: "balanceOf", args: manager ? [manager] : undefined, chainId: cid }) as const,
    ),
    query: { enabled: !!manager && useDirect && lists.isSuccess && erc20Idle.length > 0 },
  });
  const native = useBalance({ address: hasNative && useDirect ? manager : undefined, chainId: cid });

  const directReady = useDirect && meta.isSuccess && (sCount + pCount === 0 || lists.isSuccess) && (erc20Idle.length === 0 || balances.isSuccess) && (!hasNative || native.isSuccess);

  const data = useMemo<ManagerView | undefined>(() => {
    // Happy path: map the lens config to the ManagerView shape the pages already consume.
    if (config) {
      return {
        owner: config.owner,
        protocolFeeBps: config.protocolFeeBps,
        treasury: config.treasury,
        managedStables: config.managed.map((m) => m.currency),
        idleBalances: config.managed.map((m) => m.idle),
        // Keep the price + depth the lens already returned per pool: it is the fallback price source
        // where StateView is absent or still in flight. The range stays undefined — the manager does
        // not expose it (see ManagerPool).
        pools: config.pools.map((p) => ({ key: p.key, sqrtPriceX96: p.sqrtPriceX96, liquidity: p.liquidity })),
        idleExtra: config.extra.map((e) => ({ token: e.currency, balance: e.idle })),
      };
    }
    if (!directReady || !meta.data) return undefined;
    const balMap = new Map<string, bigint>();
    erc20Idle.forEach((a, i) => balMap.set(a.toLowerCase(), (balances.data?.[i]?.result as bigint | undefined) ?? 0n));
    if (hasNative) balMap.set("0x0000000000000000000000000000000000000000", native.data?.value ?? 0n);
    return assembleManagerView({
      owner: meta.data[0].result as Address,
      protocolFeeBps: Number((meta.data[1].result as number | bigint | undefined) ?? 0),
      treasury: meta.data[2].result as Address,
      managedStables,
      pools: dPools,
      balanceOf: (t) => balMap.get(t.toLowerCase()) ?? 0n,
      extraStables: extras,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, directReady, meta.data, lists.data, balances.data, native.data, managedStables, dPools, extras, erc20Idle, hasNative]);

  const refetch = () => {
    cfgQuery.refetch();
    if (useDirect) {
      meta.refetch();
      lists.refetch();
      balances.refetch();
      if (hasNative) native.refetch();
    }
  };
  return { data, config, isLoading: cfgQuery.isLoading || meta.isLoading || lists.isLoading, isError: cfgQuery.isError && meta.isError, refetch };
}
