"use client";

import { useMemo } from "react";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { useCreateManagerBase } from "@/hooks/useCreateManagerBase";
import { isValidPoolKey, type PoolKey } from "@/lib/types";

const ZERO: Address = "0x0000000000000000000000000000000000000000";

// VolatileLPManager create via the universal factory. Volatile InitParams take pool KEYS only (no
// per-pool ranges — ranges are per allocate call). `name` is bytes32 (bytes32(0) ⇒ default name).
export function useCreateVolatileManager(args: {
  owner?: Address;
  chainId?: number;
  name: Hex;
  pools: PoolKey[];
  descriptor?: Address;
}) {
  const { owner, chainId, name, pools, descriptor } = args;
  const impl = chainId !== undefined ? deploymentAddresses(chainId).volatileImpl : undefined;
  const desc = descriptor ?? (chainId !== undefined ? deploymentAddresses(chainId).descriptor : undefined) ?? ZERO;

  // Same guard as the Stable hook: a pool key with an unresolved (0) or non-integer tickSpacing
  // cannot be ABI-encoded, and this memo runs on every render — bail instead of throwing.
  const initData = useMemo<Hex | undefined>(() => {
    if (!owner || pools.length === 0 || !pools.every(isValidPoolKey)) return undefined;
    return encodeFunctionData({
      abi: VolatileLPManagerAbi,
      functionName: "initialize",
      args: [{ owner, name, descriptor: desc, pools }],
    });
  }, [owner, name, desc, pools]);

  return useCreateManagerBase({ impl, owner, chainId, initData });
}
