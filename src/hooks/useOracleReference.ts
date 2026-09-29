"use client";

import type { Address } from "viem";
import { useBlock, useReadContracts } from "wagmi";
import { UniLensAbi } from "@abi/index";
import { AggregatorV3Abi } from "@/lib/abi/aggregatorV3";
import { deploymentAddresses } from "@/lib/contracts";
import { oracleReferenceFromStatus, pairFeeds, type FeedRound, type OracleStatusView } from "@/lib/oracleReference";
import type { SupportedChainId } from "@config/chains";

/**
 * The tick the manager's oracle considers fair for a pair, and how far an operator's range may sit from
 * it. Two reads: the lens for which feeds this manager's oracle has, then the two feeds themselves —
 * plus the latest block, whose timestamp is what the oracle measures a feed's age against.
 *
 * Everything here is optional on purpose. A manager with no oracle, an oracle without a feed for one of
 * the currencies, an older oracle whose lens call reverts — all of them mean "no reference to centre on",
 * and the caller falls back to the pool price rather than showing a number it cannot stand behind.
 *
 * What the reads mean is decided in `oracleReferenceFromStatus`, which the MCP Reader shares.
 */
export function useOracleReference(
  manager: Address | undefined,
  chainId: number | undefined,
  currency0: Address | undefined,
  currency1: Address | undefined,
) {
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  const enabled = !!lens && !!manager && !!currency0 && !!currency1;

  const status = useReadContracts({
    contracts: enabled
      ? [{ abi: UniLensAbi, address: lens!, functionName: "oracleStatus", args: [manager!], chainId: chainId as SupportedChainId }]
      : [],
    query: { enabled },
  });

  const st = status.data?.[0]?.status === "success" ? (status.data[0].result as OracleStatusView) : undefined;
  const { f0, f1 } = pairFeeds(st, currency0 ?? "", currency1 ?? "");

  const answers = useReadContracts({
    contracts:
      f0 && f1
        ? [
            { abi: AggregatorV3Abi, address: f0.aggregator as Address, functionName: "latestRoundData", chainId: chainId as SupportedChainId },
            { abi: AggregatorV3Abi, address: f1.aggregator as Address, functionName: "latestRoundData", chainId: chainId as SupportedChainId },
          ]
        : [],
    query: { enabled: !!f0 && !!f1 },
  });
  // Chain time, not the browser's: the oracle compares `updatedAt` with `block.timestamp`.
  const block = useBlock({ chainId: chainId as SupportedChainId, query: { enabled: !!f0 && !!f1 } });

  const round = (i: number): FeedRound | undefined => {
    const r = answers.data?.[i];
    if (r?.status !== "success") return undefined;
    // latestRoundData returns (roundId, answer, startedAt, updatedAt, answeredInRound).
    const [, answer, , updatedAt] = r.result as readonly [bigint, bigint, bigint, bigint, bigint];
    return { answer, updatedAt };
  };

  const ref = oracleReferenceFromStatus({
    status: st,
    currency0: currency0 ?? "",
    currency1: currency1 ?? "",
    rounds: [round(0), round(1)],
    now: block.data?.timestamp,
  });

  return {
    /** Fair tick per the feeds, or undefined when there is nothing to centre on. */
    tick: ref.tick,
    /** The same, unrounded — what a verdict (on the bound or on the spot margin) is measured against. */
    tickExact: ref.tickExact,
    /** How far a range's midpoint may sit from it, in bps. Undefined on an oracle that predates the bound. */
    maxMidOffsetBps: ref.maxMidOffsetBps,
    /** How far the pool may sit from the reference when liquidity is added — the bound a pre-swap can trip. */
    maxSpotDeviationBps: ref.maxSpotDeviationBps,
    /** How far below fair value an operator's swap may execute, fee and price impact included. */
    maxDeviationBps: ref.maxDeviationBps,
    /**
     * A feed of this pair is past its heartbeat: the oracle declines to judge, and every operator swap or
     * add in the pool fails closed (OperatorSwapUnverified) until the feed updates. The owner is not gated.
     */
    stale: ref.stale.length > 0,
    /** The oracle this manager is wired to, if any. Absent means an operator cannot act at all. */
    oracle: ref.oracle as Address | undefined,
    isLoading: status.isLoading || answers.isLoading || block.isLoading,
  };
}
