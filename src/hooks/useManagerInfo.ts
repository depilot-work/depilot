"use client";

import { useMemo } from "react";
import { useBalance, useReadContracts } from "wagmi";
import { erc20Abi, type Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { stablecoinsFor } from "@config/stablecoins";
import type { SupportedChainId } from "@config/chains";
import { isNative, type ManagerView, type PoolKey } from "@/lib/types";
import { assembleManagerView } from "@/lib/managerView";

// Manager config + idle balances, read DIRECTLY from the manager contract (owner, protocol fee/treasury,
// managed stables + per-stable idle, configured pools) instead of via UniLens.managerInfo. The deployed
// lens is stale on some chains (arbitrum's reverts on volatile managers), so the aggregator can't be
// trusted; every field here comes from selectors shared by StableLPManager and VolatileLPManager, so one
// ABI reads both products. Also probes the chain's stablecoins for any UNMANAGED idle the user sent in
// (a token in no pool → absent from managedStables) so it stays visible/recoverable (`idleExtra`).
export function useManagerInfo(manager?: Address, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const base = { address: manager, abi: StableLPManagerAbi, chainId: cid } as const;

  // Phase 1 — scalars + array lengths (TOKEN_ID is the constant 1).
  const meta = useReadContracts({
    contracts: [
      { ...base, functionName: "ownerOf", args: [1n] },
      { ...base, functionName: "PROTOCOL_FEE_BPS" },
      { ...base, functionName: "PROTOCOL_TREASURY" },
      { ...base, functionName: "managedStablesCount" },
      { ...base, functionName: "poolCount" },
    ],
    query: { enabled: !!manager },
  });
  const sCount = Number((meta.data?.[3]?.result as bigint | undefined) ?? 0n);
  const pCount = Number((meta.data?.[4]?.result as bigint | undefined) ?? 0n);

  // Phase 2 — managedStables[i] and pools[i] (each `pools(i)` returns a PoolKey tuple).
  const lists = useReadContracts({
    contracts: [
      ...Array.from({ length: sCount }, (_, i) => ({ ...base, functionName: "managedStables", args: [BigInt(i)] })),
      ...Array.from({ length: pCount }, (_, i) => ({ ...base, functionName: "pools", args: [BigInt(i)] })),
    ],
    query: { enabled: !!manager && meta.isSuccess && sCount + pCount > 0 },
  });
  const managedStables = useMemo(
    () => (lists.data?.slice(0, sCount).map((r) => r.result as Address) ?? []).filter(Boolean),
    [lists.data, sCount],
  );
  const pools = useMemo(
    () => (lists.data?.slice(sCount, sCount + pCount).map((r) => r.result as unknown as PoolKey) ?? []).filter(Boolean),
    [lists.data, sCount, pCount],
  );

  // Idle: ERC-20 balances via one multicall (native via useBalance). Probe managed stables + any chain
  // stablecoin not already managed (surfaces stray idle like USDT the user sent into a USDC/ETH manager).
  const extras = useMemo(() => {
    const managed = new Set(managedStables.map((a) => a.toLowerCase()));
    return (stablecoinsFor(chainId ?? 0) ?? []).filter((a) => !managed.has(a.toLowerCase()));
  }, [managedStables, chainId]);
  const erc20Idle = useMemo(() => [...managedStables.filter((a) => !isNative(a)), ...extras], [managedStables, extras]);
  const hasNative = managedStables.some(isNative);

  const balances = useReadContracts({
    contracts: erc20Idle.map(
      (address) => ({ abi: erc20Abi, address, functionName: "balanceOf", args: manager ? [manager] : undefined, chainId: cid }) as const,
    ),
    query: { enabled: !!manager && lists.isSuccess && erc20Idle.length > 0 },
  });
  const native = useBalance({ address: hasNative ? manager : undefined, chainId: cid });

  const configReady = meta.isSuccess && (sCount + pCount === 0 || lists.isSuccess);
  const balReady = (erc20Idle.length === 0 || balances.isSuccess) && (!hasNative || native.isSuccess);

  const data = useMemo<ManagerView | undefined>(() => {
    if (!configReady || !balReady || !meta.data) return undefined;
    const balMap = new Map<string, bigint>();
    erc20Idle.forEach((a, i) => balMap.set(a.toLowerCase(), (balances.data?.[i]?.result as bigint | undefined) ?? 0n));
    if (hasNative) balMap.set("0x0000000000000000000000000000000000000000", native.data?.value ?? 0n);
    return assembleManagerView({
      owner: meta.data[0].result as Address,
      protocolFeeBps: Number((meta.data[1].result as number | bigint | undefined) ?? 0),
      treasury: meta.data[2].result as Address,
      managedStables,
      pools,
      balanceOf: (t) => balMap.get(t.toLowerCase()) ?? 0n,
      extraStables: extras,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configReady, balReady, meta.data, lists.data, balances.data, native.data, managedStables, pools, extras, erc20Idle, hasNative]);

  const refetch = () => {
    meta.refetch();
    lists.refetch();
    balances.refetch();
    if (hasNative) native.refetch();
  };
  return { data, isLoading: meta.isLoading || lists.isLoading || balances.isLoading, isError: meta.isError, refetch };
}
