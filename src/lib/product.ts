import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";

// The two LP-manager products share one BaseLPManager base. Their on-chain ORACLE_TYPE tag (emitted
// via EnvelopV2Deployment at create and readable as ORACLE_TYPE()) discriminates them; symbol() is a
// secondary signal (eStableLP / eVolLP).
export type Product = "stable" | "volatile";

export const ORACLE_TYPE = { stable: 3000n, volatile: 3001n } as const;

export function productFromOracleType(n: bigint | number): Product {
  return BigInt(n) === ORACLE_TYPE.volatile ? "volatile" : "stable";
}

// Product-specific ABI. Base selectors (setOperator/setPositionDescriptor/withdrawTo/setPriceOracle)
// exist on both; the product ABI is required for the divergent ops (allocate / recenter / claimFees /
// initialize) and for correct tuple encoding.
export function abiForProduct(p: Product) {
  return p === "volatile" ? VolatileLPManagerAbi : StableLPManagerAbi;
}
