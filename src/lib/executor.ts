import type { Address, Hex } from "viem";

/**
 * The cloud executor's typed data (task_273). Shared by the relayer (verifies), insight (prepares) and
 * the app (signs). Signed by the manager's owner (`ownerOf(1)`; a contract owner through ERC-1271).
 *
 * `Mandate` — "run this manager on this strategy, within these limits, until `expiresAt`". It names the
 * strategy's sha256 so a strategy edited after signing is not run under the old signature. `Revoke` stops
 * it. Both carry `issuedAt`: a signature older than ten minutes is refused, and so is one not newer than
 * the last the executor accepted for the manager (a replay).
 */
export const executorDomain = (chainId: number) => ({ name: "Envelop Executor", version: "1", chainId }) as const;

export const MANDATE_TYPES = {
  Mandate: [
    { name: "manager", type: "address" },
    { name: "strategy", type: "string" },
    { name: "strategySha256", type: "bytes32" },
    { name: "maxOpsPerDay", type: "uint32" },
    { name: "maxUsdcPerDay", type: "uint64" },
    { name: "expiresAt", type: "uint64" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export const REVOKE_TYPES = {
  Revoke: [
    { name: "manager", type: "address" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export type MandateMessage = {
  manager: Address;
  /** `envelop/follow-price`, `envelop/compound` or `think-tank/<slug>`. */
  strategy: string;
  strategySha256: Hex;
  maxOpsPerDay: number;
  /** USDC atomic units (6 decimals) the executor may charge this manager per rolling day. */
  maxUsdcPerDay: bigint;
  expiresAt: bigint;
  issuedAt: bigint;
};

export type RevokeMessage = { manager: Address; issuedAt: bigint };

export const EXECUTOR_SIGNATURE_MAX_AGE_SEC = 600;
/** A mandate may run at most a year; the owner signs again after that. */
export const MANDATE_MAX_DAYS = 366;
export const MANDATE_MAX_OPS_PER_DAY = 48;
