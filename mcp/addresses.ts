import type { Address } from "viem";
import { deploymentAddresses, factoryFromBlock, isChainDeployed } from "@/lib/contracts";
import type { ChainConfig } from "./config.js";

// Infrastructure addresses per chain. These are NOT secrets and not user-specific, so they are baked
// into the published bundle straight from config/deployments.json — the user never has to type a lens
// or StateView address. A per-chain `addresses` override in the config covers the one case the build
// cannot know about: a chain (or redeploy) newer than the installed version.
export type ChainAddresses = {
  /** UniLens — required for every read (positions, manager config). */
  lens?: Address;
  /** Uniswap v4 StateView — without it there is no live pool price, so no sizing. */
  stateView?: Address;
  /** Where to start scanning OperatorSet logs (factory deploy block). 0 works but is slow. */
  fromBlock: bigint;
  /** Manager implementations, used to tell a stable proxy from a volatile one during setup. */
  impl?: Address;
  volatileImpl?: Address;
};

export function resolveAddresses(chain: ChainConfig): ChainAddresses {
  const baked = isChainDeployed(chain.chainId) ? deploymentAddresses(chain.chainId) : undefined;
  const override = chain.addresses;

  const lens = override?.lens ?? baked?.lens;
  if (!lens) {
    throw new Error(
      `Chain ${chain.chainId} has no UniLens address: this build does not know it and the config has no ` +
        `chains.${chain.chainId}.addresses.lens override.`,
    );
  }

  return {
    lens,
    stateView: override?.stateView ?? baked?.stateView,
    // 0 still works for a log scan, just slowly — the baked factory block is what keeps it cheap.
    fromBlock:
      override?.fromBlock !== undefined ? BigInt(override.fromBlock) : (factoryFromBlock(chain.chainId) ?? 0n),
    impl: baked?.impl,
    volatileImpl: baked?.volatileImpl,
  };
}
