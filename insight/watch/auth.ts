import type { Address, Hex } from "viem";
import {
  BIND_TYPES,
  UNWATCH_TYPES,
  WATCH_MODES,
  WATCH_SIGNATURE_MAX_AGE_SEC,
  WATCH_TYPES,
  watchDomain,
  type BindMessage,
  type UnwatchMessage,
  type WatchMessage,
  type WatchMode,
} from "@/lib/watch";

/**
 * Who may start or stop a watch (task_232): the manager's owner — `ownerOf(1)` on the manager, which is
 * its own single-token NFT — proved by an EIP-712 signature made now. A contract owner (a Safe) signs
 * through ERC-1271; viem's `verifyTypedData` on a public client checks both kinds (and ERC-6492).
 *
 * The signature proves presence, not history: one older than ten minutes is refused, and so is one not
 * newer than the last the watch accepted (a replay).
 */
export const OWNER_OF_ABI = [
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
] as const;

export type AuthClient = {
  readContract(args: unknown): Promise<unknown>;
  verifyTypedData(args: unknown): Promise<boolean>;
};

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const B32 = /^0x[0-9a-fA-F]{64}$/;
const SIG = /^0x[0-9a-fA-F]+$/;

/** The JSON body's `message`, as the wallet signed it (`issuedAt` arrives as a decimal string or number). */
export function parseWatchMessage(raw: unknown): WatchMessage {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (typeof m.manager !== "string" || !ADDR.test(m.manager)) throw new AuthError("message.manager: an address");
  if (typeof m.strategy !== "string" || !/^think-tank\/[a-z0-9][a-z0-9-]{0,199}$/.test(m.strategy)) throw new AuthError("message.strategy: think-tank/<slug>");
  if (!Array.isArray(m.positions) || m.positions.length < 1 || m.positions.length > 32 || !m.positions.every((x) => typeof x === "string" && B32.test(x))) {
    throw new AuthError("message.positions: 1–32 position salts");
  }
  if (typeof m.mode !== "string" || !WATCH_MODES.includes(m.mode as WatchMode)) throw new AuthError(`message.mode: one of ${WATCH_MODES.join(", ")}`);
  return { manager: m.manager as Address, strategy: m.strategy, positions: m.positions as Hex[], mode: m.mode as WatchMode, issuedAt: issued(m.issuedAt) };
}

/** `Bind`: 0–32 salts; none forgets the binding. */
export function parseBindMessage(raw: unknown): BindMessage {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (typeof m.manager !== "string" || !ADDR.test(m.manager)) throw new AuthError("message.manager: an address");
  if (typeof m.strategy !== "string" || !/^think-tank\/[a-z0-9][a-z0-9-]{0,199}$/.test(m.strategy)) throw new AuthError("message.strategy: think-tank/<slug>");
  if (!Array.isArray(m.positions) || m.positions.length > 32 || !m.positions.every((x) => typeof x === "string" && B32.test(x))) {
    throw new AuthError("message.positions: 0–32 position salts");
  }
  return { manager: m.manager as Address, strategy: m.strategy, positions: m.positions as Hex[], issuedAt: issued(m.issuedAt) };
}

export function parseUnwatchMessage(raw: unknown): UnwatchMessage {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (typeof m.manager !== "string" || !ADDR.test(m.manager)) throw new AuthError("message.manager: an address");
  if (typeof m.strategy !== "string") throw new AuthError("message.strategy: think-tank/<slug>");
  return { manager: m.manager as Address, strategy: m.strategy, issuedAt: issued(m.issuedAt) };
}

function issued(v: unknown): bigint {
  if ((typeof v !== "string" || !/^\d{1,12}$/.test(v)) && (typeof v !== "number" || !Number.isSafeInteger(v))) throw new AuthError("message.issuedAt: unix seconds");
  return BigInt(v as string | number);
}

export function checkFresh(issuedAt: bigint, now: number, lastAccepted = 0) {
  const t = Number(issuedAt);
  if (Math.abs(now - t) > WATCH_SIGNATURE_MAX_AGE_SEC) throw new AuthError("The signature is too old (or the clock is off): sign again");
  if (t <= lastAccepted) throw new AuthError("This signature was already used: sign again");
}

export async function ownerOf(client: Pick<AuthClient, "readContract">, manager: Address): Promise<Address> {
  try {
    return ((await client.readContract({ address: manager, abi: OWNER_OF_ABI, functionName: "ownerOf", args: [1n] })) as Address).toLowerCase() as Address;
  } catch {
    throw new AuthError("Not a manager on this chain (ownerOf failed)", 404);
  }
}

/** The owner, if `signature` is theirs over `message`; otherwise an AuthError. */
export async function verifyOwner(
  client: AuthClient,
  chainId: number,
  kind: "Watch" | "Unwatch" | "Bind",
  message: WatchMessage | UnwatchMessage | BindMessage,
  signature: unknown,
): Promise<Address> {
  if (typeof signature !== "string" || !SIG.test(signature)) throw new AuthError("signature: hex");
  const owner = await ownerOf(client, message.manager);
  let ok = false;
  try {
    ok = await client.verifyTypedData({
      address: owner,
      domain: watchDomain(chainId),
      types: kind === "Watch" ? WATCH_TYPES : kind === "Bind" ? BIND_TYPES : UNWATCH_TYPES,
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
