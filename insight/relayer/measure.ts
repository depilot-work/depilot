/**
 * Gas of `createManagerNondeterministic` per relayer chain (task_249, stage 2) — the numbers behind
 * `GAS_CEILING` and `TYPICAL_GAS` in relayer/chains.ts. Not bundled; run by hand when a new
 * implementation is deployed:
 *
 *   BASE_RPC_URL=… ARBITRUM_RPC_URL=… UNICHAIN_RPC_URL=… npx tsx --tsconfig insight/tsconfig.json insight/relayer/measure.ts
 *
 * Without the variables it uses the chains' public RPCs. Pools need not exist in the PoolManager —
 * `initialize` stores keys and the union of their currencies and never reads pool state — so the sets
 * are built from the chain's oracle-wired tokens (pairs × fee tiers), and an adversarial set of 32 pools
 * over 64 distinct currencies bounds what an arbitrary `product + pools` request can cost.
 */
import { createPublicClient, encodeFunctionData, formatEther, formatGwei, getAddress, http, keccak256, toHex, type Address } from "viem";
import { estimateL1Fee, estimateOperatorFee } from "viem/op-stack";
import { LPManagerFactoryAbi } from "@abi/index";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { buildInitData } from "@/lib/create/initData";
import type { PoolConfig } from "@/lib/types";
import { GAS_PRICE_ORACLE, OP_STACK, RELAYER_CHAINS, TOKENS_FOR_MEASURE } from "./chains.js";

const PUBLIC_RPC: Record<number, string> = { 8453: "https://mainnet.base.org", 42161: "https://arb1.arbitrum.io/rpc", 130: "https://mainnet.unichain.org" };
const FROM: Address = "0x1111111111111111111111111111111111111111";
const OWNER: Address = "0x2222222222222222222222222222222222222222";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const TIERS = [
  [100, 1],
  [500, 10],
  [3000, 60],
  [10000, 200],
  [50, 1],
  [250, 5],
] as const;

function realistic(chainId: (typeof RELAYER_CHAINS)[number], n: number): PoolConfig[] {
  const toks = [...new Set(TOKENS_FOR_MEASURE[chainId].map((t) => t.toLowerCase()))].map((t) => getAddress(t)).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const out: PoolConfig[] = [];
  for (const [fee, ts] of TIERS)
    for (let i = 0; i < toks.length; i++)
      for (let j = i + 1; j < toks.length; j++) {
        if (out.length >= n) return out;
        out.push({ key: { currency0: toks[i], currency1: toks[j], fee, tickSpacing: ts, hooks: ZERO }, tickLower: -ts * 10, tickUpper: ts * 10 });
      }
  return out;
}

function adversarial(n: number): PoolConfig[] {
  return Array.from({ length: n }, (_, i) => {
    const a = getAddress(`0x${keccak256(toHex(`a${i}`)).slice(26)}`);
    const b = getAddress(`0x${keccak256(toHex(`b${i}`)).slice(26)}`);
    const [c0, c1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    return { key: { currency0: c0, currency1: c1, fee: 3000, tickSpacing: 60, hooks: ZERO }, tickLower: -600, tickUpper: 600 };
  });
}

for (const chainId of RELAYER_CHAINS) {
  const url = process.env[RPC_ENV_BY_CHAIN_ID[chainId]] || PUBLIC_RPC[chainId];
  const client = createPublicClient({ chain: CHAIN_BY_ID[chainId], transport: http(url) });
  const a = deploymentAddresses(chainId);
  const fees = await client.estimateFeesPerGas();
  const avail = realistic(chainId, 32).length;
  console.log(`\n## ${CHAIN_BY_ID[chainId].name} (${chainId}) — maxFeePerGas ${formatGwei(fees.maxFeePerGas!)} gwei, realistic pool keys: ${avail}`);
  const sets: [string, PoolConfig[]][] = [
    ["1", realistic(chainId, 1)],
    ["4", realistic(chainId, 4)],
    [String(avail), realistic(chainId, 32)],
    ["32 adversarial (64 currencies)", adversarial(32)],
  ];
  for (const product of ["stable", "volatile"] as const) {
    for (const [label, pools] of sets) {
      const initData = buildInitData({ product, owner: OWNER, name: "measure", descriptor: a.descriptor, oracle: a.oracle, pools })!;
      const impl = product === "stable" ? a.impl! : a.volatileImpl!;
      const data = encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", args: [impl, OWNER, initData] });
      const gas = await client.estimateGas({ account: FROM, to: a.factory!, data });
      let l1 = 0n;
      if (OP_STACK.has(chainId)) {
        const args = { account: FROM, to: a.factory!, data, gasPriceOracleAddress: GAS_PRICE_ORACLE, chain: CHAIN_BY_ID[chainId] } as never;
        l1 = (await estimateL1Fee(client as never, args)) + (await estimateOperatorFee(client as never, args).catch(() => 0n));
      }
      const cost = (gas * 12n * fees.maxFeePerGas!) / 10n + l1;
      console.log(`| ${product} | ${label} | ${gas} | ${formatEther(l1)} | ${formatEther(cost)} | ${(data.length - 2) / 2} B |`);
    }
  }
}
