// One table of every error a manager write can revert with, shared by the dApp's preflight
// (src/hooks/usePreflight.ts) and the MCP server's simulation (mcp/write.ts). No "use client": the MCP
// bundle inlines this file.
//
// Why a table of its own and not the manager ABI: a manager call reverts with more than the manager
// declares. The generated ABI (scripts/sync-abi.mjs) carries what the contract's own source lists, but
// an operator's add reverts from inside the oracle, a range check from the PositionMath library and a
// swap from Uniswap v4's Pool library — and against the bare manager ABI viem decodes none of those,
// handing back `errorName: undefined` and a friendly "Something went wrong" exactly where the copy has
// to say "never retry" (audit 2026-09, U1).

import { decodeErrorResult, type Abi, type Hex } from "viem";
import { ChainlinkPriceOracleAbi, StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";

// Errors that reach a manager call from code whose ABI we do not sync.
const LIBRARY_ERRORS: Abi = [
  // PositionMath.requireValidTickRange (uniswap-smart-wallet/src/lib/PositionMath.sol). Libraries are
  // inlined into the manager's bytecode, but their errors are missing from its generated ABI.
  { type: "error", name: "TickNotMultipleOfSpacing", inputs: [{ type: "int24" }, { type: "int24" }] },
  { type: "error", name: "InvalidTickRange", inputs: [{ type: "int24" }, { type: "int24" }] },
  { type: "error", name: "TickOutOfRange", inputs: [{ type: "int24" }] },
  // Uniswap v4 (v4-core Pool.sol / IPoolManager.sol): a pre-swap whose price limit the pool has already
  // passed, and an unlock that leaves a delta unsettled.
  { type: "error", name: "PriceLimitAlreadyExceeded", inputs: [{ type: "uint160" }, { type: "uint160" }] },
  { type: "error", name: "CurrencyNotSettled", inputs: [] },
  // v2.1 managers (still live, not upgradeable) ran executeEncodedTxBatch through OpenZeppelin's
  // Address; v2.2 dropped it (task_056), so these left the synced ABI but not the chain.
  { type: "error", name: "AddressEmptyCode", inputs: [{ type: "address" }] },
  { type: "error", name: "FailedCall", inputs: [] },
  { type: "error", name: "InsufficientBalance", inputs: [{ type: "uint256" }, { type: "uint256" }] },
];

function errorsOnly(...abis: readonly Abi[]): Abi {
  const seen = new Set<string>();
  const out: Abi[number][] = [];
  for (const item of abis.flat()) {
    if (item.type !== "error") continue;
    // Stable's errors are a subset of Volatile's; a signature listed twice would decode the same anyway,
    // but a table with duplicates reads like two different errors.
    const key = `${item.name}(${item.inputs.map((i) => i.type).join(",")})`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Every custom error a manager write can surface: both managers, the oracle, PositionMath, v4 core. */
export const REVERT_ABI: Abi = errorsOnly(
  StableLPManagerAbi as Abi,
  VolatileLPManagerAbi as Abi,
  ChainlinkPriceOracleAbi as Abi,
  LIBRARY_ERRORS,
);

export interface DecodedRevert {
  /** The custom error's name — never `Error` or `Panic`, whose meaning lives in `reason`. */
  errorName?: string;
  /** The first four bytes of the revert data, kept even when nothing here can name them. */
  selector?: Hex;
  /** `Error(string)`'s message, or the panic's description. */
  reason?: string;
}

const PANIC: Record<number, string> = {
  0x01: "assertion failed",
  0x11: "arithmetic overflow or underflow",
  0x12: "division or modulo by zero",
  0x21: "invalid enum value",
  0x32: "array index out of bounds",
  0x41: "out of memory",
  0x51: "call to an uninitialised function",
};

/** Name raw revert data against `REVERT_ABI`. Empty data (`0x`, a bare `revert()`) decodes to nothing. */
export function decodeRevertData(data: Hex | undefined): DecodedRevert {
  if (!data || data.length < 10) return {};
  const selector = data.slice(0, 10).toLowerCase() as Hex;
  try {
    const { errorName, args } = decodeErrorResult({ abi: REVERT_ABI, data });
    if (errorName === "Error") return { selector, reason: String(args?.[0] ?? "") };
    if (errorName === "Panic") {
      const code = Number(args?.[0]);
      return { selector, reason: `Panic(0x${code.toString(16)}): ${PANIC[code] ?? "unknown panic"}` };
    }
    return { errorName, selector };
  } catch {
    return { selector };
  }
}
