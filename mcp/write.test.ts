import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Abi, Address, Hex } from "viem";
import type { ChainConfig } from "./config.js";
import { computeIntentId, IntentStore, type Intent } from "./intents.js";
import { PolicyError, PolicyGuard } from "./policy.js";
import { Writer } from "./write.js";

// execute() is the only place in this server that spends real money, and its ordering is the whole
// safety property. It used to broadcast, THEN record the op, THEN delete the intent — so anything
// thrown between the node accepting the transaction and that delete (a 429 on the response, a socket
// reset, a timeout) left the id live and uncounted while the tool reported a generic failure. The
// skill tells the agent to re-propose on failure, and a retry of a live id sends a second real
// transaction. These tests pin the fixed ordering.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const SALT = `0x${"11".repeat(32)}` as Hex;
const HASH = `0x${"ab".repeat(32)}` as Hex;
const ABI = [
  { type: "function", name: "claimFees", inputs: [{ type: "bytes32" }], outputs: [], stateMutability: "nonpayable" },
] as const satisfies Abi;

const chainCfg: ChainConfig = {
  chainId: 42161,
  execute: true,
  managers: [{ address: MANAGER, type: "volatile" }],
  policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true },
  intentTtlBlocks: 200,
};

function harness(opts: { writeContract?: () => Promise<Hex>; blockNumber?: bigint } = {}) {
  const writeContract = vi.fn(opts.writeContract ?? (async () => HASH));
  const clients = {
    chain: { id: 42161, name: "Arbitrum One" },
    publicClient: {
      getBlockNumber: vi.fn(async () => opts.blockNumber ?? 1000n),
      simulateContract: vi.fn(async () => ({ request: {} })),
      estimateContractGas: vi.fn(async () => 100_000n),
      waitForTransactionReceipt: vi.fn(async () => ({ status: "success", blockNumber: 1001n, gasUsed: 90_000n, logs: [] })),
    },
    walletClient: { account: { address: "0x1111111111111111111111111111111111111111" }, writeContract },
  };
  const store = new IntentStore();
  const policy = new PolicyGuard(chainCfg);
  const writer = new Writer(clients as never, {} as never, chainCfg, store, policy);

  const intent: Intent = {
    id: computeIntentId({ chainId: 42161, manager: MANAGER, abi: ABI as unknown as Abi, functionName: "claimFees", callArgs: [SALT], blockNumber: 1000n }),
    op: "claim_fees",
    manager: MANAGER,
    managerType: "volatile",
    chainId: 42161,
    functionName: "claimFees",
    args: [SALT],
    abi: ABI as unknown as Abi,
    createdBlock: 1000n,
    spendByToken: {},
    summary: {},
  };
  store.put(intent);
  return { writer, store, policy, intent, writeContract, clients };
}

const reasonOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (e) {
    return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${(e as Error).message}`;
  }
  return "no-throw";
};

beforeEach(() => vi.clearAllMocks());

describe("execute — the happy path", () => {
  it("broadcasts once and consumes the intent", async () => {
    const { writer, store, intent, writeContract } = harness();
    const out = await writer.execute(intent.id);
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(out.txHash).toBe(HASH);
    expect(store.get(intent.id)).toBeUndefined();
  });

  it("refuses a second execute of a consumed id", async () => {
    const { writer, intent } = harness();
    await writer.execute(intent.id);
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("intent_not_found");
  });
});

describe("execute — a failure AFTER the transaction reached the node", () => {
  it("does not send a second transaction on retry", async () => {
    // The money bug. writeContract throws, but the node may already have the transaction.
    const { writer, intent, writeContract } = harness({
      writeContract: async () => {
        throw new Error("HTTP 429 Too Many Requests");
      },
    });

    await expect(writer.execute(intent.id)).rejects.toThrow(/429/);
    expect(writeContract).toHaveBeenCalledTimes(1);

    // The agent's documented reaction to a failure is to try again. It must not get through.
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("intent_already_broadcast");
    expect(writeContract).toHaveBeenCalledTimes(1);
  });

  it("counts the op against the hourly budget even though the send failed", async () => {
    // recordOp happens BEFORE the send on purpose: over-counting an op that never landed is a cost we
    // can absorb, sending the same allocate twice is not.
    const { writer, policy, intent } = harness({
      writeContract: async () => {
        throw new Error("socket hang up");
      },
    });
    // maxOpsPerHour is 20 by default, so spend the other 19 first and let the failed send be the last.
    for (let i = 0; i < 19; i++) policy.recordOp(Date.now());
    await expect(writer.execute(intent.id)).rejects.toThrow();

    // Observed through the guard's own contract rather than its internals: with a budget of one, the
    // failed send has already spent it.
    const spent = new PolicyGuard({ ...chainCfg, policy: { ...chainCfg.policy, maxOpsPerHour: 1 } });
    expect(() => spent.requireRateLimit(Date.now())).not.toThrow(); // a fresh guard still has budget
    expect(() => policy.requireRateLimit(Date.now())).toThrow(PolicyError); // the writer's does not
  });

  it("keeps the intent for inspection rather than silently dropping it", async () => {
    const { writer, store, intent } = harness({
      writeContract: async () => {
        throw new Error("timeout");
      },
    });
    await expect(writer.execute(intent.id)).rejects.toThrow();
    expect(store.get(intent.id)?.broadcast?.at).toBeTypeOf("number");
  });
});

describe("execute — concurrency", () => {
  // Nothing in the MCP layer queues tool handlers, so an agent issuing three execute_* in one turn
  // gets three concurrent calls. Interleaved, they defeat the rate limit (all three check it against
  // the same pre-broadcast list) and hollow out simulation (each simulates a state none of the others
  // has changed yet). chain.ts justifies its nonce handling with "the server executes intents one at a
  // time"; these are what make that sentence true.

  function slowHarness(maxOpsPerHour: number) {
    let live = 0;
    let peak = 0;
    const cfg: ChainConfig = { ...chainCfg, policy: { ...chainCfg.policy, maxOpsPerHour } };
    const writeContract = vi.fn(async () => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return HASH;
    });
    const clients = {
      chain: { id: 42161, name: "Arbitrum One" },
      publicClient: {
        getBlockNumber: vi.fn(async () => 1000n),
        simulateContract: vi.fn(async () => ({ request: {} })),
        estimateContractGas: vi.fn(async () => 100_000n),
        waitForTransactionReceipt: vi.fn(async () => ({ status: "success", blockNumber: 1001n, gasUsed: 1n, logs: [] })),
      },
      walletClient: { account: { address: "0x1111111111111111111111111111111111111111" }, writeContract },
    };
    const store = new IntentStore();
    const policy = new PolicyGuard(cfg);
    const writer = new Writer(clients as never, {} as never, cfg, store, policy);

    const ids = [1, 2, 3].map((n) => {
      const salt = `0x${String(n).repeat(64)}`.slice(0, 66) as Hex;
      const id = computeIntentId({
        chainId: 42161,
        manager: MANAGER,
        abi: ABI as unknown as Abi,
        functionName: "claimFees",
        callArgs: [salt],
        blockNumber: 1000n,
      });
      store.put({
        id,
        op: "claim_fees",
        manager: MANAGER,
        managerType: "volatile",
        chainId: 42161,
        functionName: "claimFees",
        args: [salt],
        abi: ABI as unknown as Abi,
        createdBlock: 1000n,
        spendByToken: {},
        summary: {},
      });
      return id;
    });

    return { writer, ids, writeContract, peak: () => peak };
  }

  it("never has two broadcasts in flight at once", async () => {
    const h = slowHarness(20);
    await Promise.all(h.ids.map((id) => h.writer.execute(id)));
    expect(h.writeContract).toHaveBeenCalledTimes(3);
    expect(h.peak()).toBe(1);
  });

  it("cannot be raced past the ops/hour limit", async () => {
    // The concrete failure: with a budget of one, three concurrent executes used to all pass the check
    // — each reading the same empty list — and only then record.
    const h = slowHarness(1);
    const results = await Promise.allSettled(h.ids.map((id) => h.writer.execute(id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(h.writeContract).toHaveBeenCalledTimes(1);
    const refused = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(refused.every((r) => (r.reason as PolicyError).reason === "rate_limited")).toBe(true);
  });

  it("a failing execute does not wedge the queue behind it", async () => {
    const h = slowHarness(20);
    h.writeContract.mockRejectedValueOnce(new Error("boom"));
    const results = await Promise.allSettled(h.ids.map((id) => h.writer.execute(id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  });
});

describe("execute — the refusals that DO mean nothing happened", () => {
  it("refuses an unknown id", async () => {
    const { writer } = harness();
    expect(await reasonOf(() => writer.execute(`0x${"99".repeat(32)}`))).toBe("intent_not_found");
  });

  it("refuses when the op does not match the tool that was called", async () => {
    const { writer, intent } = harness();
    expect(await reasonOf(() => writer.execute(intent.id, "allocate"))).toBe("intent_op_mismatch");
  });

  it("refuses an expired intent and drops it, so the agent must re-propose", async () => {
    const { writer, store, intent } = harness({ blockNumber: 1000n + 201n });
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("intent_expired");
    expect(store.get(intent.id)).toBeUndefined();
  });

  it("refuses on a propose-only chain, without touching the wallet", async () => {
    const store = new IntentStore();
    const policy = new PolicyGuard({ ...chainCfg, execute: false });
    const writeContract = vi.fn();
    const writer = new Writer(
      { chain: { id: 42161 }, publicClient: {}, walletClient: { account: {}, writeContract } } as never,
      {} as never,
      { ...chainCfg, execute: false },
      store,
      policy,
    );
    const { intent } = harness();
    store.put(intent);
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("execute_disabled");
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("none of these mark the intent broadcast", async () => {
    // The distinction the skill relies on: expired / not-found / policy refusals mean the transaction
    // definitely did not happen. Only intent_already_broadcast means "go look at the chain".
    const { writer, store, intent } = harness();
    await reasonOf(() => writer.execute(intent.id, "allocate"));
    expect(store.get(intent.id)?.broadcast).toBeUndefined();
  });
});
