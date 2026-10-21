import type { Address, Hex, PublicClient } from "viem";
import { UniLensAbi, StableLPManagerAbi, ChainlinkPriceOracleAbi } from "@abi/index";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
import { StateViewAbi } from "@/lib/abi/stateView";
import { AggregatorV3Abi } from "@/lib/abi/aggregatorV3";
import { oracleReferenceFromStatus, pairFeeds, type FeedRound, type OracleReference, type OracleStatusView } from "@/lib/oracleReference";
import type { ChainAddresses } from "./addresses.js";
import { poolIdOf } from "@/lib/planner/allocate";
import { stablecoinsFor } from "@config/stablecoins";
import type { ManagerConfig, PoolKey, PositionView } from "@/lib/types";
import { readMoveSupport, type MoveSupport } from "@/lib/moveSupport";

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

  /**
   * Which `moveLiquidity` forms this manager's own code has: none (pre-2026-09-08), the three-argument
   * move (v2.1), or that plus the bridge overload (v2.2). Read off the implementation behind the
   * EIP-1167 proxy; see src/lib/moveSupport.ts for why not the deployment list.
   */
  async moveSupport(manager: Address): Promise<MoveSupport> {
    return readMoveSupport(this.client, manager);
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

  /**
   * The range a Stable manager mints `poolId` at — fixed at `initialize`, one per pool, whatever ticks a
   * leg names (the audit's R6).
   *
   * Three sources, most general first. `UniLens.stableRanges` answers for every configured pool in one
   * call, so a pool with no position yet is covered too. `rangeOf` is the public mapping behind it,
   * read directly for a lens that lacks the call. An open position is the last resort — for a Stable
   * manager its salt IS the poolId, so it carries the very range. None of them ⇒ `undefined`: the leg
   * then goes out with no liquidity floor, like the dApp's, rather than one sized against a guess
   * (a guessed ±100-spacing band set the floor above what the real range mints and the add reverted
   * MinLiquidityNotMet).
   *
   * A 0/0 answer is the mapping's default for a pool the manager does not know — not a range.
   */
  async stableRange(manager: Address, poolId: Hex): Promise<{ tickLower: number; tickUpper: number; source: "lens" | "rangeOf" | "position" } | undefined> {
    const id = poolId.toLowerCase();
    const real = (lo: number, hi: number) => Number(lo) < Number(hi);
    const lens = this.addrs.lens;
    if (lens) {
      try {
        const ranges = (await this.client.readContract({
          address: lens,
          abi: UniLensAbi,
          functionName: "stableRanges",
          args: [manager],
        })) as readonly { poolId: Hex; tickLower: number; tickUpper: number }[];
        const r = ranges.find((x) => x.poolId.toLowerCase() === id);
        if (r && real(r.tickLower, r.tickUpper)) return { tickLower: Number(r.tickLower), tickUpper: Number(r.tickUpper), source: "lens" };
      } catch {
        // an older lens, or a manager that is not Stable — fall through
      }
    }
    try {
      const [lo, hi] = (await this.client.readContract({
        address: manager,
        abi: StableLPManagerAbi,
        functionName: "rangeOf",
        args: [poolId],
      })) as readonly [number, number];
      if (real(lo, hi)) return { tickLower: Number(lo), tickUpper: Number(hi), source: "rangeOf" };
    } catch {
      // an old clone without the getter — fall through
    }
    try {
      const pos = (await this.portfolio(manager)).find((p) => p.salt.toLowerCase() === id && p.liquidity > 0n);
      if (pos && real(pos.tickLower, pos.tickUpper)) return { tickLower: pos.tickLower, tickUpper: pos.tickUpper, source: "position" };
    } catch {
      // nothing left to ask
    }
    return undefined;
  }

  // Live pool price via StateView.getSlot0(poolId). hasSource=false when the chain has no StateView.
  //
  // Active liquidity rides along because every caller that sizes a pre-swap needs it: it is the only
  // thing that turns "the price may move N bps" into "the swap may be this large", and without it the
  // planners cap nothing.
  async poolPrice(key: PoolKey) {
    const stateView = this.addrs.stateView;
    const poolId = poolIdOf(key);
    if (!stateView) {
      return { poolId, hasSource: false as const, sqrtPriceX96: 0n, tick: 0, lpFee: 0, liquidity: undefined };
    }
    const [slot0, liquidity] = await Promise.all([
      this.client.readContract({
        address: stateView,
        abi: StateViewAbi,
        functionName: "getSlot0",
        args: [poolId],
      }) as Promise<readonly [bigint, number, number, number]>,
      // A pool with no StateView entry is impossible here (getSlot0 just answered), but a read can still
      // fail on a flaky endpoint; an absent bound is the honest answer, not a zero one.
      (
        this.client.readContract({
          address: stateView,
          abi: StateViewAbi,
          functionName: "getLiquidity",
          args: [poolId],
        }) as Promise<bigint>
      ).catch(() => undefined),
    ]);
    const [sqrtPriceX96, tick, , lpFee] = slot0;
    return { poolId, hasSource: true as const, sqrtPriceX96, tick, lpFee, liquidity };
  }

  // Operator-guard status. Since the 2026-09-04 audit this is not only about swaps: an operator's
  // liquidity *add* is checked against the oracle too, so an unwired manager means an operator can do
  // nothing at all, and the two add-side tolerances decide whether a planned range and a planned
  // pre-swap will be accepted. A pre-check, so a proposal does not burn gas to revert.
  //
  // Read through the lens, which answers all of it in one call for the oracle this manager is actually
  // wired to. It can fail — an older lens has no such call, and an oracle deployed before the new bounds
  // reverts inside it — so the previous two direct reads remain the fallback rather than being deleted.
  async oracleStatus(manager: Address) {
    const lens = this.addrs.lens;
    if (lens) {
      try {
        const st = (await this.client.readContract({
          address: lens,
          abi: UniLensAbi,
          functionName: "oracleStatus",
          args: [manager],
        })) as {
          oracle: Address;
          isChainlinkLike: boolean;
          maxDeviationBps: number;
          maxSpotDeviationBps: number;
          maxMidOffsetBps: number;
          sequencerUptimeFeed: Address;
          sequencerGracePeriod: number;
          feeds: readonly { currency: Address; aggregator: Address; heartbeat: number; feedDecimals: number; tokenDecimals: number }[];
        };
        return {
          manager,
          oracle: st.oracle,
          wired: st.oracle !== ZERO_ADDRESS,
          maxDeviationBps: Number(st.maxDeviationBps),
          // The price a swap executes at is one bound; where the pool sits when liquidity is added is a
          // second; how far the range's midpoint sits from the reference is a third, and that one is a
          // cost the operation accepts rather than a condition on the pool.
          maxSpotDeviationBps: Number(st.maxSpotDeviationBps),
          maxMidOffsetBps: Number(st.maxMidOffsetBps),
          sequencerUptimeFeed: st.sequencerUptimeFeed,
          sequencerGracePeriod: Number(st.sequencerGracePeriod),
          feeds: st.feeds.map((f) => ({
            currency: f.currency,
            aggregator: f.aggregator,
            heartbeat: Number(f.heartbeat),
            feedDecimals: Number(f.feedDecimals),
            tokenDecimals: Number(f.tokenDecimals),
          })),
          source: "lens" as const,
        };
      } catch {
        // fall through to the direct reads
      }
    }

    const oracle = (await this.client.readContract({
      address: manager,
      abi: StableLPManagerAbi,
      functionName: "priceOracle",
    })) as Address;
    const wired = oracle && oracle !== ZERO_ADDRESS;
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
    // The add-side bounds are absent, not zero: this path runs against contracts that predate them, and
    // a zero would read as "no tolerance at all".
    return { manager, oracle, wired, maxDeviationBps, source: "direct" as const };
  }

  /** Current holder of the manager's singleton NFT. Whoever holds it is not gated by the oracle. */
  async managerOwner(manager: Address): Promise<Address> {
    return (await this.client.readContract({
      address: manager,
      abi: StableLPManagerAbi,
      functionName: "ownerOf",
      args: [1n],
    })) as Address;
  }

  /**
   * Where the manager's oracle thinks `key` trades, as a pool tick — the point an OPERATOR's range has
   * to be centred on.
   *
   * The pool tick is not that point. They agree only while the pool tracks the feeds, and the moment
   * they stop agreeing is exactly the moment a recenter is wanted: since task_054 the manager measures
   * the range's midpoint against the reference and rejects anything beyond `maxMidOffsetBps`, so a
   * range built around a drifted pool is refused (`PositionOffReference`) precisely when it is needed.
   *
   * `missing` names the pool currencies the oracle has no feed for. That is not a degraded reference
   * but a total one: `checkOp` returns "no opinion", which an operator's call reads as a refusal, so
   * the operator can do nothing in that pool at all until the owner wires a feed.
   */
  async oracleReference(manager: Address, key: PoolKey): Promise<OracleReference & { oracle: Address }> {
    const st = await this.oracleStatus(manager);
    // The direct-read fallback in `oracleStatus` carries no feeds and none of the add-side bounds (it
    // runs against contracts that predate the lens call). No feeds ⇒ no reference, which is the honest
    // answer, not an empty one; what it all MEANS is decided in `oracleReferenceFromStatus`, the same
    // function the dApp's hook uses (the audit's M5 — the two copies had drifted).
    const view: OracleStatusView = {
      oracle: st.oracle,
      maxDeviationBps: st.maxDeviationBps,
      maxSpotDeviationBps: "maxSpotDeviationBps" in st ? st.maxSpotDeviationBps : undefined,
      maxMidOffsetBps: "maxMidOffsetBps" in st ? st.maxMidOffsetBps : undefined,
      feeds: "feeds" in st ? st.feeds : [],
    };
    const { f0, f1 } = pairFeeds(view, key.currency0, key.currency1);

    const read = async (f: { aggregator: string } | undefined): Promise<FeedRound | undefined> => {
      if (!f) return undefined;
      try {
        const r = (await this.client.readContract({
          address: f.aggregator as Address,
          abi: AggregatorV3Abi,
          functionName: "latestRoundData",
        })) as readonly [bigint, bigint, bigint, bigint, bigint];
        return { answer: r[1], updatedAt: r[3] };
      } catch {
        // A feed that cannot be read is the same as one that is not there: no reference, no centring.
        return undefined;
      }
    };
    // Chain time is what the oracle measures a feed's age against. A block that cannot be read leaves
    // the age unjudged rather than refusing the operator on a guess — the simulation still says it.
    const now = async () => {
      if (!f0 || !f1) return undefined;
      try {
        return (await this.client.getBlock()).timestamp;
      } catch {
        return undefined;
      }
    };
    const [r0, r1, ts] = await Promise.all([read(f0), read(f1), now()]);
    const ref = oracleReferenceFromStatus({ status: view, currency0: key.currency0, currency1: key.currency1, rounds: [r0, r1], now: ts });
    // `oracle` is reported even when unwired (the zero address), so a refusal can name what it read.
    return { ...ref, oracle: st.oracle };
  }
}
