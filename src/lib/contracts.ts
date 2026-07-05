import type { Address } from "viem";
import deployments from "@config/deployments.json";
import { StableLPManagerAbi, StableLPFactoryAbi, UniLensAbi, FeeRedeemerAbi } from "@abi/index";

export const abis = {
  manager: StableLPManagerAbi,
  factory: StableLPFactoryAbi,
  lens: UniLensAbi,
  feeRedeemer: FeeRedeemerAbi,
} as const;

type DeploymentEntry = {
  name?: string;
  factory?: string;
  impl?: string; // StableLPManager implementation (holds immutable PROTOCOL_TREASURY / PROTOCOL_FEE_BPS)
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

export function factoryFromBlock(chainId: number): bigint | undefined {
  const fb = entry(chainId)?.fromBlock;
  return fb !== undefined ? BigInt(fb) : undefined;
}
