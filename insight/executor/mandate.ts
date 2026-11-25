import type { Address, Hex } from "viem";
import { EXECUTOR_SIGNATURE_MAX_AGE_SEC, MANDATE_MAX_DAYS, MANDATE_MAX_OPS_PER_DAY, MANDATE_TYPES, REVOKE_TYPES, executorDomain, type MandateMessage, type RevokeMessage } from "@/lib/executor";
import { AuthError, ownerOf } from "../watch/auth.js";

/** Parsing and verifying the owner's Mandate / Revoke (task_273). Same rules as the Watcher's signatures. */

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const B32 = /^0x[0-9a-fA-F]{64}$/;
const SIG = /^0x[0-9a-fA-F]+$/;
export const STRATEGY_REF = /^(envelop\/[a-z0-9-]{1,64}|think-tank\/[a-z0-9][a-z0-9-]{0,199})$/;

function uint(v: unknown, what: string, max: bigint): bigint {
  if ((typeof v !== "string" || !/^\d{1,20}$/.test(v)) && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)) throw new AuthError(`message.${what}: a non-negative integer`);
  const b = BigInt(v as string | number);
  if (b > max) throw new AuthError(`message.${what}: at most ${max}`);
  return b;
}

export function parseMandate(raw: unknown, nowSec: number): MandateMessage {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (typeof m.manager !== "string" || !ADDR.test(m.manager)) throw new AuthError("message.manager: an address");
  if (typeof m.strategy !== "string" || !STRATEGY_REF.test(m.strategy)) throw new AuthError("message.strategy: envelop/<id> or think-tank/<slug>");
  if (typeof m.strategySha256 !== "string" || !B32.test(m.strategySha256)) throw new AuthError("message.strategySha256: 0x + 64 hex");
  const ops = Number(uint(m.maxOpsPerDay, "maxOpsPerDay", BigInt(MANDATE_MAX_OPS_PER_DAY)));
  if (ops < 1) throw new AuthError("message.maxOpsPerDay: at least 1");
  const usdc = uint(m.maxUsdcPerDay, "maxUsdcPerDay", 1_000_000_000n);
  if (usdc < 1n) throw new AuthError("message.maxUsdcPerDay: at least 1 (USDC atomic units)");
  const expiresAt = uint(m.expiresAt, "expiresAt", 2n ** 40n);
  if (Number(expiresAt) <= nowSec) throw new AuthError("message.expiresAt: in the future");
  if (Number(expiresAt) > nowSec + MANDATE_MAX_DAYS * 86_400) throw new AuthError(`message.expiresAt: at most ${MANDATE_MAX_DAYS} days ahead`);
  return {
    manager: m.manager as Address,
    strategy: m.strategy,
    strategySha256: m.strategySha256.toLowerCase() as Hex,
    maxOpsPerDay: ops,
    maxUsdcPerDay: usdc,
    expiresAt,
    issuedAt: uint(m.issuedAt, "issuedAt", 2n ** 40n),
  };
}

export function parseRevoke(raw: unknown): RevokeMessage {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (typeof m.manager !== "string" || !ADDR.test(m.manager)) throw new AuthError("message.manager: an address");
  return { manager: m.manager as Address, issuedAt: uint(m.issuedAt, "issuedAt", 2n ** 40n) };
}

export function checkFreshExec(issuedAt: bigint, nowSec: number, lastAccepted = 0) {
  const t = Number(issuedAt);
  if (Math.abs(nowSec - t) > EXECUTOR_SIGNATURE_MAX_AGE_SEC) throw new AuthError("The signature is too old (or the clock is off): sign again");
  if (t <= lastAccepted) throw new AuthError("This signature was already used: sign again");
}

export type VerifyClient = {
  readContract(args: unknown): Promise<unknown>;
  verifyTypedData(args: unknown): Promise<boolean>;
};

/** The owner, if `signature` is `ownerOf(1)`'s over the message; otherwise an AuthError. */
export async function verifyExecutorOwner(client: VerifyClient, chainId: number, kind: "Mandate" | "Revoke", message: MandateMessage | RevokeMessage, signature: unknown): Promise<Address> {
  if (typeof signature !== "string" || !SIG.test(signature)) throw new AuthError("signature: hex");
  const owner = await ownerOf(client, message.manager);
  let ok = false;
  try {
    ok = await client.verifyTypedData({
      address: owner,
      domain: executorDomain(chainId),
      types: kind === "Mandate" ? MANDATE_TYPES : REVOKE_TYPES,
      primaryType: kind,
      message,
      signature,
    });
  } catch {
    ok = false;
  }
  if (!ok) throw new AuthError("The signature is not the manager owner's", 403);
  return owner;
}
