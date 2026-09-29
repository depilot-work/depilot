import type { Address, Hex } from "viem";

// Mirrors of the on-chain structs the frontend consumes (UniLens / StableLPManager).
// Currency is a value-type over address on-chain; address(0) == native ETH.

export type PoolKey = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
};

export type PoolConfig = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
};

// Last line of defence before ABI encoding. Every numeric field here lands in an int24/uint24, and
// viem encodes those via BigInt(): a NaN or a fractional value throws
// `RangeError: The number NaN cannot be converted to a BigInt` from inside a render, which takes the
// whole page down through the root error boundary. Bad values do reach this point in practice —
// discovery sources can hand back an unresolved tickSpacing, and hand-typed fields pass through
// intermediate states like "-" — so callers must refuse to encode rather than trust the input.
export function isValidPoolKey(k: PoolKey): boolean {
  return Number.isInteger(k.fee) && k.fee >= 0 && Number.isInteger(k.tickSpacing) && k.tickSpacing > 0;
}

export function isValidPoolConfig(p: PoolConfig): boolean {
  if (!isValidPoolKey(p.key)) return false;
  if (!Number.isInteger(p.tickLower) || !Number.isInteger(p.tickUpper)) return false;
  if (p.tickLower >= p.tickUpper) return false;
  // The pool only accepts ticks on its spacing grid; an unaligned range reverts on-chain.
  return p.tickLower % p.key.tickSpacing === 0 && p.tickUpper % p.key.tickSpacing === 0;
}

// UniLens.PositionView
export type PositionView = {
  salt: Hex;
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  openedAt: bigint;
  sqrtPriceX96: bigint;
  amount0: bigint;
  amount1: bigint;
  fees0: bigint;
  fees1: bigint;
};

// An unmanaged stablecoin sitting idle on the manager — a token the user sent in that is NOT part of
// any configured pool (so it is absent from `managedStables`). Surfaced so it stays visible and
// recoverable via the idle-withdraw escape hatch, but kept out of deposit/allocate (it funds no pool).
export type IdleToken = { token: Address; balance: bigint };

// UniLens.StableInfo — a token (managed or unmanaged extra) with metadata + the manager's idle balance.
export type StableInfo = { currency: Address; decimals: number; symbol: string; idle: bigint };
// UniLens.PoolInfo — a configured pool with its live price + total liquidity.
export type PoolInfo = { key: PoolKey; sqrtPriceX96: bigint; liquidity: bigint };

// A pool as a *manager* exposes it.
//
// The range the manager holds its position at is deliberately OPTIONAL. A pool has no range of its
// own — a range belongs to a position — and the one a stable manager uses is a product policy fixed at
// init. It IS readable (`StableLPManager.rangeOf`, and `UniLens.stableRanges` for every pool at once —
// the MCP server reads it, the dApp does not yet; task_143), but a source that has not read it must
// leave it unset. Never substitute a placeholder: comparing a live tick against a fabricated 0/0 range
// is exactly what made Allocate reject every healthy pool (task_023).
//
// `sqrtPriceX96`/`liquidity` are carried straight from UniLens.PoolInfo — the same read that
// produced the pool list already knows the price, so it serves as the fallback for chains where
// StateView is absent (or while its multicall is in flight).
export type ManagerPool = {
  key: PoolKey;
  tickLower?: number;
  tickUpper?: number;
  sqrtPriceX96?: bigint;
  liquidity?: bigint;
};
// UniLens.ManagerConfig — the rich single-call read (owner/fee/treasury + product + descriptor/oracle +
// name + managed/extra stables with metadata/idle + configured pools with live price).
export type ManagerConfig = {
  owner: Address;
  protocolFeeBps: number;
  treasury: Address;
  oracleType: bigint; // 3000 stable / 3001 volatile
  positionDescriptor: Address;
  priceOracle: Address;
  name: string;
  managed: readonly StableInfo[];
  extra: readonly StableInfo[];
  pools: readonly PoolInfo[];
};

// UniLens.ManagerView — reconstructed from direct manager reads (see useManagerInfo), plus `idleExtra`.
export type ManagerView = {
  owner: Address;
  protocolFeeBps: number;
  treasury: Address;
  managedStables: readonly Address[];
  idleBalances: readonly bigint[];
  pools: readonly ManagerPool[];
  idleExtra: readonly IdleToken[]; // unmanaged stablecoins with a non-zero idle balance
};

export type TokenMeta = {
  address: Address;
  symbol: string;
  decimals: number;
  isNative: boolean;
};

export const NATIVE_ADDRESS: Address = "0x0000000000000000000000000000000000000000";

export function isNative(addr: Address): boolean {
  return addr.toLowerCase() === NATIVE_ADDRESS;
}
