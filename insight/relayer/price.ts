import type { Address, Hex } from "viem";
import { ETH_USD_FEED, GAS_CEILING, type RelayerChainId } from "./chains.js";

/**
 * What a creation costs the relayer and what it charges for it (task_249, stage 2).
 *
 *   cost  = estimateGas × 1.2 × maxFeePerGas + L1 fee        (wei; Arbitrum's L1 part is inside estimateGas)
 *   price = cost × ETH/USD × 1.5, rounded UP to the cent, never below $0.10   (USDC = $1)
 *
 * The 1.2 is the headroom the signed gas limit gets over the estimate; pricing at the limit rather than
 * at the estimate means a creation that uses all of its limit is still covered. ETH/USD is Chainlink's
 * feed on the chain of execution, refused when older than its heartbeat; the fallback is insight's own
 * price map (the Uniswap gateway). Neither → no quote.
 */

export const GAS_HEADROOM_NUM = 12n; // × 1.2
export const GAS_HEADROOM_DEN = 10n;
export const DEFAULT_MARKUP = 1.5;
export const DEFAULT_MIN_USDC = 0.1;

/** What the relayer reads and sends — a narrow view of a viem public client, so tests can fake it. */
export type RelayerClient = {
  estimateGas(args: { account: Address; to: Address; data: Hex; value?: bigint }): Promise<bigint>;
  estimateFeesPerGas(): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>;
  /** OP-stack L1 data fee + operator fee for this call; 0 elsewhere. */
  l1Fee(args: { account: Address; to: Address; data: Hex }): Promise<bigint>;
  getBalance(args: { address: Address }): Promise<bigint>;
  getCode(args: { address: Address }): Promise<Hex | undefined>;
  readContract(args: unknown): Promise<unknown>;
  getTransactionCount(args: { address: Address; blockTag: "latest" | "pending" }): Promise<number>;
  sendRawTransaction(args: { serializedTransaction: Hex }): Promise<Hex>;
  getTransactionReceipt(args: { hash: Hex }): Promise<Receipt | null>;
};

export type Receipt = {
  status: "success" | "reverted";
  transactionHash: Hex;
  blockNumber: bigint;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /** OP-stack receipts carry it; Arbitrum's is inside gasUsed. */
  l1Fee?: bigint | null;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
};

export type CostEstimate = {
  gas: bigint;
  /** The signed gas limit: gas × 1.2, capped at the chain's ceiling. */
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  l1Fee: bigint;
  costWei: bigint;
};

export class GasTooHigh extends Error {}

export function costOf(gas: bigint, maxFeePerGas: bigint, l1Fee: bigint): bigint {
  return (gas * GAS_HEADROOM_NUM * maxFeePerGas) / GAS_HEADROOM_DEN + l1Fee;
}

/** Estimate a creation from `from`: throws the node's revert for a call that would fail, GasTooHigh above the ceiling. */
export async function estimateCost(client: RelayerClient, chainId: RelayerChainId, from: Address, to: Address, data: Hex): Promise<CostEstimate> {
  const [gas, fees, l1Fee] = await Promise.all([
    client.estimateGas({ account: from, to, data }),
    client.estimateFeesPerGas(),
    client.l1Fee({ account: from, to, data }),
  ]);
  const limit = (gas * GAS_HEADROOM_NUM) / GAS_HEADROOM_DEN;
  if (gas > GAS_CEILING[chainId]) throw new GasTooHigh(`this creation needs ${gas} gas, above the relayer's ceiling of ${GAS_CEILING[chainId]} on chain ${chainId}`);
  const gasLimit = limit > GAS_CEILING[chainId] ? GAS_CEILING[chainId] : limit;
  return { gas, gasLimit, ...fees, l1Fee, costWei: costOf(gas, fees.maxFeePerGas, l1Fee) };
}

/** USDC base units (6 decimals) for a cost in wei at `ethUsd`, marked up, rounded up to the cent, floored at `minUsdc`. */
export function priceUsdcAtomic(costWei: bigint, ethUsd: number, markup = DEFAULT_MARKUP, minUsdc = DEFAULT_MIN_USDC): bigint {
  if (!(ethUsd > 0) || !Number.isFinite(ethUsd)) throw new Error("no ETH/USD price");
  // Integer math in micro-dollars: ethUsd to 1e-6, markup to 1e-4.
  const ethMicro = BigInt(Math.round(ethUsd * 1e6));
  const markupBp = BigInt(Math.round(markup * 1e4));
  const micro = (costWei * ethMicro * markupBp + 10n ** 22n - 1n) / 10n ** 22n; // wei→ETH (1e18) × bp (1e4)
  const cents = (micro + 9_999n) / 10_000n;
  const atomic = cents * 10_000n;
  const min = BigInt(Math.round(minUsdc * 1e6));
  return atomic < min ? min : atomic;
}

export const usdOf = (atomic: bigint | string) => Number(BigInt(atomic)) / 1e6;

const AGGREGATOR_ABI = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

export type EthUsd = { usd: number; source: "chainlink" | "insight"; updatedAt?: number };

/**
 * ETH/USD on `chainId`: the Chainlink feed when it answered within its heartbeat, else `fallback`
 * (insight's /v2/prices), else throws. A stale feed is not used even when nothing else answers.
 */
export async function ethUsd(client: RelayerClient, chainId: number, nowSec: number, fallback?: () => Promise<number | undefined>): Promise<EthUsd> {
  const feed = ETH_USD_FEED[chainId];
  try {
    if (!feed) throw new Error("no feed");
    const [dec, round] = await Promise.all([
      client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: "decimals" }) as Promise<number>,
      client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: "latestRoundData" }) as Promise<readonly [bigint, bigint, bigint, bigint, bigint]>,
    ]);
    const answer = round[1];
    const updatedAt = Number(round[3]);
    if (answer > 0n && nowSec - updatedAt <= feed.maxAgeSec && updatedAt <= nowSec + 60) {
      return { usd: Number(answer) / 10 ** Number(dec), source: "chainlink", updatedAt };
    }
  } catch {
    // fall back
  }
  const usd = await fallback?.().catch(() => undefined);
  if (usd && usd > 0) return { usd, source: "insight" };
  throw new Error(`no fresh ETH/USD on chain ${chainId}`);
}

/**
 * An error as text safe to show an agent or a public health page: viem's short message when there is one,
 * and never a URL — a node's error text carries the RPC URL, and an RPC URL carries its provider key.
 */
export function errText(e: unknown, max = 200): string {
  const m = (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message ?? String(e);
  return m.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>").slice(0, max);
}
