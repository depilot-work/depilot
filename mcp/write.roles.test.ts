import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import type { ChainConfig } from "./config.js";
import { IntentStore } from "./intents.js";
import { PolicyError, PolicyGuard } from "./policy.js";
import { Writer } from "./write.js";
import { poolIdOf } from "@/lib/planner/allocate";
import { ARB_USDC, ARB_USDT, ARB_WETH, Q96, SALT, SALT2, ZERO } from "@/test/fixtures";

// The tx-path safety net the audit's M10 asked for. write.test.ts grew one hand-built harness per
// finding, each stubbing only what that finding touched, and each asked one question of one operation.
// Nothing checked that the same situation — who signs, what the oracle says — gets the same answer on
// allocate, recenter and move, which is exactly how R5 slipped through (allocate never read the
// oracle while recenter and move did). This file runs every operation through one world and a table
// of situations, and asserts the invariant that matters most: a refusal happens BEFORE the simulation
// and leaves no intent behind, and a pass reaches the simulation once, from the signer, on the right
// function. It also covers the two proposals nothing tested at all, claim and reinvest.

const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
const OTHER_OWNER = "0x3333333333333333333333333333333333333333" as Address; // the NFT holder when the signer is only an operator
const ORACLE = "0x000000000000000000000000000000000000dead" as Address;
const VOLATILE = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const STABLE = "0x4444444444444444444444444444444444444444" as Address;

const SPACING = 10;
const key = (currency0: Address, currency1: Address) => ({ currency0, currency1, fee: 500, tickSpacing: SPACING, hooks: ZERO });
const SOURCE = key(ARB_USDC, ARB_USDT);
const DEST = key(ARB_WETH, ARB_USDT); // shares USDT with the source, so a move carries something

// Both pools trade at tick 0; the feeds put the pair at tick 30 — inside the 50 bps spot bound, so an
// operator may add at all, and 30 bps from the pool, three times the 10 bps midpoint bound, so a range
// centred on the pool is one the manager refuses an operator.
const POOL_TICK = 0;
const REF = 30;

const FEES0 = 1_234n;
const FEES1 = 5_678n;
const POSITION = {
  salt: SALT, key: SOURCE, tickLower: -100, tickUpper: 100, liquidity: 1_000_000n, openedAt: 0n,
  sqrtPriceX96: Q96, amount0: 1_000_000n, amount1: 1_000_000n, fees0: FEES0, fees1: FEES1,
};
const PROTOCOL_FEE_BPS = 1000;

const cfgWith = (maxAmountPerTx: Record<string, string> = {}): ChainConfig => ({
  chainId: 42161,
  execute: true,
  managers: [
    { address: VOLATILE, type: "volatile" },
    { address: STABLE, type: "stable" },
  ],
  policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx, requireSimulate: true },
  intentTtlBlocks: 200,
});

type Ref = { tick?: number; missing?: Address[]; stale?: Address[] };

function world(opts: { owner: Address; ref?: Ref; caps?: Record<string, string> }) {
  const ref = opts.ref ?? { tick: REF };
  const reader = {
    managerOwner: vi.fn(async () => opts.owner),
    // v2.1 code: no bridge overload (task_336 reads it for a move that would leave a side idle).
    moveSupport: async () => ({ move: true, bridge: false }),
    oracleReference: vi.fn(async () => ({
      oracle: ORACLE,
      tick: ref.tick,
      tickExact: ref.tick,
      missing: ref.missing ?? [],
      stale: ref.stale ?? [],
      maxMidOffsetBps: 10,
      maxSpotDeviationBps: 50,
      maxDeviationBps: undefined,
    })),
    findPosition: vi.fn(async (_m: Address, salt: Hex) => (salt === POSITION.salt ? POSITION : undefined)),
    portfolio: async () => [],
    // The real config carries the owner; a harness without it hides any read of cfg.owner (M10).
    managerConfig: async () => ({
      owner: opts.owner,
      protocolFeeBps: PROTOCOL_FEE_BPS,
      pools: [SOURCE, DEST].map((k) => ({ key: k, sqrtPriceX96: Q96, liquidity: 10n ** 18n })),
    }),
    poolPrice: async (k: typeof SOURCE) => ({
      poolId: poolIdOf(k), hasSource: true as const, sqrtPriceX96: Q96, tick: POOL_TICK, lpFee: 500, liquidity: 10n ** 18n,
    }),
    stableRange: async () => ({ tickLower: -100, tickUpper: 100, source: "lens" as const }),
  };
  const publicClient = {
    getBlockNumber: vi.fn(async () => 1000n),
    simulateContract: vi.fn(async (_req: { address: Address; functionName: string; args: unknown[]; account: { address: Address } }) => ({ request: {} })),
    estimateContractGas: vi.fn(async () => 100_000n),
    waitForTransactionReceipt: vi.fn(async () => ({ status: "success", blockNumber: 1001n, gasUsed: 90_000n, logs: [] })),
  };
  const writeContract = vi.fn(async () => `0x${"ab".repeat(32)}` as Hex);
  const cfg = cfgWith(opts.caps);
  const store = new IntentStore();
  const writer = new Writer(
    { chain: { id: 42161 }, publicClient, walletClient: { account: { address: SIGNER }, writeContract } } as never,
    reader as never,
    cfg,
    store,
    new PolicyGuard(cfg),
  );
  return { writer, reader, publicClient, writeContract, store };
}

const outcome = async (fn: () => Promise<unknown>) => {
  try {
    return { ok: true as const, res: (await fn()) as Record<string, unknown> };
  } catch (e) {
    return { ok: false as const, reason: e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}` };
  }
};

// The three operations whose range an operator is measured on, each reduced to "propose, then tell me
// the range you built". `ticks` is the caller's explicit pair, in whatever field that tool names it.
type Op = {
  name: string;
  functionName: string;
  propose: (w: Writer, ticks?: { lower: number; upper: number }) => Promise<unknown>;
  range: (res: Record<string, unknown>) => { lower: number; upper: number };
};
const OPS: Op[] = [
  {
    name: "allocate",
    functionName: "allocate",
    propose: (w, t) =>
      w.proposeAllocate({
        manager: VOLATILE,
        legs: [{
          currency0: DEST.currency0, currency1: DEST.currency1, fee: DEST.fee, tickSpacing: SPACING,
          amount0Desired: 1_000_000n, amount1Desired: 1_000_000n,
          ...(t ? { tickLower: t.lower, tickUpper: t.upper } : {}),
        }],
      }),
    range: (res) => {
      const l = (res.plan as { legs: { tickLower: number; tickUpper: number }[] }).legs[0];
      return { lower: l.tickLower, upper: l.tickUpper };
    },
  },
  {
    name: "recenter",
    functionName: "recenter",
    propose: (w, t) => w.proposeRecenter({ manager: VOLATILE, salt: SALT, ...(t ? { newTickLower: t.lower, newTickUpper: t.upper } : {}) }),
    range: (res) => {
      const r = (res.plan as { newRange: { tickLower: number; tickUpper: number } }).newRange;
      return { lower: r.tickLower, upper: r.tickUpper };
    },
  },
  {
    name: "move",
    functionName: "moveLiquidity",
    propose: (w, t) =>
      // autoBalance: the destination trades only the USDT half, which alone mints nothing in a range
      // around the price (task_132's refusal) — the swap turns part of it into WETH.
      w.proposeMove({
        manager: VOLATILE, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, autoBalance: true,
        ...(t ? { tickLower: t.lower, tickUpper: t.upper } : {}),
      }),
    range: (res) => {
      const r = (res.plan as { to: { tickLower: number; tickUpper: number } }).to;
      return { lower: r.tickLower, upper: r.tickUpper };
    },
  },
];

// Who signs × what the oracle says × what the caller asked for → what every operation must answer.
// `owner`/`operator` is either the midpoint the built range must have, or the refusal's reason.
type Row = { situation: string; ref?: Ref; ticks?: { lower: number; upper: number }; owner: number | string; operator: number | string };
const ROWS: Row[] = [
  // The owner trades at the pool; the operator is centred on what the manager measures them against.
  { situation: "feeds agree with each other", owner: POOL_TICK, operator: REF },
  // No feed: the oracle has no opinion, the operator's call fails closed, the owner is not asked.
  { situation: "the oracle has no feed for a currency", ref: { missing: [ARB_USDT] }, owner: POOL_TICK, operator: "operator_no_oracle_feed" },
  // Past its heartbeat: the same "no opinion", for a while (U6).
  { situation: "a feed is past its heartbeat", ref: { tick: REF, stale: [ARB_USDT] }, owner: POOL_TICK, operator: "operator_oracle_stale" },
  // The caller's own range, centred on the pool — 30 bps from the reference.
  { situation: "the caller names a range on the pool", ticks: { lower: -100, upper: 100 }, owner: POOL_TICK, operator: "operator_range_off_reference" },
  // …and one centred on the reference, which an operator may have.
  { situation: "the caller names a range on the reference", ticks: { lower: -70, upper: 130 }, owner: REF, operator: REF },
];

beforeEach(() => vi.clearAllMocks());

describe.each(OPS)("propose $name — owner and operator answer the same situations the same way", (op) => {
  describe.each(ROWS)("when $situation", (row) => {
    it.each([
      { who: "owner", owner: SIGNER, expected: row.owner },
      { who: "operator", owner: OTHER_OWNER, expected: row.operator },
    ])("the $who gets $expected", async ({ who, owner, expected }) => {
      const w = world({ owner, ref: row.ref });
      const out = await outcome(() => op.propose(w.writer, row.ticks));

      if (typeof expected === "string") {
        expect(out).toEqual({ ok: false, reason: expected });
        // A refusal is only worth something if it comes before the chain is asked, and leaves nothing
        // an execute could pick up.
        expect(w.publicClient.simulateContract).not.toHaveBeenCalled();
        expect(w.store.clear()).toBe(0);
        return;
      }

      expect(out.ok, out.ok ? "" : out.reason).toBe(true);
      const res = (out as { res: Record<string, unknown> }).res;
      const { lower, upper } = op.range(res);
      expect((lower + upper) / 2).toBe(expected);
      expect(Math.abs(lower % SPACING)).toBe(0);
      expect(Math.abs(upper % SPACING)).toBe(0);
      // Exactly one simulation, of the function the intent will send, on the manager, from the signer.
      expect(w.publicClient.simulateContract).toHaveBeenCalledTimes(1);
      expect(w.publicClient.simulateContract.mock.calls[0][0]).toMatchObject({
        address: VOLATILE,
        functionName: op.functionName,
        account: { address: SIGNER },
      });
      expect(w.store.get(res.intentId as string)?.functionName).toBe(op.functionName);
      // The owner is measured against nothing, so the oracle is not even read for them.
      if (who === "owner") expect(w.reader.oracleReference).not.toHaveBeenCalled();
      else expect(w.reader.oracleReference).toHaveBeenCalled();
    });
  });

  it("refuses an unknown position or manager before anything is simulated", async () => {
    const w = world({ owner: SIGNER });
    if (op.name !== "allocate") {
      const out = await outcome(() =>
        op.name === "recenter"
          ? w.writer.proposeRecenter({ manager: VOLATILE, salt: SALT2 })
          : w.writer.proposeMove({ manager: VOLATILE, salt: SALT2, toPoolId: poolIdOf(DEST) as Hex }),
      );
      expect(out).toEqual({ ok: false, reason: "position_not_found" });
    }
    const stranger = "0x5555555555555555555555555555555555555555" as Address;
    const out = await outcome(() =>
      op.name === "allocate"
        ? w.writer.proposeAllocate({ manager: stranger, legs: [] })
        : op.name === "recenter"
          ? w.writer.proposeRecenter({ manager: stranger, salt: SALT })
          : w.writer.proposeMove({ manager: stranger, salt: SALT, toPoolId: poolIdOf(DEST) as Hex }),
    );
    expect(out.ok).toBe(false);
    expect(w.publicClient.simulateContract).not.toHaveBeenCalled();
  });
});

// Asymmetries that are deliberate, pinned so a change to them is a decision and not an accident.
describe("where the operations differ on purpose", () => {
  // A pool past the spot bound: allocate refuses up front (task_133/R5); recenter and move leave it to
  // the simulation, which names SpotPriceOutOfBounds — their balancing swap may bring the pool back
  // inside, and §5 of the audit asked for the refusal on allocate only (task_142).
  it("only allocate refuses an operator's add into a pool past the spot bound before simulating", async () => {
    const off = { tick: 100 }; // 100 ticks ≈ 100 bps from the pool, past the 50 bps spot bound
    const answers: Record<string, string> = {};
    for (const op of OPS) {
      const w = world({ owner: OTHER_OWNER, ref: off });
      const out = await outcome(() => op.propose(w.writer));
      answers[op.name] = out.ok ? "simulated" : out.reason;
    }
    expect(answers).toEqual({ allocate: "operator_spot_off_reference", recenter: "simulated", move: "simulated" });
  });

  it("recenter and move are Volatile-only, and say so before reading anything", async () => {
    const w = world({ owner: SIGNER });
    expect(await outcome(() => w.writer.proposeRecenter({ manager: STABLE, salt: SALT }))).toEqual({ ok: false, reason: "recenter_volatile_only" });
    expect(await outcome(() => w.writer.proposeMove({ manager: STABLE, salt: SALT, toPoolId: poolIdOf(DEST) as Hex }))).toEqual({
      ok: false,
      reason: "move_volatile_only",
    });
    expect(w.reader.findPosition).not.toHaveBeenCalled();
  });
});

// Claim and reinvest move only the accrued fees; the principal stays where it is. They are the ops an
// agent runs most often, and until task_149 neither proposal had a test.
describe("proposeClaimFees", () => {
  type Claim = { plan: { fees0: bigint; fees1: bigint }; spendByToken: Record<string, string>; intentId: string };

  it.each([
    { product: "volatile", manager: VOLATILE },
    { product: "stable", manager: STABLE },
  ])("on a $product manager, counts the fees and nothing of the principal", async ({ manager }) => {
    const w = world({ owner: SIGNER });
    const res = (await w.writer.proposeClaimFees({ manager, salt: SALT })) as unknown as Claim;
    expect(res.plan).toMatchObject({ fees0: FEES0, fees1: FEES1 });
    expect(res.spendByToken).toEqual({ [ARB_USDC.toLowerCase()]: FEES0.toString(), [ARB_USDT.toLowerCase()]: FEES1.toString() });
    expect(w.publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ address: manager, functionName: "claimFees", args: [SALT] });
  });

  // Claiming is not measured against the oracle — it swaps nothing and adds nothing.
  it("lets an operator claim on a manager whose oracle has no feed", async () => {
    const w = world({ owner: OTHER_OWNER, ref: { missing: [ARB_USDT] } });
    expect((await outcome(() => w.writer.proposeClaimFees({ manager: VOLATILE, salt: SALT }))).ok).toBe(true);
    expect(w.reader.oracleReference).not.toHaveBeenCalled();
  });

  it("refuses an unknown position before simulating", async () => {
    const w = world({ owner: SIGNER });
    expect(await outcome(() => w.writer.proposeClaimFees({ manager: VOLATILE, salt: SALT2 }))).toEqual({ ok: false, reason: "position_not_found" });
    expect(w.publicClient.simulateContract).not.toHaveBeenCalled();
  });

  // The per-transaction cap is enforced at execute for every op but allocate. A cap sized for the
  // principal lets a claim of the fees through; one below the fees stops it before the send.
  it("is held to the per-transaction cap at execute, by its fees", async () => {
    const roomy = world({ owner: SIGNER, caps: { [ARB_USDT.toLowerCase()]: String(POSITION.amount1 - 1n) } });
    const a = (await roomy.writer.proposeClaimFees({ manager: VOLATILE, salt: SALT })) as unknown as Claim;
    await roomy.writer.execute(a.intentId, "claim_fees");
    expect(roomy.writeContract).toHaveBeenCalledTimes(1);

    const tight = world({ owner: SIGNER, caps: { [ARB_USDT.toLowerCase()]: String(FEES1 - 1n) } });
    const b = (await tight.writer.proposeClaimFees({ manager: VOLATILE, salt: SALT })) as unknown as Claim;
    expect(await outcome(() => tight.writer.execute(b.intentId, "claim_fees"))).toEqual({ ok: false, reason: "amount_exceeds_cap" });
    expect(tight.writeContract).not.toHaveBeenCalled();
  });
});

describe("proposeReinvest", () => {
  type Reinvest = {
    plan: { protocolFeeBps: number; leg: { amount0Desired: bigint; amount1Desired: bigint; swapAmountIn: bigint; minLiquidity: bigint } };
    spendByToken: Record<string, string>;
  };

  it("is Stable-only, and refuses a Volatile manager before reading the position", async () => {
    const w = world({ owner: SIGNER });
    expect(await outcome(() => w.writer.proposeReinvest({ manager: VOLATILE, salt: SALT }))).toEqual({ ok: false, reason: "reinvest_stable_only" });
    expect(w.reader.findPosition).not.toHaveBeenCalled();
    expect(w.publicClient.simulateContract).not.toHaveBeenCalled();
  });

  it("compounds the fees net of the protocol cut, with no swap and a liquidity floor", async () => {
    const w = world({ owner: SIGNER });
    const res = (await w.writer.proposeReinvest({ manager: STABLE, salt: SALT })) as unknown as Reinvest;
    const net = (f: bigint) => (f * BigInt(10_000 - PROTOCOL_FEE_BPS)) / 10_000n;
    expect(res.plan.protocolFeeBps).toBe(PROTOCOL_FEE_BPS);
    expect(res.plan.leg).toMatchObject({ amount0Desired: net(FEES0), amount1Desired: net(FEES1), swapAmountIn: 0n });
    // The floor is what makes a reinvest safe to send at a moved price; zero would accept any mint.
    expect(res.plan.leg.minLiquidity).toBeGreaterThan(0n);
    expect(w.publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ address: STABLE, functionName: "reinvest" });
  });

  // Measured like a claim: the fees, gross — the protocol's cut leaves the manager in the same call.
  it("counts the gross fees under the cap, not the principal", async () => {
    const w = world({ owner: SIGNER });
    const res = (await w.writer.proposeReinvest({ manager: STABLE, salt: SALT })) as unknown as Reinvest;
    expect(res.spendByToken).toEqual({ [ARB_USDC.toLowerCase()]: FEES0.toString(), [ARB_USDT.toLowerCase()]: FEES1.toString() });
  });

  it("refuses an unknown position before simulating", async () => {
    const w = world({ owner: SIGNER });
    expect(await outcome(() => w.writer.proposeReinvest({ manager: STABLE, salt: SALT2 }))).toEqual({ ok: false, reason: "position_not_found" });
    expect(w.publicClient.simulateContract).not.toHaveBeenCalled();
  });
});
