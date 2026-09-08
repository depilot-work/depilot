import type { Address } from "viem";
import deployments from "@config/deployments.json";
import {
  StableLPManagerAbi,
  VolatileLPManagerAbi,
  LPManagerFactoryAbi,
  ChainlinkPriceOracleAbi,
  UniLensAbi,
  FeeRedeemerAbi,
} from "@abi/index";

export const abis = {
  manager: StableLPManagerAbi, // new-stack StableLPManager
  volatileManager: VolatileLPManagerAbi,
  factory: LPManagerFactoryAbi, // universal LPManagerFactory
  oracle: ChainlinkPriceOracleAbi,
  lens: UniLensAbi,
  feeRedeemer: FeeRedeemerAbi,
} as const;

type DeploymentEntry = {
  name?: string;
  factory?: string; // universal LPManagerFactory
  impl?: string; // StableLPManager implementation
  volatileImpl?: string; // VolatileLPManager implementation
  pastImpls?: string[]; // StableLPManager implementations retired by later deploys, newest first
  pastVolatileImpls?: string[]; // same, for VolatileLPManager
  oracle?: string; // ChainlinkPriceOracle (operator-swap guard)
  lens?: string;
  feeRedeemer?: string;
  descriptor?: string;
  poolManager?: string;
  stateView?: string; // Uniswap v4-periphery StateView (for pool slot0 reads)
  fromBlock?: number; // factory deploy block — start for getLogs discovery
};

const ZERO = "0x0000000000000000000000000000000000000000";

function entry(chainId: number): DeploymentEntry | undefined {
  return (deployments as Record<string, DeploymentEntry>)[String(chainId)];
}

function addr(v: string | undefined): Address | undefined {
  return v && v !== ZERO ? (v as Address) : undefined;
}

export function deploymentAddresses(chainId: number) {
  const e = entry(chainId);
  return {
    factory: addr(e?.factory),
    impl: addr(e?.impl),
    volatileImpl: addr(e?.volatileImpl),
    oracle: addr(e?.oracle),
    lens: addr(e?.lens),
    feeRedeemer: addr(e?.feeRedeemer),
    descriptor: addr(e?.descriptor),
    poolManager: addr(e?.poolManager),
    stateView: addr(e?.stateView),
  };
}

// A chain is "deployed" (UI-usable) once the factory + lens are present.
export function isChainDeployed(chainId: number): boolean {
  const a = deploymentAddresses(chainId);
  return !!a.factory && !!a.lens;
}

// A chain can host Volatile managers once its VolatileLPManager impl is deployed.
export function isVolatileCapable(chainId: number): boolean {
  const a = deploymentAddresses(chainId);
  return !!a.factory && !!a.lens && !!a.volatileImpl;
}

// A chain has a deployed operator-swap price oracle to wire into managers.
export function isOracleConfigured(chainId: number): boolean {
  return !!deploymentAddresses(chainId).oracle;
}

// Every implementation a manager on this chain may point at: the current one first, then the ones
// earlier deploys retired. Managers are EIP-1167 clones and are never migrated, so a manager created
// before the latest deploy still points at the implementation it was born with — anything that
// recognises a manager by its implementation has to accept the whole list, not just the newest entry.
export function knownImpls(chainId: number): { stable: Address[]; volatile: Address[] } {
  const e = entry(chainId);
  const list = (current: string | undefined, past: string[] | undefined) =>
    [current, ...(past ?? [])].map(addr).filter((a): a is Address => !!a);
  return { stable: list(e?.impl, e?.pastImpls), volatile: list(e?.volatileImpl, e?.pastVolatileImpls) };
}

export function factoryFromBlock(chainId: number): bigint | undefined {
  const fb = entry(chainId)?.fromBlock;
  return fb !== undefined ? BigInt(fb) : undefined;
}
