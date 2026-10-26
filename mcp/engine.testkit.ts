import { vi } from "vitest";
import type { Address, Hex } from "viem";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import type { InsightClient } from "./engine.observe.js";
import type { McpConfig } from "./config.js";
import type { Runtime } from "./runtime.js";

// A fake chain and a fake insight for the engine's tests (engine.run.test.ts, engine.tools.test.ts):
// one Volatile manager on Arbitrum with one WETH/USDC position, out of range unless `tick` says not.

export const H = 3_600_000;
export const NOW = 1_800_000_000_000;
export const MANAGER = "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8" as Address;
export const WETH = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1" as Address;
export const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
export const SALT = `0x${"aa".repeat(32)}` as Hex;
export const TX = `0x${"cd".repeat(32)}` as Hex;
export const key = { currency0: WETH, currency1: USDC, fee: 3000, tickSpacing: 60, hooks: "0x0000000000000000000000000000000000000000" as Address };

export const mcp = {
  configPath: "/x/mcp.json",
  policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true },
  intentTtlBlocks: 200,
  chains: { 42161: { chainId: 42161, execute: true, managers: [{ address: MANAGER, type: "volatile" }], policy: {}, intentTtlBlocks: 200 } },
} as unknown as McpConfig;

export const notFound = (name: "TransactionNotFoundError" | "TransactionReceiptNotFoundError") => Object.assign(new Error(name), { name });

export function world(
  opts: {
    tick?: number;
    execute?: () => Promise<unknown>;
    authorized?: boolean;
    /** The oracle read (task_212: make it throw). */
    oracleReference?: () => Promise<unknown>;
    /** The node's view of a sent transaction (task_211). Default: not found. */
    getTransactionReceipt?: () => Promise<unknown>;
    getTransaction?: () => Promise<unknown>;
  } = {},
) {
  const execute = vi.fn(opts.execute ?? (async () => ({ txHash: TX, status: "success", gasUsed: 400_000n })));
  const proposeRecenter = vi.fn(async () => ({ intentId: "0x01" as Hex }));
  const rt = {
    chain: { chainId: 42161, execute: true, managers: [{ address: MANAGER, type: "volatile" }], policy: { defaultSlippageBps: 50 } },
    authStatus: [{ manager: MANAGER, authorized: opts.authorized ?? true }],
    clients: {
      publicClient: {
        getGasPrice: async () => 10_000_000n,
        readContract: async ({ address }: { address: string }) => (address === USDC ? 6 : 18),
        getTransactionReceipt: vi.fn(opts.getTransactionReceipt ?? (async () => Promise.reject(notFound("TransactionReceiptNotFoundError")))),
        getTransaction: vi.fn(opts.getTransaction ?? (async () => Promise.reject(notFound("TransactionNotFoundError")))),
      },
    },
    reader: {
      portfolio: async () => [
        {
          salt: SALT,
          key,
          tickLower: -600,
          tickUpper: 600,
          liquidity: 1n,
          openedAt: BigInt(NOW / 1000 - 10 * 86_400),
          sqrtPriceX96: getSqrtRatioAtTick(opts.tick ?? 1000),
          amount0: 10_000_000_000_000_000n,
          amount1: 40_000_000n,
          fees0: 0n,
          fees1: 2_000_000n,
        },
      ],
      managerConfig: async () => ({ managed: [], extra: [] }),
      oracleReference: opts.oracleReference ?? (async () => ({ tick: opts.tick ?? 1000, tickExact: opts.tick ?? 1000, maxMidOffsetBps: 10, missing: [], stale: [] })),
    },
    writer: { proposeRecenter, execute },
  };
  const runtime = { get: async () => rt } as unknown as Runtime;
  const insight = {
    prices: async () => ({ prices: { [WETH]: 4000, [USDC]: 1, "0x0000000000000000000000000000000000000000": 4000 }, gas: { gwei: 0.01, opsUsd: { recenter: 0.03, allocate: 0.02, reinvest: 0.015 } } }),
    history: async () => ({ positions: [{ salt: SALT, openedAt: NOW / 1000 - 10 * 86_400, lifetimeFees0: "0", lifetimeFees1: "0" }] }),
    pools: async () => ({ ranked: [] }),
  } as unknown as InsightClient;
  return { rt, runtime, insight, execute, proposeRecenter };
}

