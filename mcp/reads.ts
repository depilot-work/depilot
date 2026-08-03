import type { Address, Hex, PublicClient } from "viem";
import { UniLensAbi, StableLPManagerAbi, ChainlinkPriceOracleAbi } from "@abi/index";
import { StateViewAbi } from "@/lib/abi/stateView";
import type { ChainAddresses } from "./addresses.js";
import { fetchOperators, type OperatorSetResult } from "@/lib/data/operators";
import { poolIdOf } from "@/lib/planner/allocate";
import { stablecoinsFor } from "@config/stablecoins";
import type { ManagerConfig, PoolKey, PositionView } from "@/lib/types";

// Read-only views over a manager, all plain viem readContract calls (the same reads the UI hooks make,
// minus React). Safe to expose to the agent without any guard — they cannot move funds.
export class Reader {
  constructor(
    private client: PublicClient,
    private chainId: number,
    // Resolved once per chain: baked deployment addresses + optional config override (addresses.ts).
    private addrs: ChainAddresses,
  ) {}

  // UniLens.positions(manager) — every open position, valued live (principal + accrued fees + price).
  async portfolio(manager: Address): Promise<readonly PositionView[]> {
    const lens = this.addrs.lens;
    if (!lens) throw new Error(`No UniLens address for chain ${this.chainId} — set chains.${this.chainId}.addresses.lens in the config.`);
    return (await this.client.readContract({
      address: lens,
      abi: UniLensAbi,
      functionName: "positions",
      args: [manager],
    })) as readonly PositionView[];
  }

  // UniLens.managerConfig(manager, extraTokens) — owner/fee/treasury + product + oracle + managed/extra
  // stables (with idle) + configured pools (with live price). `extraTokens` probes the chain's known
  // stablecoins for stray idle, exactly like useManagerInfo.
  async managerConfig(manager: Address): Promise<ManagerConfig> {
    const lens = this.addrs.lens;
    if (!lens) throw new Error(`No UniLens address for chain ${this.chainId} — set chains.${this.chainId}.addresses.lens in the config.`);
    const extra = (stablecoinsFor(this.chainId) ?? []) as readonly Address[];
    return (await this.client.readContract({
      address: lens,
      abi: UniLensAbi,
      functionName: "managerConfig",
      args: [manager, extra],
    })) as ManagerConfig;
  }

  // Trimmed position list keyed by salt — the inputs recenter / claim_fees / reinvest need.
  async listPositions(manager: Address) {
    const positions = await this.portfolio(manager);
    return positions.map((p) => ({
      salt: p.salt,
      poolId: poolIdOf(p.key),
      key: p.key,
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      liquidity: p.liquidity,
      amount0: p.amount0,
      amount1: p.amount1,
      fees0: p.fees0,
      fees1: p.fees1,
      sqrtPriceX96: p.sqrtPriceX96,
    }));
  }

  // One open position by salt (case-insensitive) — used to build recenter/reinvest args.
  async findPosition(manager: Address, salt: Hex): Promise<PositionView | undefined> {
    const positions = await this.portfolio(manager);
    const s = salt.toLowerCase();
    return positions.find((p) => p.salt.toLowerCase() === s);
  }

  // Live pool price via StateView.getSlot0(poolId). hasSource=false when the chain has no StateView.
  async poolPrice(key: PoolKey) {
    const stateView = this.addrs.stateView;
    const poolId = poolIdOf(key);
    if (!stateView) return { poolId, hasSource: false as const, sqrtPriceX96: 0n, tick: 0, lpFee: 0 };
    const [sqrtPriceX96, tick, , lpFee] = (await this.client.readContract({
      address: stateView,
      abi: StateViewAbi,
      functionName: "getSlot0",
      args: [poolId],
    })) as readonly [bigint, number, number, number];
    return { poolId, hasSource: true as const, sqrtPriceX96, tick, lpFee };
  }

  // Operator-swap guard status: the manager's wired oracle + its max deviation. Operator swaps
  // fail-closed unless an oracle is set (OperatorSwapGuardRequired) and stay within maxDeviationBps
  // (PriceOutOfBounds). A pre-check so allocate/recenter with a pre-swap don't burn gas to revert.
  async oracleStatus(manager: Address) {
    const oracle = (await this.client.readContract({
      address: manager,
      abi: StableLPManagerAbi,
      functionName: "priceOracle",
    })) as Address;
    const wired = oracle && oracle !== "0x0000000000000000000000000000000000000000";
    let maxDeviationBps: number | null = null;
    if (wired) {
      try {
        maxDeviationBps = Number(
          (await this.client.readContract({
            address: oracle,
            abi: ChainlinkPriceOracleAbi,
            functionName: "maxDeviationBps",
          })) as number | bigint,
        );
      } catch {
        maxDeviationBps = null;
      }
    }
    return { manager, oracle, wired, maxDeviationBps };
  }

  // Current operator set (folded from OperatorSet logs), reusing the frontend's fetchOperators.
  //
  // `truncated` comes back with it and must not be dropped: this is a log scan, a throttled provider
  // makes it skip spans, and a skipped `OperatorSet(op, false)` reports a revoked operator as active.
  // The agent acts on this answer — it is the input to a setOperator decision.
  async operators(manager: Address): Promise<OperatorSetResult> {
    return fetchOperators(this.client, manager, { fromBlock: this.addrs.fromBlock });
  }
}
