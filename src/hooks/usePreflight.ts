"use client";

import { useState } from "react";
import { BaseError, type Address, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import type { SupportedChainId } from "@config/chains";
import { decodeRevertData } from "@/lib/revertAbi";

/**
 * A failed call, with its revert named so `friendlyError` can match it.
 *
 * Decoded against `REVERT_ABI` (src/lib/revertAbi.ts) — the manager's errors plus the oracle's, the
 * PositionMath library's and v4 core's, all of which a manager call can revert with. The original error
 * stays as `cause`, so the decoded args (`MinLiquidityNotMet(got, min)`) are not thrown away.
 */
export function preflightError(e: unknown): unknown {
  const data =
    e instanceof BaseError
      ? (e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data
      : undefined;
  const { errorName, reason } = decodeRevertData(data);
  const what = errorName ?? reason;
  if (!what) return e;
  return new Error(`The transaction would revert: ${what}`, { cause: e });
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
