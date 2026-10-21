import { encodeFunctionData, type Address, type Hex } from "viem";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { MAX_POOLS } from "@/lib/data/pools";
import { MAX_NAME_BYTES, encodeManagerName, nameByteLength } from "@/lib/name";
import type { Product } from "@/lib/product";
import { isValidPoolConfig, isValidPoolKey, type PoolConfig } from "@/lib/types";

// The one place a manager's `initialize` calldata is built. It used to exist three times — inline in
// CreateManagerModal and once per product hook — and the copies had already drifted apart in what
// they refused to encode. That matters more than ordinary duplication: the factory's CREATE2 salt is
// keccak256(initData), so the bytes are the manager's address. Two encoders means two addresses.
//
// Both products take the same PoolConfig[]; Volatile simply ignores the ranges (they are chosen per
// allocate call, not at creation). Keeping one input shape is what lets the caller carry ranges
// unconditionally, and turns "Volatile ignores ranges" into a tested property rather than a
// consequence of which memo the caller happened to read.

const ZERO: Address = "0x0000000000000000000000000000000000000000";

export type CreateInput = {
  product: Product;
  owner?: Address;
  /** Raw user string. Encoded to bytes32 here; blank/whitespace ⇒ bytes32(0) ⇒ the contract default. */
  name: string;
  /** The chain's NFT descriptor. Undefined ⇒ address(0). */
  descriptor?: Address;
  /**
   * The chain's operator price oracle, wired at `initialize` since v2.2 (task_057). Required: unlike the
   * descriptor there is no harmless default — address(0) creates a manager whose operators can do
   * nothing until the owner connects one, and a typo'd address would be an unguarded one. A chain
   * without a deployed oracle cannot create managers here.
   */
  oracle?: Address;
  pools: PoolConfig[];
};

/** Can every pool be ABI-encoded for this product? Volatile only needs the key to be valid. */
export function poolsEncodable(product: Product, pools: PoolConfig[]): boolean {
  return product === "stable" ? pools.every(isValidPoolConfig) : pools.every((p) => isValidPoolKey(p.key));
}

/**
 * `undefined` whenever the input cannot (or must not) be encoded — no owner, no oracle, no pools, more pools
 * than the contract accepts, a name that overflows bytes32, or a pool carrying numbers that would
 * throw out of viem's int24 encoder. Callers render "…" for the predicted address and keep the
 * submit button disabled; nothing here is allowed to throw, because it runs during render.
 */
export function buildInitData({ product, owner, name, descriptor, oracle, pools }: CreateInput): Hex | undefined {
  if (!owner || !oracle || oracle === ZERO) return undefined;
  if (pools.length === 0 || pools.length > MAX_POOLS) return undefined;
  if (nameByteLength(name) > MAX_NAME_BYTES) return undefined;
  if (!poolsEncodable(product, pools)) return undefined;

  const args = { owner, name: encodeManagerName(name), descriptor: descriptor ?? ZERO, oracle };
  return product === "stable"
    ? encodeFunctionData({ abi: StableLPManagerAbi, functionName: "initialize", args: [{ ...args, pools }] })
    : encodeFunctionData({
        abi: VolatileLPManagerAbi,
        functionName: "initialize",
        args: [{ ...args, pools: pools.map((p) => p.key) }],
      });
}

/** The `/app?create=…` contract. Anything else is not a product — including a near miss like "Stable". */
export function parseCreateProduct(raw: string | null | undefined): Product | undefined {
  return raw === "stable" || raw === "volatile" ? raw : undefined;
}
