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

// UniLens.ManagerView
export type ManagerView = {
  owner: Address;
  protocolFeeBps: number;
  treasury: Address;
  managedStables: readonly Address[];
  idleBalances: readonly bigint[];
  pools: readonly PoolConfig[];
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
