"use client";

import { useMemo } from "react";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { useCreateManagerBase } from "@/hooks/useCreateManagerBase";
import type { PoolConfig } from "@/lib/types";

const ZERO: Address = "0x0000000000000000000000000000000000000000";

// StableLPManager create via the universal factory. `name` is bytes32 (see @/lib/name); bytes32(0) ⇒
// the contract's default name. `pools` are StablePoolInit tuples ({key, tickLower, tickUpper}) — Stable
// pins one fixed range per pool at init. Descriptor defaults to the chain's deployed descriptor.
export function useCreateManager(args: {
  owner?: Address;
  chainId?: number;
  name: Hex;
  pools: PoolConfig[];
  descriptor?: Address;
}) {
  const { owner, chainId, name, pools, descriptor } = args;
  const impl = chainId !== undefined ? deploymentAddresses(chainId).impl : undefined;
  const desc = descriptor ?? (chainId !== undefined ? deploymentAddresses(chainId).descriptor : undefined) ?? ZERO;

  const initData = useMemo<Hex | undefined>(() => {
    if (!owner || pools.length === 0) return undefined;
    return encodeFunctionData({
      abi: StableLPManagerAbi,
      functionName: "initialize",
      args: [{ owner, name, descriptor: desc, pools }],
    });
  }, [owner, name, desc, pools]);

  return useCreateManagerBase({ impl, owner, chainId, initData });
}
