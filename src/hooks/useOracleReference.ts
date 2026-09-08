"use client";

import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { UniLensAbi } from "@abi/index";
import { AggregatorV3Abi } from "@/lib/abi/aggregatorV3";
import { deploymentAddresses } from "@/lib/contracts";
import { referenceTick, type FeedPrice } from "@/lib/oracleReference";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";

type FeedInfo = { currency: Address; aggregator: Address; heartbeat: number; feedDecimals: number; tokenDecimals: number };
type OracleStatus = {
  oracle: Address;
  isChainlinkLike: boolean;
  maxDeviationBps: number;
  maxSpotDeviationBps: number;
  maxMidOffsetBps: number;
  sequencerUptimeFeed: Address;
  sequencerGracePeriod: number;
  feeds: readonly FeedInfo[];
};

/**
 * The tick the manager's oracle considers fair for a pair, and how far an operator's range may sit from
 * it. Two reads: the lens for which feeds this manager's oracle has, then the two feeds themselves.
 *
 * Everything here is optional on purpose. A manager with no oracle, an oracle without a feed for one of
 * the currencies, an older oracle whose lens call reverts — all of them mean "no reference to centre on",
 * and the caller falls back to the pool price rather than showing a number it cannot stand behind.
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

  const st = status.data?.[0]?.status === "success" ? (status.data[0].result as OracleStatus) : undefined;
  const wired = st && st.oracle !== ZERO ? st : undefined;
  const feedFor = (c: Address | undefined) =>
    c ? wired?.feeds.find((f) => f.currency.toLowerCase() === c.toLowerCase()) : undefined;
  const f0 = feedFor(currency0);
  const f1 = feedFor(currency1);

  const answers = useReadContracts({
    contracts:
      f0 && f1
        ? [
            { abi: AggregatorV3Abi, address: f0.aggregator, functionName: "latestRoundData", chainId: chainId as SupportedChainId },
            { abi: AggregatorV3Abi, address: f1.aggregator, functionName: "latestRoundData", chainId: chainId as SupportedChainId },
          ]
        : [],
    query: { enabled: !!f0 && !!f1 },
  });

  const price = (i: number, feed: FeedInfo | undefined): FeedPrice | undefined => {
    const r = answers.data?.[i];
    if (!feed || r?.status !== "success") return undefined;
    // latestRoundData returns a tuple; the answer is its second member.
    const answer = (r.result as readonly [bigint, bigint, bigint, bigint, bigint])[1];
    return { answer, feedDecimals: feed.feedDecimals, tokenDecimals: feed.tokenDecimals };
  };

  return {
    /** Fair tick per the feeds, or undefined when there is nothing to centre on. */
    tick: referenceTick(price(0, f0), price(1, f1)),
    /** How far a range's midpoint may sit from it, in bps. Undefined on an oracle that predates the bound. */
    maxMidOffsetBps: wired?.maxMidOffsetBps,
    /** How far the pool may sit from the reference when liquidity is added — the bound a pre-swap can trip. */
    maxSpotDeviationBps: wired?.maxSpotDeviationBps,
    /** The oracle this manager is wired to, if any. Absent means an operator cannot act at all. */
    oracle: wired?.oracle,
    isLoading: status.isLoading || answers.isLoading,
  };
}
