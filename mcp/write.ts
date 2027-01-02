import {
  BaseError,
  ContractFunctionRevertedError,
  EstimateGasExecutionError,
  parseEventLogs,
  type Account,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { friendlyError } from "@/lib/errors";
import { decodeRevertData, type DecodedRevert } from "@/lib/revertAbi";
import {
  planAllocLeg,
  planReinvestLeg,
  poolIdOf,
  type AllocLeg,
} from "@/lib/planner/allocate";
import {
  freeSaltForRange,
  guardPreSwap,
  planVolatileAllocLeg,
  positionOnRange,
  type VolatileAllocLeg,
} from "@/lib/planner/volatileAllocate";
import { maxPreSwapIn, preSwapLimit, swapOverOracleBudget } from "@/lib/planner/spotGuard";
import { marginalPriceMoveBps } from "@/lib/planner/priceBand";
import { MoveRefused, leavesUnsharedSide, moveCall, needsBridge, planMove } from "@/lib/planner/move";
import { DEFAULT_STABLE_FLOOR_BPS } from "@/lib/planner/constants";
import { sharesCurrency, slotOf } from "@/lib/planner/currency";
import { rangeOffReference, spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";
import {
  defaultRecenterRange,
  planRecenter,
  recenterPreSwap,
  redeployShare,
  type RecenterParams,
} from "@/lib/planner/recenter";
import { rangeAroundTick, usableSpacing } from "./ticks.js";
import type { PoolKey, PositionView } from "@/lib/types";
import type { Clients } from "./chain.js";
import type { ChainConfig, ManagerEntry, ManagerType } from "./config.js";
import { maxSpendByToken, PolicyError, PolicyGuard, sumSpendByToken } from "./policy.js";
import { Reader } from "./reads.js";
import { computeIntentId, IntentStore, type Intent } from "./intents.js";

const ZERO: Address = "0x0000000000000000000000000000000000000000";

// Raised when an on-chain simulation reverts. Carries the decoded custom-error name (e.g.
// OperatorSwapGuardRequired, MinLiquidityNotMet) so the agent gets a machine-readable cause, not a stack.
// `selector` survives when nothing could name it, and `reason` carries `Error(string)` / `Panic` text —
// both are what a human needs to triage a revert this server has no copy for.
//
// `code` tells the two places a revert is caught apart: `simulation_reverted` from a propose_* or the
// execute re-simulation, `send_reverted` from the gas estimate inside the send itself. Both are raised
// before any transaction existed; after send_reverted the intent is dropped, so the answer is re-propose.
export class SimulateError extends Error {
  constructor(
    public errorName: string | undefined,
    public friendly: string,
    public selector?: Hex,
    public reason?: string,
    public code: "simulation_reverted" | "send_reverted" = "simulation_reverted",
  ) {
    super(friendly);
    this.name = "SimulateError";
  }
}

// Pull the decoded custom-error name out of a viem revert (it lives on the nested
// ContractFunctionRevertedError, not the top-level message — see src/lib/errors.ts task_017).
//
// `simulateContract` decodes against the manager's ABI (kept there for its typing), which lacks the
// oracle's, PositionMath's and v4 core's errors — the very reverts the skill says never to retry. When
// viem could not name the data it leaves `data` undefined and the bytes on `raw`; decode those again
// against the shared REVERT_ABI so the agent and the dApp name the same revert the same way.
export function decodeRevert(err: unknown): { errorName?: string; selector?: Hex; reason?: string; friendly: string } {
  let decoded: DecodedRevert = {};
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      decoded = decodeRevertData(revert.raw);
      // A revert with no data (`revert()`, or a node that strips it): viem's own message is all there is.
      if (!decoded.errorName && !decoded.reason && typeof revert.reason === "string") decoded.reason = revert.reason;
    }
  }
  const { errorName } = decoded;
  // friendlyError reads names out of the error tree; a name found only by re-decoding is not in it.
  const friendly = friendlyError(errorName || decoded.reason ? new Error(`${errorName ?? decoded.reason}`, { cause: err }) : err);
  return { ...decoded, friendly };
}

// v4's TickMath bounds; a tick past them reverts inside the pool, not in anything that names it.
const MIN_TICK = -887272;
const MAX_TICK = 887272;

/**
 * True only when a failed send provably never reached a node: the account signs locally (so viem
 * estimates gas BEFORE sendRawTransaction) and the failure is that estimate's. A JSON-RPC account
 * would send through eth_sendTransaction, where the node estimates, and nothing about the error then
 * says whether it kept the transaction.
 */
export function sentNothing(err: unknown, account: Account): boolean {
  return (
    account.type === "local" &&
    err instanceof BaseError &&
    err.walk((e) => e instanceof EstimateGasExecutionError) instanceof EstimateGasExecutionError
  );
}

/**
 * The caller's range, validated — or `undefined` when they named none (the audit's U10).
 *
 * Both ticks or neither. Allocate used to take one bound from the agent and the other from the default
 * band, and recenter and move silently dropped a lone tick, so the agent got a range it never asked for
 * and no word about it. The remaining checks are the ones the pool itself makes: an unordered or
 * off-grid range reverts `TickNotMultipleOfSpacing` / `TicksMisordered` after the gas, with a name the
 * agent can do nothing with.
 */
export function explicitRange(
  lower: number | undefined,
  upper: number | undefined,
  tickSpacing: number,
): { lower: number; upper: number } | undefined {
  if (lower === undefined && upper === undefined) return undefined;
  const invalid = (why: string) =>
    new PolicyError("invalid_range", `tickLower ${lower ?? "(missing)"} / tickUpper ${upper ?? "(missing)"}: ${why}`);
  if (lower === undefined || upper === undefined) {
    throw invalid("pass both ticks, or neither to have the server build the range. One tick alone is not a range.");
  }
  if (!Number.isInteger(lower) || !Number.isInteger(upper)) throw invalid("ticks must be integers.");
  if (lower >= upper) throw invalid("tickLower must be below tickUpper.");
  if (lower < MIN_TICK || upper > MAX_TICK) throw invalid(`ticks must lie within ${MIN_TICK}…${MAX_TICK}.`);
  if (lower % tickSpacing !== 0 || upper % tickSpacing !== 0) {
    throw invalid(`both must be multiples of the pool's tickSpacing (${tickSpacing}).`);
  }
  return { lower, upper };
}

// One allocate leg as the agent supplies it. Amounts are RAW base units (bigint); get_manager_config
// exposes each token's decimals so the agent can size them. Ticks default to a spacing-aligned band
// around the live price when omitted, and are both-or-neither (explicitRange). A Stable leg takes no
// ticks at all: the manager mints at the range fixed for the pool at init.
export interface AllocLegInput {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks?: Address;
  tickLower?: number;
  tickUpper?: number;
  amount0Desired: bigint;
  amount1Desired: bigint;
  slippageBps?: number;
  salt?: Hex; // volatile only: override the deterministic range salt to open a second same-range position
  preSwap?: { zeroForOne: boolean; swapAmountIn: bigint };
}

/** Who is acting, and for an operator the oracle reference their operation is measured against. */
type OperatorContext =
  | { byOwner: true; ref?: undefined }
  | { byOwner: false; ref: Awaited<ReturnType<Reader["oracleReference"]>> };

type BuiltLeg = {
  leg: AllocLeg | VolatileAllocLeg;
  /** The leg lands on a position that already exists (volatile: adopted by range). */
  topUp?: boolean;
  currency0: Address;
  currency1: Address;
  poolId: Hex;
  /** Undefined only for a Stable leg whose fixed range no source could name (Reader.stableRange). */
  tickLower: number | undefined;
  tickUpper: number | undefined;
  sqrtPriceX96: bigint;
  /** swapWarning's text for this leg, when it has one. */
  warning?: string;
};

// The price tolerance of a Stable add's minLiquidity floor. The agent's `slippageBps` (policy default 50)
// is a swap figure; read as the floor's band it let an owner's add through 50 bps off spot, and the
// owner's Stable add has no oracle gate, so that floor is its only price guard (review of task_140).
// A caller may tighten the floor with a smaller figure, never loosen it past DEFAULT_STABLE_FLOOR_BPS.
function stableFloorBps(slippageBps: number): number {
  return Math.min(slippageBps, DEFAULT_STABLE_FLOOR_BPS);
}

/**
 * Cross-process side of a send (task_200), implemented by the engine store. Absent, the Writer behaves
 * as before: one process, viem's in-memory nonce manager, nothing written to disk.
 */
export interface SendGuard {
  /** Run `fn` holding the operator key's send lock (other processes wait). */
  run<T>(purpose: string, fn: () => Promise<T>): Promise<T>;
  /** Throws if the lock was taken over while held — checked right before signing. */
  verify(): void;
  /**
   * The nonce to sign with, given the node's pending count. `known(hash)` asks the node whether a
   * transaction is still known to it (task_211: a dropped send must not leave a hole).
   */
  nextNonce(chainId: number, address: Address, pending: number, known?: (hash: string) => Promise<boolean>): number | Promise<number>;
  /** Called under the lock once the node has the transaction. */
  sent(info: { chainId: number; address: Address; nonce: number; manager: Address; op: string; hash: Hex }): void;
}

/**
 * The gas limit a send carries: the estimate plus 25 % (task_228). viem used to send the bare
 * `eth_estimateGas`, so every recenter ran at 93–94 % of its limit, and on 2026-11-05 one on Unichain
 * ran out of gas in a nested USDC transfer when the pre-swap crossed one more tick than at the estimate.
 * Unused gas is not charged. Not an operator policy, so not in the config.
 */
export const GAS_HEADROOM_PCT = 125n;

export function withHeadroom(estimate: bigint): bigint {
  return (estimate * GAS_HEADROOM_PCT) / 100n;
}

export class Writer {
  constructor(
    private clients: Clients,
    private reader: Reader,
    private cfg: ChainConfig,
    private store: IntentStore,
    private policy: PolicyGuard,
    private guard?: SendGuard,
  ) {}

  /**
   * Serializes `execute` on this chain. One Writer exists per chain runtime, so this is a per-chain
   * lock and two chains still proceed in parallel.
   *
   * Nothing in the MCP layer queues handlers: an agent that issues three `execute_claim_fees` in one
   * turn gets three concurrent calls into here. Interleaved, they break two guarantees that read as
   * absolute:
   *
   *   * the ops/hour budget — every one of them calls `requireRateLimit` against the same pre-broadcast
   *     list, so three can pass a limit of one and all record afterwards;
   *   * simulation — each simulates against a state none of the others has changed yet, so "it
   *     simulated fine" stops meaning "it will succeed".
   *
   * `chain.ts` already asserted "the server executes intents one at a time" as a justification for its
   * nonce handling. This is what makes that sentence true.
   */
  private queue: Promise<unknown> = Promise.resolve();

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    // Chain onto the tail whether or not the previous task threw, so one failure cannot wedge the
    // queue for the rest of the process's life.
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private abiFor(type: ManagerType): Abi {
    return (type === "stable" ? StableLPManagerAbi : VolatileLPManagerAbi) as Abi;
  }

  // The server refuses propose/execute before reaching here without a wallet (requireWallet); this is the
  // backstop, so a future tool that forgets cannot simulate "from" an undefined account.
  private signer() {
    const client = this.clients.walletClient;
    if (!client?.account) throw new PolicyError("no_wallet", "No operator wallet. Call generate_wallet (or import_wallet) first.");
    return client;
  }

  private get account() {
    return this.signer().account!;
  }

  /** The signer holds the manager NFT. Whoever holds it is not measured against the oracle at all. */
  private async signerOwns(manager: Address): Promise<boolean> {
    // One way to decide it for every operation. `managerConfig().owner` is the same `ownerOf(1)`, but
    // allocate has no reason to pay for the whole config, and two readings that can disagree after a
    // transfer mid-session are one too many (the audit's M5).
    const owner = await this.reader.managerOwner(manager);
    return owner.toLowerCase() === this.account.address.toLowerCase();
  }

  /**
   * Who is acting in `key`, and — for an operator — the oracle reference their operation is measured
   * against. Every operator path (allocate, recenter, move) starts here, so the refusal for a pool the
   * oracle cannot price is the same on all three: `checkOp` answers "no opinion" there, which an
   * operator's call reads as a refusal, and nothing the operator does in that pool can succeed until the
   * owner wires a feed. Allocate used to skip it and simulated an anonymous revert (the audit's R5).
   *
   * `byOwner` is taken when the caller already knows it — a batch reads the owner once, not per leg.
   */
  private async operatorContext(manager: Address, key: PoolKey, byOwner?: boolean): Promise<OperatorContext> {
    if (byOwner ?? (await this.signerOwns(manager))) return { byOwner: true };
    const ref = await this.reader.oracleReference(manager, key);
    if (ref.missing.length) {
      throw new PolicyError(
        "operator_no_oracle_feed",
        `The manager's price oracle (${ref.oracle}) has no feed for ${ref.missing.join(" and ")}, so it returns no opinion for this pool and an operator's swap or add fails closed. The manager's owner sets one with setFeed; until then only the owner can operate in this pool.`,
      );
    }
    // The same "no opinion", for a while rather than for good: the oracle's `_read` declines an answer
    // older than the feed's heartbeat, and the operator's call fails closed as OperatorSwapUnverified —
    // a revert that names nothing (the audit's U6). Chain time, so a skewed local clock cannot flip it.
    if (ref.stale?.length) {
      throw new PolicyError(
        "operator_oracle_stale",
        `The oracle's feed for ${ref.stale.join(" and ")} has not updated within its heartbeat, so the oracle returns no opinion for this pool and an operator's swap or add fails closed (OperatorSwapUnverified). Retry once the feed updates — Chainlink writes a round at least once per heartbeat; the manager's owner is not gated.`,
      );
    }
    return { byOwner: false, ref };
  }

  /**
   * The range an operation should be built around, and the refusal that belongs before a simulation.
   *
   * The owner is not measured against the oracle at all, so their range stays centred on the pool —
   * the price they are actually going to trade at. An operator's is measured: since task_054 the
   * manager compares the midpoint against the oracle reference and rejects anything past
   * `maxMidOffsetBps`. Centring an operator's range on the pool tick therefore produces a range the
   * contract refuses exactly when the pool has drifted, which is when a recenter or a move is wanted —
   * the dApp has centred on the reference since task_091 and this server did not.
   *
   * `explicit` is the caller's validated pair (explicitRange); the refusal then points at their ticks.
   */
  private rangeFor(
    ctx: OperatorContext,
    args: {
      curTick: number;
      tickLower: number;
      tickUpper: number;
      tickSpacing: number;
      explicit?: { lower: number; upper: number };
    },
  ): { lower: number; upper: number; spotToleranceBps?: number; spotReferenceTick?: number } {
    const { curTick, tickLower, tickUpper, tickSpacing, explicit } = args;
    const def = defaultRecenterRange(curTick, tickLower, tickUpper, tickSpacing, ctx.ref?.tick);
    const range = explicit ?? def;
    if (ctx.byOwner) return range;

    this.requireOnReference(ctx, range.lower, range.upper, explicit ? "explicit" : "default", tickSpacing);
    // The spot bound travels with the range: it is the other half of what the oracle measures an
    // operator's operation against, and the pre-swap has to be sized under it (the audit's R4 — this
    // server never passed it, so every operator recenter or move with autoBalance in a thin pool
    // reverted SpotPriceOutOfBounds on its own swap).
    // With the reference it is measured from, so the budget counts where the pool already sits (R9).
    return { ...range, spotToleranceBps: ctx.ref.maxSpotDeviationBps, spotReferenceTick: ctx.ref.tickExact ?? ctx.ref.tick };
  }

  /**
   * Refuse an operator's add whose range the manager will reject `PositionOffReference`. The contract
   * checks the range of every add — a top-up included, since it re-adds on the position's existing
   * ticks — so a position that drifted off the reference cannot be topped up by an operator until it
   * is recentered. `why` only picks the advice: what the agent can change differs in each case.
   */
  private requireOnReference(
    ctx: OperatorContext,
    lower: number,
    upper: number,
    why: "explicit" | "default" | "position",
    tickSpacing: number,
  ) {
    if (ctx.byOwner) return;
    const { ref } = ctx;
    const off = rangeOffReference(lower, upper, ref);
    if (off === undefined) return;
    const advice = {
      explicit: "Omit tickLower/tickUpper to have the range centred on the reference.",
      default: `The pool's tick spacing is ${tickSpacing}, so a range's midpoint can only land on a multiple of half of it; this is the closest one to the reference and it is still outside the bound. Nothing this operator can build in this pool passes while the reference sits where it does — the owner is not measured against it.`,
      position:
        "This is an existing position's range — the leg tops it up, and an operator's top-up is measured like any other add. Recenter it first (propose_recenter centres it on the reference), then allocate onto it.",
    }[why];
    throw new PolicyError(
      why === "position" ? "operator_position_off_reference" : "operator_range_off_reference",
      `The range ${lower}…${upper} has its midpoint ${off.toFixed(1)} bps from the oracle reference (tick ${ref.tick}); an operator's range may sit at most ${ref.maxMidOffsetBps} bps from it. ${advice}`,
    );
  }

  /**
   * Refuse an operator's add into a pool trading past the oracle's spot bound, unless the leg's own
   * pre-swap pushes back toward the reference.
   *
   * The manager checks spot on every operator add — Stable's `_addLiquidity` and Volatile's `checkOp`
   * alike — at the price AFTER any pre-swap in the same call. With no swap, or one that pushes further
   * away, the answer is a revert whatever the range and the amount (task_133), so say it before the
   * gas. A swap toward the reference may bring the pool back inside; the simulation judges that.
   */
  private requireSpotOnReference(
    ctx: OperatorContext,
    poolTick: number,
    preSwap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined,
  ) {
    if (ctx.byOwner) return;
    const { tick, maxSpotDeviationBps } = ctx.ref;
    const reference = ctx.ref.tickExact ?? tick;
    if (reference === undefined || maxSpotDeviationBps === undefined) return;
    const off = spotOffsetBps(poolTick, reference);
    if (Math.abs(off) <= maxSpotDeviationBps) return;
    // Above the reference the price has to come down, which token0 in does; below, token1 in.
    if (preSwap && preSwap.swapAmountIn > 0n && preSwap.zeroForOne === off > 0) return;
    throw new PolicyError(
      "operator_spot_off_reference",
      `This pool trades ${Math.abs(off).toFixed(1)} bps ${off > 0 ? "above" : "below"} the oracle reference (tick ${tick}), and an operator may add only within ${maxSpotDeviationBps} bps of it — the manager reverts SpotPriceOutOfBounds whatever the range or the amount. Wait for the pool and the feeds to converge, or pre-swap toward the reference; the manager's owner is not gated.`,
    );
  }

  /**
   * Refuse a caller-supplied pre-swap that the pool cannot absorb inside its own bounds.
   *
   * An agent's explicit `preSwap` is taken as given — the amounts around it were sized for it, so
   * cutting it silently would leave the add owing a side the swap no longer produces. But one that
   * takes the price past the leg's `swapPriceLimit`, or (for an operator) past the oracle's spot
   * bound, reverts SwapSlippage or SpotPriceOutOfBounds. This refuses only what the single-tick model
   * says reverts outright — bounds at their full width, no margin — and names the size the planners
   * would pick, which keeps the usual margin for liquidity the swap crosses into.
   */
  private requirePreSwapFits(args: {
    preSwap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined;
    liquidity: bigint | undefined;
    sqrtPriceX96: bigint;
    slippageBps: number;
    spotToleranceBps?: number;
    spotReferenceTick?: number;
  }) {
    const { preSwap, liquidity, sqrtPriceX96, slippageBps, spotToleranceBps, spotReferenceTick } = args;
    if (!preSwap || preSwap.swapAmountIn <= 0n) return;
    const hard = (toleranceBps: number, offsetBps?: number) =>
      maxPreSwapIn({ liquidity, sqrtPriceX96, zeroForOne: preSwap.zeroForOne, toleranceBps, use: 1, offsetBps, marginBps: 0 });
    const priceEdge = hard(marginalPriceMoveBps(slippageBps));
    // The spot edge is directional when the reference is known (R9): measured from where the pool sits
    // against it, not from the pool's own price.
    const poolTick = sqrtPriceTick(sqrtPriceX96);
    const offsetBps = spotReferenceTick !== undefined && poolTick !== undefined ? spotOffsetBps(poolTick, spotReferenceTick) : undefined;
    const spotEdge = spotToleranceBps !== undefined ? hard(spotToleranceBps, offsetBps) : undefined;
    const over = [
      priceEdge !== undefined && preSwap.swapAmountIn > priceEdge ? `its own price limit (${slippageBps} bps of √P)` : undefined,
      spotEdge !== undefined && preSwap.swapAmountIn > spotEdge ? `the oracle's ${spotToleranceBps} bps spot bound for an operator's add` : undefined,
    ].filter(Boolean);
    if (!over.length) return;
    const fits = preSwapLimit({
      liquidity,
      sqrtPriceX96,
      zeroForOne: preSwap.zeroForOne,
      priceLimitBps: slippageBps,
      spotToleranceBps,
      spotReferenceTick,
    });
    throw new PolicyError(
      "pre_swap_too_large",
      `A pre-swap of ${preSwap.swapAmountIn} moves this pool (active liquidity ${liquidity}) past ${over.join(" and ")}, so the transaction would revert. Swap at most ${fits ?? 0n} here and deploy the rest in a later operation${
        spotEdge !== undefined ? "" : ", or raise slippageBps"
      }.`,
    );
  }

  /**
   * A warning, not a refusal, when an operator's pre-swap is expected to realize past the oracle's
   * `maxDeviationBps` below fair value — fee, impact and the pool's own offset from the reference
   * together (the audit's U6). On a 1% pool the fee alone is the whole 100 bps budget. The simulation
   * already refuses what reverts at this block; the estimate is deliberately a little conservative, so
   * this names the swap that passed now but sits on the edge, where one block of drift fails it.
   */
  private swapWarning(
    ctx: OperatorContext,
    a: {
      feePips: number;
      sqrtPriceX96: bigint;
      swap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined;
      liquidity: bigint | undefined;
      slippageBps: number;
      where?: string;
    },
  ): string | undefined {
    if (ctx.byOwner) return undefined;
    const bps = swapOverOracleBudget({
      ...a,
      referenceTick: ctx.ref.tickExact ?? ctx.ref.tick,
      maxDeviationBps: ctx.ref.maxDeviationBps,
    });
    if (bps === undefined) return undefined;
    return `The pre-swap${a.where ? ` ${a.where}` : ""} is expected to realize ~${bps.toFixed(0)} bps below the oracle's fair price (pool fee, price impact and the pool's offset from the reference), and an operator's swap may give up at most ${ctx.ref.maxDeviationBps} bps — it may revert PriceOutOfBounds by the time it lands. A smaller swap leaves more room; the fee does not shrink with it.`;
  }

  // ---- propose_allocate (stable & volatile) ----
  async proposeAllocate(input: { manager: Address; legs: AllocLegInput[]; from?: { stable: Address; amount: bigint } }) {
    const entry = this.policy.requireManager(input.manager);
    this.policy.requireLegCount(input.legs.length);
    if (input.from && entry.type !== "stable") {
      throw new PolicyError("no_allocate_from", "allocateFrom is Stable-only; Volatile draws from idle balances.");
    }

    // The manager's open positions, read once for the whole batch: a volatile leg without an explicit
    // salt has to know what is already on its range before it can derive one (see buildLeg). This read
    // must not fail open — without it the salt falls back to the plain range derivation, which is
    // exactly the two behaviours buildLeg exists to prevent: a twin opened beside a recentered
    // position, and a salt that is live at another range so the leg reverts RangeMismatch and takes
    // the whole batch with it. Surface the failure instead.
    // Only when some leg leaves its salt to be derived — a fully-specified proposal never consults it,
    // and rejecting one over a transient RPC hiccup would tell the agent to do what it already did.
    let open: readonly PositionView[] | undefined;
    if (entry.type === "volatile" && input.legs.some((l) => !l.salt)) {
      try {
        open = await this.reader.portfolio(input.manager);
      } catch (e) {
        throw new PolicyError(
          "positions_unavailable",
          `Could not read the manager's open positions (${e instanceof Error ? e.message : String(e)}). A volatile allocate needs them to tell an open from a top-up; retry, or pass an explicit salt per leg.`,
        );
      }
    }

    // Owner or operator, read once for the batch: it decides whether each leg's range is centred on the
    // pool or on the oracle reference, and whether the oracle's bounds apply to it at all.
    const byOwner = await this.signerOwns(input.manager);
    const built: BuiltLeg[] = [];
    for (const li of input.legs) built.push(await this.buildLeg(input.manager, entry.type, li, byOwner, open));

    const legs = built.map((b) => b.leg);
    const functionName = input.from && entry.type === "stable" ? "allocateFrom" : "allocate";
    const args: readonly unknown[] =
      functionName === "allocateFrom" ? [input.from!.stable, input.from!.amount, legs] : [legs];

    // Amount cap on the real per-token outflow (LP desired + pre-swap input).
    const spend = sumSpendByToken(
      built.map((b) => ({
        currency0: b.currency0,
        currency1: b.currency1,
        amount0: b.leg.amount0Desired,
        amount1: b.leg.amount1Desired,
        zeroForOne: b.leg.zeroForOne,
        swapAmountIn: b.leg.swapAmountIn,
      })),
    );
    this.policy.requireAmountsWithinCap(spend);

    const summaryLegs = built.map((b) => ({
      poolId: b.poolId,
      // The leg's identity, not just its geometry: buildLeg may have turned "open at this band" into
      // "top up 0xabc…", and without the salt that shows up only as ticks the agent didn't ask for.
      salt: "salt" in b.leg ? b.leg.salt : undefined, // volatile only; a Stable leg is keyed by poolId
      topUp: b.topUp,
      currency0: b.currency0,
      currency1: b.currency1,
      // A Stable leg shows the range the manager will actually mint at; null when nothing could name it,
      // and then minLiquidity is 0 — the leg carries no floor, which the agent should see, not guess.
      tickLower: b.tickLower ?? null,
      tickUpper: b.tickUpper ?? null,
      sqrtPriceX96: b.sqrtPriceX96,
      amount0Desired: b.leg.amount0Desired,
      amount1Desired: b.leg.amount1Desired,
      minLiquidity: b.leg.minLiquidity,
      zeroForOne: b.leg.zeroForOne,
      swapAmountIn: b.leg.swapAmountIn,
      swapPriceLimit: b.leg.swapPriceLimit,
    }));

    return this.finalize(
      entry,
      "allocate",
      functionName,
      args,
      spend,
      { legs: summaryLegs, from: input.from ?? null },
      built.flatMap((b) => (b.warning ? [b.warning] : [])),
    );
  }

  // ---- propose_recenter (volatile only) ----
  async proposeRecenter(input: {
    manager: Address;
    salt: Hex;
    newTickLower?: number;
    newTickUpper?: number;
    slippageBps?: number;
    autoBalance?: boolean;
    preSwap?: { zeroForOne: boolean; swapAmountIn: bigint };
  }) {
    const entry = this.policy.requireManager(input.manager);
    if (entry.type !== "volatile") {
      throw new PolicyError("recenter_volatile_only", "recenter is only available on Volatile managers.");
    }
    const pos = await this.reader.findPosition(input.manager, input.salt);
    if (!pos) throw new PolicyError("position_not_found", `No open position with salt ${input.salt}.`);

    const spacing = pos.key.tickSpacing;
    const price = await this.reader.poolPrice(pos.key);
    const curTick = price.hasSource ? price.tick : Math.round((pos.tickLower + pos.tickUpper) / 2);
    const ctx = await this.operatorContext(input.manager, pos.key);
    const range = this.rangeFor(ctx, {
      curTick,
      tickLower: pos.tickLower,
      tickUpper: pos.tickUpper,
      tickSpacing: spacing,
      explicit: explicitRange(input.newTickLower, input.newTickUpper, spacing),
    });

    const slippageBps = input.slippageBps ?? this.cfg.policy.defaultSlippageBps;
    let preSwap = input.preSwap;
    let swapClamped = false;
    if (!preSwap && input.autoBalance) {
      const auto = recenterPreSwap(
        { amount0: pos.amount0, amount1: pos.amount1, sqrtPriceX96: pos.sqrtPriceX96 },
        range.lower,
        range.upper,
        // The leg's own swapPriceLimit comes from this same slippage figure, and a pre-swap larger than
        // that bound partially fills — the manager then answers SwapSlippage. An operator's is also
        // checked against the oracle at the price it leaves.
        {
          poolLiquidity: price.liquidity,
          priceLimitBps: slippageBps,
          spotToleranceBps: range.spotToleranceBps,
          spotReferenceTick: range.spotReferenceTick,
        },
      );
      if (auto) {
        preSwap = { zeroForOne: auto.zeroForOne, swapAmountIn: auto.swapAmountIn };
        swapClamped = auto.clamped;
      }
    } else {
      this.requirePreSwapFits({
        preSwap,
        liquidity: price.liquidity,
        sqrtPriceX96: pos.sqrtPriceX96,
        slippageBps,
        spotToleranceBps: range.spotToleranceBps,
        spotReferenceTick: range.spotReferenceTick,
      });
    }

    const params: RecenterParams = planRecenter(pos, range.lower, range.upper, {
      slippageBps,
      preSwap,
      poolLiquidity: price.liquidity,
    });

    // The whole principal of the position changes range — that is what the per-transaction cap measures
    // (see sumSpendByToken). The balancing swap sells part of that same principal, so adding
    // swapAmountIn on top counted the sold side twice and made a recenter stricter under the cap than
    // the equivalent move (the audit's M6).
    const spend = sumSpendByToken([
      {
        currency0: pos.key.currency0,
        currency1: pos.key.currency1,
        amount0: pos.amount0,
        amount1: pos.amount1,
        zeroForOne: params.zeroForOne,
        swapAmountIn: 0n,
      },
    ]);

    return this.finalize(entry, "recenter", "recenter", [params], spend, {
      salt: pos.salt,
      oldRange: { tickLower: pos.tickLower, tickUpper: pos.tickUpper },
      newRange: { tickLower: params.newTickLower, tickUpper: params.newTickUpper },
      // The balancing swap was cut to what the pool absorbs inside its bounds: the new range is only
      // partly rebalanced, and another recenter (or allocate) finishes the job.
      swapClamped,
      // What share of the freed value the new range takes back (task_289); the rest stays idle. The
      // executor does not send a discretionary narrowing when this is low.
      redeployShare: redeployShare(
        { amount0: pos.amount0, amount1: pos.amount1, sqrtPriceX96: pos.sqrtPriceX96 },
        params.swapAmountIn > 0n ? { zeroForOne: params.zeroForOne, swapAmountIn: params.swapAmountIn } : undefined,
        pos.key.fee,
        params.newTickLower,
        params.newTickUpper,
      ),
      params,
    }, [
      this.swapWarning(ctx, {
        feePips: pos.key.fee,
        sqrtPriceX96: pos.sqrtPriceX96,
        swap: params,
        liquidity: price.liquidity,
        slippageBps,
      }),
    ].filter((w): w is string => !!w));
  }

  // ---- propose_move (volatile only) ----
  //
  // Free a position in one pool and re-deploy it in another, in one transaction. `recenter` already
  // does free → swap → re-add atomically but only inside one pool; this is the same shape across two.
  //
  // The destination has to be a pool the manager was configured with. That is not a courtesy check:
  // the contract only knows the pools fixed at init and reverts `UnknownPool` for anything else, so
  // naming a better pool elsewhere on the chain would produce a proposal that cannot be executed.
  async proposeMove(input: {
    manager: Address;
    salt: Hex;
    toPoolId: Hex;
    tickLower?: number;
    tickUpper?: number;
    liquidity?: bigint;
    toSalt?: Hex;
    slippageBps?: number;
    autoBalance?: boolean;
    preSwap?: { zeroForOne: boolean; swapAmountIn: bigint };
  }) {
    const entry = this.policy.requireManager(input.manager);
    if (entry.type !== "volatile") {
      throw new PolicyError("move_volatile_only", "moveLiquidity is only available on Volatile managers.");
    }

    const pos = await this.reader.findPosition(input.manager, input.salt);
    if (!pos) throw new PolicyError("position_not_found", `No open position with salt ${input.salt}.`);

    const cfg = await this.reader.managerConfig(input.manager);
    const target = cfg.pools.find((p) => poolIdOf(p.key).toLowerCase() === input.toPoolId.toLowerCase());
    if (!target) {
      throw new PolicyError(
        "pool_not_configured",
        `Pool ${input.toPoolId} is not one of this manager's pools. The set is fixed when the manager is created and cannot be added to.`,
      );
    }
    if (poolIdOf(target.key).toLowerCase() === poolIdOf(pos.key).toLowerCase()) {
      throw new PolicyError(
        "move_same_pool",
        "The destination is the pool the position is already in. To change its range in place, use recenter.",
      );
    }
    // A move funds its add out of what the source position frees and nothing else. When the destination
    // trades none of what it frees, the add can only owe a token the manager does not hold — unless the
    // manager can bridge: the v2.2 overload swaps in a third configured pool between the pull and the
    // add (task_058). Whether it can is a property of the code behind this clone, read only when needed.
    const share = (v: bigint) => (input.liquidity !== undefined && pos.liquidity > 0n ? (v * input.liquidity) / pos.liquidity : v);
    const held = { amount0: share(pos.amount0), amount1: share(pos.amount1) };
    const bridging = needsBridge(pos.key, held, target.key);
    // task_336: also read it when the move is possible without a bridge but would leave the side the
    // destination does not trade idle (WETH/USDC → ETH/USDC leaves the WETH): a v2.2 manager carries it.
    // task_337: and when the manager already holds idle of a currency the destination does not trade —
    // the bridge sells it with the freed side, clearing a balance an earlier move stranded.
    const idle = (cfg.managed ?? []).map((m) => ({ currency: m.currency, amount: m.idle }));
    const strandedIdle = idle.some(
      (i) => i.amount > 0n && slotOf(target.key, i.currency) === undefined && slotOf(pos.key, i.currency) !== undefined,
    );
    const canBridge =
      bridging || strandedIdle || leavesUnsharedSide(pos.key, held, target.key)
        ? (await this.reader.moveSupport(input.manager)).bridge
        : false;
    if (bridging && !canBridge && !sharesCurrency(pos.key, target.key)) {
      throw new PolicyError(
        "move_no_shared_currency",
        `The destination trades ${target.key.currency0}/${target.key.currency1}, the position holds ${pos.key.currency0}/${pos.key.currency1}. This manager was created from an implementation without the bridge overload of moveLiquidity (before v2.2), so a move can only re-deploy what the position frees and the two pools must share at least one currency. Withdraw-and-allocate in two operations, or swap first with an allocate pre-swap.`,
      );
    }

    // Priced against the DESTINATION pool: the pre-swap runs there, and its range is what the balance
    // has to suit.
    const price = await this.reader.poolPrice(target.key);
    if (!price.hasSource) {
      throw new PolicyError(
        "move_destination_price_unavailable",
        `No live price for the destination pool ${input.toPoolId} (this chain has no StateView configured). Sizing the add against the source pool's price would size it for the pair being left behind.`,
      );
    }
    const spacing = target.key.tickSpacing;
    // Same width, re-centred on the destination — on its price for the owner, on the oracle's reference
    // for an operator. Keeping the width is the closest analogue to what recenter does, and it carries a
    // deliberate choice across the move.
    const ctx = await this.operatorContext(input.manager, target.key);
    const range = this.rangeFor(ctx, {
      curTick: price.tick,
      tickLower: pos.tickLower,
      tickUpper: pos.tickUpper,
      tickSpacing: spacing,
      explicit: explicitRange(input.tickLower, input.tickUpper, spacing),
    });

    // The planner refuses moves the contract would revert — above all one that carries nothing the
    // destination trades (task_132: an out-of-range position, all in the other currency, reverted
    // `ZeroLiquidity` on chain). Answer that as policy, with the reason, not as an internal error.
    this.requirePreSwapFits({
      preSwap: input.preSwap,
      liquidity: price.liquidity,
      sqrtPriceX96: price.sqrtPriceX96,
      slippageBps: input.slippageBps ?? this.cfg.policy.defaultSlippageBps,
      spotToleranceBps: range.spotToleranceBps,
      spotReferenceTick: range.spotReferenceTick,
    });
    let params: ReturnType<typeof planMove>;
    try {
      params = planMove(
        pos,
        {
          key: target.key,
          tickLower: range.lower,
          tickUpper: range.upper,
          sqrtPriceX96: price.sqrtPriceX96,
          salt: input.toSalt,
          liquidity: price.liquidity,
          spotToleranceBps: range.spotToleranceBps,
          spotReferenceTick: range.spotReferenceTick,
        },
        {
          liquidity: input.liquidity,
          slippageBps: input.slippageBps ?? this.cfg.policy.defaultSlippageBps,
          autoBalance: input.autoBalance,
          preSwap: input.preSwap,
          // The manager's own pools, as the lens priced them: the only pools the contract accepts a
          // bridge in (`UnknownPool` otherwise).
          bridge: canBridge ? { pools: cfg.pools, idle } : undefined,
        },
      );
    } catch (e) {
      if (e instanceof MoveRefused) {
        const hint =
          e.reason === "zero-liquidity" && !input.autoBalance
            ? " Pass autoBalance: true to have the carried side swapped into what the range needs."
            : "";
        throw new PolicyError(`move_${e.reason.replace(/-/g, "_")}`, `${e.message}${hint}`);
      }
      throw e;
    }

    // An operator's bridge swap is judged by the oracle on the BRIDGE pool's pair (`checkOp(bridgeKey…)`),
    // so that pair needs live feeds too — the same refusal as for any pool the oracle cannot price, said
    // before the simulation reverts OperatorSwapUnverified naming the bridge pool.
    let bridgeCtx: OperatorContext | undefined;
    if (params.bridgeKey) {
      try {
        bridgeCtx = await this.operatorContext(input.manager, params.bridgeKey, ctx.byOwner);
      } catch (e) {
        if (e instanceof PolicyError) {
          throw new PolicyError(e.reason, `Bridge pool ${params.bridge!.poolId}: ${e.message}`);
        }
        throw e;
      }
    }

    // Two measures, per-token maximum. What moves is the principal the source frees — the same measure
    // as recenter, so a full move never weighs less than a recenter of the same position (the audit's
    // M6), and whatever the destination does not trade (idle) counts too, since it leaves the position.
    // But that measure names only the SOURCE pool's currencies: a token the destination alone trades is
    // what the pre-swap buys and the add deploys, and a cap on it would be skipped (review of M6). So the
    // destination's add plus its pre-swap input is taken as well, and the larger figure wins per token.
    const principal = sumSpendByToken([
      {
        currency0: pos.key.currency0,
        currency1: pos.key.currency1,
        amount0: (pos.amount0 * params.liquidity) / pos.liquidity,
        amount1: (pos.amount1 * params.liquidity) / pos.liquidity,
        zeroForOne: false,
        swapAmountIn: 0n,
      },
    ]);
    const deployed = sumSpendByToken([
      {
        currency0: target.key.currency0,
        currency1: target.key.currency1,
        amount0: params.add.amount0Desired,
        amount1: params.add.amount1Desired,
        zeroForOne: params.add.zeroForOne,
        swapAmountIn: params.add.swapAmountIn,
      },
    ]);
    const spend = maxSpendByToken(principal, deployed);

    const bridgeKey = params.bridgeKey;
    const bridgeSummary =
      params.bridge && bridgeKey
        ? {
            poolId: params.bridge.poolId,
            sell: params.bridge.zeroForOne ? bridgeKey.currency0 : bridgeKey.currency1,
            buy: params.bridge.zeroForOne ? bridgeKey.currency1 : bridgeKey.currency0,
            amountIn: params.bridge.amountIn,
            minOut: params.bridge.minOut,
            // Cut to what the bridge pool absorbs inside its price limit: more of the source stays idle.
            clamped: !!params.bridgeClamped,
          }
        : undefined;
    const bridgePool = bridgeKey ? cfg.pools.find((p) => poolIdOf(p.key).toLowerCase() === params.bridge!.poolId.toLowerCase()) : undefined;

    // The four-argument overload only when there is a bridge; the three-argument form otherwise, which
    // is all a v2.1 manager has.
    return this.finalize(entry, "move", "moveLiquidity", moveCall(params), spend, {
      from: { salt: pos.salt, poolId: poolIdOf(pos.key), tickLower: pos.tickLower, tickUpper: pos.tickUpper },
      to: { poolId: input.toPoolId, salt: params.add.salt, tickLower: range.lower, tickUpper: range.upper },
      liquidity: params.liquidity,
      ...(bridgeSummary ? { bridge: bridgeSummary } : {}),
      swapClamped: params.swapClamped,
      // What the destination does not trade does not re-deploy: it lands on the manager's balance. The
      // agent has to be able to see that a "move" carried only part of the position.
      idle: { currency0: pos.key.currency0, amount0: params.idle0, currency1: pos.key.currency1, amount1: params.idle1 },
      params,
    }, [
      this.swapWarning(ctx, {
        feePips: target.key.fee,
        sqrtPriceX96: price.sqrtPriceX96,
        swap: params.add,
        liquidity: price.liquidity,
        slippageBps: input.slippageBps ?? this.cfg.policy.defaultSlippageBps,
      }),
      bridgeCtx && params.bridge && bridgeKey && bridgePool?.sqrtPriceX96
        ? this.swapWarning(bridgeCtx, {
            feePips: bridgeKey.fee,
            sqrtPriceX96: bridgePool.sqrtPriceX96,
            swap: { zeroForOne: params.bridge.zeroForOne, swapAmountIn: params.bridge.amountIn },
            liquidity: bridgePool.liquidity,
            slippageBps: input.slippageBps ?? this.cfg.policy.defaultSlippageBps,
            where: `of the bridge in pool ${params.bridge.poolId}`,
          })
        : undefined,
    ].filter((w): w is string => !!w));
  }

  // ---- propose_claim_fees (stable & volatile) ----
  async proposeClaimFees(input: { manager: Address; salt: Hex }) {
    const entry = this.policy.requireManager(input.manager);
    const pos = await this.reader.findPosition(input.manager, input.salt);
    if (!pos) throw new PolicyError("position_not_found", `No open position with salt ${input.salt}.`);
    // Only the accrued fees move; the principal is untouched. Small, but reporting it keeps the cap
    // meaningful across every operation rather than on allocate alone.
    const spend = sumSpendByToken([
      {
        currency0: pos.key.currency0,
        currency1: pos.key.currency1,
        amount0: pos.fees0,
        amount1: pos.fees1,
        zeroForOne: false,
        swapAmountIn: 0n,
      },
    ]);
    return this.finalize(entry, "claim_fees", "claimFees", [input.salt], spend, {
      salt: input.salt,
      fees0: pos.fees0,
      fees1: pos.fees1,
    });
  }

  // ---- propose_reinvest (stable only) ----
  async proposeReinvest(input: { manager: Address; salt: Hex; slippageBps?: number }) {
    const entry = this.policy.requireManager(input.manager);
    if (entry.type !== "stable") {
      throw new PolicyError("reinvest_stable_only", "reinvest is Stable-only; on Volatile, compound via allocate.");
    }
    const pos = await this.reader.findPosition(input.manager, input.salt);
    if (!pos) throw new PolicyError("position_not_found", `No open position with salt ${input.salt}.`);
    const cfg = await this.reader.managerConfig(input.manager);
    const leg = planReinvestLeg(pos, cfg.protocolFeeBps, stableFloorBps(input.slippageBps ?? this.cfg.policy.defaultSlippageBps));
    const spend = sumSpendByToken([
      {
        currency0: pos.key.currency0,
        currency1: pos.key.currency1,
        amount0: pos.fees0,
        amount1: pos.fees1,
        zeroForOne: false,
        swapAmountIn: 0n,
      },
    ]);
    return this.finalize(entry, "reinvest", "reinvest", [leg], spend, { salt: pos.salt, protocolFeeBps: cfg.protocolFeeBps, leg });
  }

  // ---- execute_<op>(intentId) ----
  //
  // Every check below — the broadcast guard, the rate limit, the simulation — is only meaningful if
  // nothing else is between it and the send, so the whole body runs under the per-chain lock.
  //
  // With a SendGuard the part from the checks to the node accepting the transaction also runs under
  // the cross-process lock, and the nonce is chosen there; the receipt is awaited after the lock is
  // released — on Ethereum that can be minutes, and the other process should not wait for it.
  async execute(intentId: string, expectedOp?: string) {
    const sent = await this.serialize(() =>
      this.guard ? this.guard.run(`execute ${expectedOp ?? ""}`.trim(), () => this.send(intentId, expectedOp)) : this.send(intentId, expectedOp),
    );
    return this.confirm(sent);
  }

  private async send(intentId: string, expectedOp?: string) {
    const intent = this.store.get(intentId);
    if (!intent) throw new PolicyError("intent_not_found", `No proposed intent ${intentId}. Propose again.`);
    // First, before anything is counted or marked: further down the op is recorded against the rate limit
    // and the intent is marked broadcast ahead of the send, and a missing signer discovered there would
    // leave an id "spent" that no transaction ever carried.
    const signer = this.signer();
    if (expectedOp && intent.op !== expectedOp) {
      throw new PolicyError("intent_op_mismatch", `Intent ${intentId} is a "${intent.op}" plan, not "${expectedOp}".`);
    }
    // An id whose transaction already went to a node is spent, whatever happened to the response.
    // Retrying it is the one mistake that costs real money twice.
    if (intent.broadcast) {
      throw new PolicyError(
        "intent_already_broadcast",
        `Intent ${intentId} was already broadcast${intent.broadcast.hash ? ` as ${intent.broadcast.hash}` : ""}. ` +
          `Check that transaction before doing anything else — if it landed, the operation is done. Never re-execute this id.`,
      );
    }
    this.policy.requireExecuteEnabled();
    this.policy.requireManager(intent.manager);
    this.policy.requireChain(intent.chainId);

    const currentBlock = await this.clients.publicClient.getBlockNumber();
    if (this.store.isExpired(intent, currentBlock, this.cfg.intentTtlBlocks)) {
      this.store.delete(intent.id);
      throw new PolicyError(
        "intent_expired",
        `Intent simulated at block ${intent.createdBlock}; now ${currentBlock} (TTL ${this.cfg.intentTtlBlocks}). Re-propose.`,
      );
    }

    // Re-check the amount cap and rate limit against live limits, then re-simulate at the current block.
    const spend = new Map(Object.entries(intent.spendByToken).map(([k, v]) => [k, BigInt(v)] as const));
    this.policy.requireAmountsWithinCap(spend);
    this.policy.requireRateLimit(Date.now());
    // No gas estimate in this re-simulation: the one below is the last check before the send. A third
    // round trip under the per-chain lock bought nothing (the audit's M7).
    await this.simulate(intent.manager, intent.abi, intent.functionName, intent.args, { estimate: false });

    // The gas estimate writeContract used to make on its own, made here so the send carries
    // it with headroom (task_228). Still before anything is counted or marked, so a revert in it is the
    // same "nothing left this process" as before — answered send_reverted, the id dropped — and any
    // other failure leaves the id unspent for a retry.
    let gas: bigint;
    try {
      gas = withHeadroom(
        await this.clients.publicClient.estimateContractGas({
          address: intent.manager,
          abi: intent.abi,
          functionName: intent.functionName,
          args: intent.args as unknown[],
          account: this.account,
        }),
      );
    } catch (err) {
      if (sentNothing(err, this.account)) {
        this.store.delete(intent.id);
        const { errorName, friendly, selector, reason } = decodeRevert(err);
        throw new SimulateError(errorName, friendly, selector, reason, "send_reverted");
      }
      throw err;
    }

    // Both of these happen BEFORE the send, and that ordering is the whole point. If the send throws
    // after the node accepted the transaction, the op is still counted against the ops/hour budget and
    // the id is already spent — the failure mode we can survive is "counted an op that never landed",
    // not "sent the same allocate twice".
    this.policy.recordOp(Date.now());
    intent.broadcast = { at: Date.now() };

    // Across processes the in-memory nonce manager knows nothing of the other signer, and a load-balanced
    // RPC may not show its pending transaction yet: take the larger of the node's pending count and the
    // last nonce this key recorded.
    let nonce: number | undefined;
    if (this.guard) {
      const pending = await this.clients.publicClient.getTransactionCount({ address: this.account.address, blockTag: "pending" });
      nonce = await this.guard.nextNonce(intent.chainId, this.account.address, pending, (hash) => this.knownToNode(hash as Hex));
      this.guard.verify();
    }

    let hash: Hex;
    try {
      hash = await signer.writeContract({
        address: intent.manager,
        abi: intent.abi,
        functionName: intent.functionName,
        args: intent.args as unknown[],
        chain: this.clients.chain,
        account: this.account,
        gas,
        ...(nonce !== undefined ? { nonce } : {}),
      });
    } catch (err) {
      // The one failure that PROVES nothing left this process: a local account signs itself, so viem
      // estimates gas first and only then hands the signed bytes to the node. A revert in that estimate
      // (the state moved between the re-simulation above and here) never reached sendRawTransaction.
      // Leaving such an id marked broadcast sent the agent to "check a transaction" that does not
      // exist (the audit's U2), so answer it as the revert it is and drop the id. Anything else keeps
      // the marker: a ContractFunctionRevertedError alone is not proof, viem builds one from any
      // internal RPC error, including one raised after the node took the transaction.
      if (sentNothing(err, this.account)) {
        this.store.delete(intent.id);
        const { errorName, friendly, selector, reason } = decodeRevert(err);
        throw new SimulateError(errorName, friendly, selector, reason, "send_reverted");
      }
      throw err;
    }
    intent.broadcast.hash = hash;
    this.store.delete(intent.id);
    if (this.guard && nonce !== undefined) {
      this.guard.sent({ chainId: intent.chainId, address: this.account.address, nonce, manager: intent.manager, op: intent.op, hash });
    }
    return { intent, hash, nonce, gas };
  }

  /**
   * Whether the node still knows a transaction (mined or in its mempool). Only a definite "not found"
   * answers no; any other RPC error answers yes, which keeps the old, cautious nonce rule (task_211).
   */
  private async knownToNode(hash: Hex): Promise<boolean> {
    try {
      await this.clients.publicClient.getTransaction({ hash });
      return true;
    } catch (e) {
      return (e as Error).name !== "TransactionNotFoundError";
    }
  }

  private async confirm({ intent, hash, nonce, gas }: { intent: Intent; hash: Hex; nonce?: number; gas: bigint }) {
    // Best-effort confirmation + event decode.
    let receiptInfo: Record<string, unknown> = { status: "submitted" };
    try {
      const receipt = await this.clients.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
      const events = parseEventLogs({ abi: intent.abi, logs: receipt.logs })
        .map((e) => ({ event: (e as { eventName?: string }).eventName }))
        .filter((e) => e.event);
      receiptInfo = { status: receipt.status, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, events };
    } catch {
      receiptInfo = { status: "pending", note: "Broadcast; receipt not confirmed within timeout." };
    }

    // `nonce`/`from`: with the engine's send guard the nonce was chosen here, and a send that stays
    // `pending` is looked up — and, if dropped, its nonce given back — by them (task_211).
    // `gasLimit`: what the send carried, so the next "why out of gas" needs no explorer (task_228).
    return { op: intent.op, manager: intent.manager, txHash: hash, gasLimit: gas, ...(nonce !== undefined ? { nonce, from: this.account.address } : {}), ...receiptInfo };
  }

  // ---- internals ----

  private async buildLeg(
    manager: Address,
    type: ManagerType,
    li: AllocLegInput,
    byOwner: boolean,
    open?: readonly PositionView[],
  ): Promise<BuiltLeg> {
    // tickSpacing comes straight from the model. Anything that is not a positive integer makes every
    // derived tick NaN, and NaN reaches viem's int24 encoder as BigInt(NaN) — a RangeError thrown
    // from deep inside encoding, with nothing in the message pointing back at the bad input. Reject
    // it here so the agent gets a reason it can act on.
    if (!usableSpacing(li.tickSpacing)) {
      throw new PolicyError(
        "invalid_tick_spacing",
        `tickSpacing must be a positive integer (got ${li.tickSpacing}). Read it from get_manager_config / list_positions rather than guessing.`,
      );
    }
    const explicit = explicitRange(li.tickLower, li.tickUpper, li.tickSpacing);
    const key: PoolKey = {
      currency0: li.currency0,
      currency1: li.currency1,
      fee: li.fee,
      tickSpacing: li.tickSpacing,
      hooks: li.hooks ?? ZERO,
    };
    const price = await this.reader.poolPrice(key);
    if (!price.hasSource || price.sqrtPriceX96 === 0n) {
      throw new PolicyError(
        "no_price_source",
        `No StateView price for pool ${price.poolId} on chain ${this.cfg.chainId} — cannot size minLiquidity. Provide ticks/amounts against a chain with StateView configured.`,
      );
    }
    const slippageBps = li.slippageBps ?? this.cfg.policy.defaultSlippageBps;
    // An operator's add is measured against the oracle on both products: the spot price on every add,
    // and on Volatile the range's midpoint as well. The owner's is not measured at all.
    const ctx = await this.operatorContext(manager, key, byOwner);
    this.requireSpotOnReference(ctx, sqrtPriceTick(price.sqrtPriceX96) ?? price.tick, li.preSwap);
    const spotToleranceBps = ctx.ref?.maxSpotDeviationBps;
    const spotReferenceTick = ctx.ref?.tickExact ?? ctx.ref?.tick;
    const legWarning = (leg: { zeroForOne: boolean; swapAmountIn: bigint }) =>
      this.swapWarning(ctx, {
        feePips: key.fee,
        sqrtPriceX96: price.sqrtPriceX96,
        swap: leg,
        liquidity: price.liquidity,
        slippageBps,
        where: `in pool ${price.poolId}`,
      });
    // The owner's default band sits on the pool — the price they trade at. An operator's volatile band
    // is centred on the reference instead (the audit's R5): an even count of spacings puts the midpoint
    // on a multiple of the spacing next to the POOL tick, up to half a spacing — 30 ticks at spacing 60,
    // three times Arbitrum's 10 bps bound — off even when pool and reference agree, so the default range
    // was refused by the manager's `PositionOffReference`. Same builder, same width (200 spacings, give
    // or take the one the half-grid costs) as recenter and move.
    this.requirePreSwapFits({
      preSwap: li.preSwap,
      liquidity: price.liquidity,
      sqrtPriceX96: price.sqrtPriceX96,
      slippageBps,
      spotToleranceBps,
      spotReferenceTick,
    });

    if (type === "volatile") {
      const pinned = explicit !== undefined;
      const band = rangeAroundTick(li.tickSpacing, price.tick);
      const range = !ctx.byOwner
        ? this.rangeFor(ctx, {
            curTick: price.tick,
            tickLower: 0,
            tickUpper: 200 * li.tickSpacing,
            tickSpacing: li.tickSpacing,
            explicit,
          })
        : (explicit ?? { lower: band.tickLower, upper: band.tickUpper });
      const tickLower = range.lower;
      const tickUpper = range.upper;
      // No explicit salt ⇒ the leg would derive one from the range, and the manager merges by salt
      // alone. Two ways that goes wrong, both because `recenter` keeps a position's salt while moving
      // its range: a position already sitting on this band has a salt the range does not derive (so
      // the leg opens a twin beside it), and the salt the range DOES derive may be live elsewhere (so
      // the leg reverts RangeMismatch and takes the whole batch with it). Adopt what is on the range;
      // failing that, take a salt nothing holds. An explicit salt from the agent is left alone.
      // Ticks come from the adopted position — a top-up may not move the range.
      const adopt = li.salt ? undefined : positionOnRange(open, price.poolId, tickLower, tickUpper, { exact: pinned });
      const legLower = adopt?.tickLower ?? tickLower;
      const legUpper = adopt?.tickUpper ?? tickUpper;
      // Adoption matches by overlap, so it can land on a position that has drifted off the reference
      // since it was opened — its band still overlaps the reference-centred one. The top-up re-adds on
      // THAT range, which the manager measures like any other operator add.
      if (adopt) this.requireOnReference(ctx, legLower, legUpper, "position", li.tickSpacing);
      const leg = planVolatileAllocLeg({
        key,
        tickLower: legLower,
        tickUpper: legUpper,
        sqrtPriceX96: price.sqrtPriceX96,
        amount0Desired: li.amount0Desired,
        amount1Desired: li.amount1Desired,
        slippageBps,
        salt: li.salt ?? adopt?.salt ?? freeSaltForRange(open, price.poolId, legLower, legUpper),
        preSwap: li.preSwap,
        // The floor covers the price the swap leaves as well as spot (the audit's R3): without it an
        // agent's pre-swap in a thin pool reverted MinLiquidityNotMet on its own price move.
        poolLiquidity: price.liquidity,
      });
      return {
        leg,
        topUp: !!adopt,
        currency0: li.currency0,
        currency1: li.currency1,
        poolId: price.poolId,
        tickLower: legLower,
        tickUpper: legUpper,
        sqrtPriceX96: price.sqrtPriceX96,
        warning: legWarning(leg),
      };
    }

    // Stable AllocLeg: poolId-keyed. The manager mints at the range fixed for the pool at init and
    // ignores any other, so the floor is sized on THAT range (the audit's R6) — it used to be sized on a
    // band around the live tick, which set it above what the real range mints and the add reverted
    // MinLiquidityNotMet a few ticks off par. Unknown range ⇒ no floor, as in the dApp, not a guessed one.
    const fixed = await this.reader.stableRange(manager, price.poolId);
    if (explicit && (!fixed || fixed.tickLower !== explicit.lower || fixed.tickUpper !== explicit.upper)) {
      throw new PolicyError(
        "stable_range_fixed",
        `A Stable manager holds one position per pool at the range fixed when it was created${
          fixed ? ` (${fixed.tickLower}…${fixed.tickUpper} for this pool)` : ""
        }, and mints there whatever a leg names. Omit tickLower/tickUpper.`,
      );
    }
    const tickLower = fixed?.tickLower;
    const tickUpper = fixed?.tickUpper;
    // A pre-swap mirrors the UI's allocateRow (drop minLiquidity to 0 since the post-swap split is unknown).
    let leg: AllocLeg = planAllocLeg({
      key,
      tickLower,
      tickUpper,
      sqrtPriceX96: price.sqrtPriceX96,
      amount0Desired: li.amount0Desired,
      amount1Desired: li.amount1Desired,
      floorBps: stableFloorBps(slippageBps),
    });
    if (li.preSwap && li.preSwap.swapAmountIn > 0n) {
      // The shared guard's limit; a Stable leg has no minAmountOut field for the rest of it.
      const guard = guardPreSwap({ sqrtPriceX96: price.sqrtPriceX96, feePips: key.fee, slippageBps, preSwap: li.preSwap });
      leg = {
        ...leg,
        zeroForOne: guard.zeroForOne,
        swapAmountIn: guard.swapAmountIn,
        swapPriceLimit: guard.swapPriceLimit,
        minLiquidity: 0n,
      };
    }
    return {
      leg,
      currency0: li.currency0,
      currency1: li.currency1,
      poolId: price.poolId,
      tickLower,
      tickUpper,
      sqrtPriceX96: price.sqrtPriceX96,
      warning: legWarning(leg),
    };
  }

  // Simulate (eth_call) + gas estimate. Throws SimulateError with the decoded custom-error name on revert.
  // A failed estimate after a clean simulation is not a revert (a node that caps estimates, a flaky
  // provider), so it is reported as a missing number, not thrown; `estimate: false` skips it outright.
  private async simulate(
    manager: Address,
    abi: Abi,
    functionName: string,
    args: readonly unknown[],
    { estimate = true }: { estimate?: boolean } = {},
  ) {
    // Outside the try: a missing wallet is a policy answer, not a revert to decode into "Something went wrong".
    const account = this.account;
    try {
      await this.clients.publicClient.simulateContract({
        address: manager,
        abi,
        functionName,
        args: args as unknown[],
        account,
      });
    } catch (err) {
      const { errorName, friendly, selector, reason } = decodeRevert(err);
      throw new SimulateError(errorName, friendly, selector, reason);
    }
    let gas: bigint | undefined;
    if (!estimate) return { gas };
    try {
      gas = await this.clients.publicClient.estimateContractGas({
        address: manager,
        abi,
        functionName,
        args: args as unknown[],
        account,
      });
    } catch {
      gas = undefined;
    }
    return { gas };
  }

  // Shared tail for every propose_*: simulate, stamp an intent at the current block, store it, return the
  // decoded plan + intentId for the matching execute_* call.
  private async finalize(
    entry: ManagerEntry,
    op: string,
    functionName: string,
    args: readonly unknown[],
    spend: Map<string, bigint>,
    plan: Record<string, unknown>,
    planWarnings: string[] = [],
  ) {
    const abi = this.abiFor(entry.type);
    // The block is read BEFORE the simulation, so the TTL counts from a block no later than the state
    // that was simulated — read after, a slow simulation quietly lengthened the intent's life (U11).
    const createdBlock = await this.clients.publicClient.getBlockNumber();
    const { gas } = await this.simulate(entry.address, abi, functionName, args);
    const id = computeIntentId({
      chainId: this.cfg.chainId,
      manager: entry.address,
      abi,
      functionName,
      callArgs: args,
      blockNumber: createdBlock,
    });
    const spendByToken = Object.fromEntries([...spend].map(([k, v]) => [k, v.toString()]));
    const intent: Intent = {
      id,
      op,
      manager: entry.address,
      managerType: entry.type,
      chainId: this.cfg.chainId,
      functionName,
      args,
      abi,
      createdBlock,
      spendByToken,
      summary: plan,
    };
    this.store.put(intent);
    return {
      intentId: id,
      op,
      manager: entry.address,
      managerType: entry.type,
      functionName,
      estimatedGas: gas ?? null,
      // The simulation passed but the estimate did not come back. Say so rather than hand over a bare
      // null: execute estimates again before sending, and a revert there is answered as send_reverted.
      ...(() => {
        const warnings = [
          ...planWarnings,
          ...(gas === undefined ? ["Gas estimate failed although the simulation passed; execute will estimate again before sending."] : []),
        ];
        return warnings.length ? { warnings } : {};
      })(),
      simulated: true,
      createdBlock,
      ttlBlocks: this.cfg.intentTtlBlocks,
      executeEnabled: this.cfg.execute,
      plan,
      spendByToken,
      next: this.cfg.execute
        ? `Call execute_${op} with intentId to broadcast (re-simulated first).`
        : `Execution is disabled; set "execute": true for chain ${this.cfg.chainId} in the config (get_status.configPath) to broadcast.`,
    };
  }
}
