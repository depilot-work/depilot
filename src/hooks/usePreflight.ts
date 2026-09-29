"use client";

import { useState } from "react";
import { BaseError, decodeErrorResult, type Abi, type Address, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { ChainlinkPriceOracleAbi, VolatileLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// What a revert is decoded against: the manager's own errors plus the oracle's, which an operator's add
// reverts with from inside the manager (`SpotPriceOutOfBounds`, `PositionOffReference`).
// `TickNotMultipleOfSpacing` is thrown by the PositionMath library and so is missing from the manager's
// generated ABI; without it here a bad range would surface as a bare selector (0x717fa13e).
const REVERT_ABI: Abi = [
  ...VolatileLPManagerAbi,
  ...ChainlinkPriceOracleAbi.filter((x) => x.type === "error"),
  { type: "error", name: "TickNotMultipleOfSpacing", inputs: [{ type: "int24" }, { type: "int24" }] },
];

/** A failed call, with a custom error decoded to its name so `friendlyError` can match it. */
export function preflightError(e: unknown): unknown {
  const data =
    e instanceof BaseError
      ? (e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data
      : undefined;
  if (!data) return e;
  try {
    const { errorName } = decodeErrorResult({ abi: REVERT_ABI, data });
    return new Error(`The transaction would revert: ${errorName}`);
  } catch {
    return e;
  }
}

/**
 * Run a write as an `eth_call` from the connected account before the wallet is asked to sign.
 *
 * A wallet simulates too, but what it shows for a revert is "this transaction is likely to fail" with
 * no reason — and if the user backs out, all that reaches the app is "User rejected". The contract's
 * reason (`MinLiquidityNotMet`, `SpotPriceOutOfBounds`, …) is lost exactly when it is needed (task_133;
 * task_132 for move). Simulating here keeps it, and it lands in the same `error` the flows already show.
 *
 * A plain `call` with calldata the caller encodes (type-checked there with `encodeFunctionData`), not
 * `simulateContract`: viem's generics over the full manager ABI and the multi-chain client exhaust tsc.
 */
export function usePreflight(chainId: number | undefined) {
  const client = usePublicClient({ chainId: chainId as SupportedChainId | undefined });
  const { address: account } = useAccount();
  const [simulating, setSimulating] = useState(false);
  const [error, setError] = useState<unknown>(null);

  /** True when the call would succeed — or cannot be checked (no client or account yet). */
  async function preflight(to: Address, data: Hex): Promise<boolean> {
    setError(null);
    if (!client || !account) return true;
    setSimulating(true);
    try {
      await client.call({ account, to, data });
      return true;
    } catch (e) {
      setError(preflightError(e));
      return false;
    } finally {
      setSimulating(false);
    }
  }

  return { preflight, simulating, error, clear: () => setError(null) };
}
