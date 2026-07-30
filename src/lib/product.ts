import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";

// The two LP-manager products share one BaseLPManager base. Their on-chain ORACLE_TYPE tag (emitted
// via EnvelopV2Deployment at create and readable as ORACLE_TYPE()) discriminates them; symbol() is a
// secondary signal (eStableLP / eVolLP).
export type Product = "stable" | "volatile";

export const ORACLE_TYPE = { stable: 3000n, volatile: 3001n } as const;

/**
 * `undefined` for a tag this build does not know — never a guess.
 *
 * This used to fall through to `"stable"` for anything that was not 3001, which was safe only while
 * exactly two products existed. It no longer does: `OpenVolatileLPManager` ships as 3002 (uniswap-
 * smart-wallet task_043), and reporting it as stable would render it with the Stable UI *and* pick the
 * Stable ABI — so `allocate` would be encoded against the wrong tuple. A manager we cannot identify has
 * to be dropped, not approximated.
 *
 * Callers already handle `undefined` correctly: `DiscoveredManager.product` is optional, so
 * `data/managers.ts` falls through its `if (m.product)` shortcut to the on-chain ORACLE_TYPE allowlist
 * and filters the row out, and `hooks/useProduct.ts` is already typed `Product | undefined`.
 */
export function productFromOracleType(n: bigint | number): Product | undefined {
  const t = BigInt(n);
  if (t === ORACLE_TYPE.volatile) return "volatile";
  if (t === ORACLE_TYPE.stable) return "stable";
  return undefined;
}

// Product-specific ABI. Base selectors (setOperator/setPositionDescriptor/withdrawTo/setPriceOracle)
// exist on both; the product ABI is required for the divergent ops (allocate / recenter / claimFees /
// initialize) and for correct tuple encoding.
export function abiForProduct(p: Product) {
  return p === "volatile" ? VolatileLPManagerAbi : StableLPManagerAbi;
}
