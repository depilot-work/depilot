"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { deploymentAddresses } from "@/lib/contracts";
import { buildInitData } from "@/lib/create/initData";
import { useCreateManagerBase } from "@/hooks/useCreateManagerBase";
import type { Product } from "@/lib/product";
import type { PoolConfig } from "@/lib/types";

// Create either product through the universal factory. One hook, because the only thing that differs
// is which implementation address is cloned and which ABI encodes `initialize` — and the second of
// those now lives in lib/create/initData.ts, the single encoding site.
//
// initData feeds the hook rather than the create() call because the factory's CREATE2 salt binds
// keccak256(initData): the predicted address must be derived from the exact bytes that will be sent,
// so the name and the pool selection have to reach the prediction reactively.
export function useCreateManager(args: {
  product: Product;
  owner?: Address;
  chainId?: number;
  /** Raw name string — bytes32 encoding, and its length guard, belong to buildInitData. */
  name: string;
  /** Both products take the same shape; Volatile ignores the ranges. */
  pools: PoolConfig[];
  descriptor?: Address;
}) {
  const { product, owner, chainId, name, pools, descriptor } = args;
  const addrs = chainId !== undefined ? deploymentAddresses(chainId) : undefined;
  const impl = product === "stable" ? addrs?.impl : addrs?.volatileImpl;
  const desc = descriptor ?? addrs?.descriptor;
  // The chain's oracle goes into initialize (v2.2). No oracle ⇒ no initData ⇒ nothing to submit; the
  // modal says why rather than creating a manager whose operators are unguarded or blocked.
  const oracle = addrs?.oracle;

  const initData = useMemo(
    () => buildInitData({ product, owner, name, descriptor: desc, oracle, pools }),
    [product, owner, name, desc, oracle, pools],
  );

  return { ...useCreateManagerBase({ impl, owner, chainId, initData }), oracle };
}
