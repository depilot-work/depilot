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
  pools: readonly PoolConfig[];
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
