import { stringToHex, type Hex } from "viem";

// Manager NFT name <-> bytes32. The on-chain StableLPManager packs the name into a single bytes32
// (InitParams.name) and reads it back by trimming trailing zero bytes; bytes32(0) ⇒ the contract's
// default name. We cap at 31 bytes so a zero terminator always remains (and stringToHex(size:32)
// never overflows).
export const MAX_NAME_BYTES = 31;

const ZERO_BYTES32: Hex = `0x${"00".repeat(32)}`;

// UTF-8 byte length of the trimmed name (validation: must be <= MAX_NAME_BYTES).
export function nameByteLength(s: string): number {
  return new TextEncoder().encode(s.trim()).length;
}

// Encode the manager name to bytes32 for InitParams.name. Blank/whitespace ⇒ bytes32(0) so the
// contract applies its default name. Right-pads to 32 bytes.
export function encodeManagerName(s: string): Hex {
  const trimmed = s.trim();
  if (trimmed.length === 0) return ZERO_BYTES32;
  return stringToHex(trimmed, { size: 32 });
}
