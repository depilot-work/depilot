import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  encodeErrorResult,
  EstimateGasExecutionError,
  type Abi,
  type Account,
  type Address,
  type Hex,
} from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import type { ChainConfig } from "./config.js";
import { computeIntentId, IntentStore, type Intent } from "./intents.js";
import { PolicyError, PolicyGuard } from "./policy.js";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum } from "viem/chains";
import { decodeRevert, explicitRange, GAS_HEADROOM_PCT, sentNothing, SimulateError, withHeadroom, Writer } from "./write.js";
import { estimateLiquidity, getSqrtRatioAtTick, planAllocLeg, poolIdOf } from "@/lib/planner/allocate";
import { ARB_USDC, ARB_USDT, ARB_WBTC, ARB_WETH } from "@/test/fixtures";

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

// task_129: a configured server with no wallet is now a normal state (reads work without one), so the
// Writer can be built with `walletClient: null`. The server checks for a wallet before any signing tool;
// this pins the backstop underneath it — no wallet, no broadcast, a policy reason instead of a TypeError.
describe("execute — no operator wallet", () => {
  it("refuses with no_wallet and never broadcasts", async () => {
    const { writer, intent, clients } = harness();
    const writeContract = clients.walletClient.writeContract;
    (clients as { walletClient: unknown }).walletClient = null;
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("no_wallet");
    expect(writeContract).not.toHaveBeenCalled();
    // Nothing was spent: the id is not marked broadcast, so it stays executable once a wallet exists.
    expect(intent.broadcast).toBeUndefined();
  });
});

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

// The audit's U2, M7 and M10. Every other test here stubs writeContract; the send-time revert has to go
// through viem's real local-account path, because what makes it safe to drop the id is WHERE viem
// raises it: in the gas estimate, before the signed bytes go anywhere.
describe("execute — a revert before anything was sent", () => {
  const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
  const revertData = encodeErrorResult({ abi: VolatileLPManagerAbi as Abi, errorName: "MinLiquidityNotMet", args: [1n, 2n] });

  function realWallet(onEstimate: () => unknown, onSend: () => unknown = () => HASH) {
    const methods: string[] = [];
    const transport = custom(
      {
        async request({ method }: { method: string }) {
          methods.push(method);
          switch (method) {
            case "eth_chainId":
              return "0xa4b1";
            case "eth_getTransactionCount":
              return "0x1";
            case "eth_getBlockByNumber":
              return { number: "0x10", baseFeePerGas: "0x1", timestamp: "0x1", hash: `0x${"cd".repeat(32)}`, transactions: [] };
            case "eth_maxPriorityFeePerGas":
            case "eth_gasPrice":
              return "0x1";
            case "eth_estimateGas":
              return onEstimate();
            case "eth_sendRawTransaction":
              return onSend();
            default:
              throw new Error(`unexpected ${method}`);
          }
        },
      },
      { retryCount: 0 },
    );
    const account = privateKeyToAccount(KEY);
    // The writer estimates on the public client (task_228); in production both clients share one RPC.
    const pub = createPublicClient({ chain: arbitrum, transport });
    return { wallet: createWalletClient({ account, chain: arbitrum, transport }), pub, methods };
  }

  function withWallet(wallet: ReturnType<typeof realWallet>["wallet"], pub?: ReturnType<typeof realWallet>["pub"]) {
    const h = harness();
    (h.clients as { walletClient: unknown }).walletClient = wallet;
    if (pub) h.clients.publicClient.estimateContractGas = vi.fn((args: never) => pub.estimateContractGas(args)) as never;
    return h;
  }

  it("answers send_reverted with the decoded name, sends nothing and drops the id", async () => {
    const { wallet, pub, methods } = realWallet(() => {
      throw { code: 3, message: "execution reverted", data: revertData };
    });
    const { writer, store, intent } = withWallet(wallet, pub);
    const err = await writer.execute(intent.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulateError);
    expect((err as SimulateError).code).toBe("send_reverted");
    expect((err as SimulateError).errorName).toBe("MinLiquidityNotMet");
    expect(methods).not.toContain("eth_sendRawTransaction");
    // Not left marked broadcast: a retry must not send the agent to look for a transaction that
    // never existed. The id is gone, so the answer is the one that means "re-propose".
    expect(store.get(intent.id)).toBeUndefined();
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("intent_not_found");
  });

  it("keeps the broadcast marker when the failure came after the estimate", async () => {
    // The node answered the signed transaction with an error that viem turns into a revert. Nothing
    // proves it is not in a mempool somewhere, so the id stays spent.
    const { wallet, methods } = realWallet(
      () => "0x5208",
      () => {
        throw { code: -32603, message: "execution reverted", data: revertData };
      },
    );
    const { writer, intent } = withWallet(wallet);
    const err = await writer.execute(intent.id).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(SimulateError);
    expect(methods).toContain("eth_sendRawTransaction");
    expect(await reasonOf(() => writer.execute(intent.id))).toBe("intent_already_broadcast");
  });

  it("re-simulates without a gas estimate; the one estimate before the send is the last check", async () => {
    const { writer, intent, clients } = harness();
    await writer.execute(intent.id);
    expect(clients.publicClient.simulateContract).toHaveBeenCalledTimes(1);
    expect(clients.publicClient.estimateContractGas).toHaveBeenCalledTimes(1);
  });

  it("a failing re-simulation sends nothing, marks nothing and counts nothing", async () => {
    const { writer, store, policy, intent, writeContract, clients } = harness();
    clients.publicClient.simulateContract.mockRejectedValueOnce(simulationRevert(revertData));
    const err = await writer.execute(intent.id).catch((e: unknown) => e);
    expect((err as SimulateError).code).toBe("simulation_reverted");
    expect(writeContract).not.toHaveBeenCalled();
    expect(store.get(intent.id)?.broadcast).toBeUndefined();
    // The rate limit was only checked, not spent: the whole budget is still there.
    for (let i = 0; i < chainCfg.policy.maxOpsPerHour; i++) {
      expect(() => policy.requireRateLimit(Date.now())).not.toThrow();
      policy.recordOp(Date.now());
    }
    expect(() => policy.requireRateLimit(Date.now())).toThrow(PolicyError);
  });
});

describe("sentNothing", () => {
  const estimateRevert = () =>
    new EstimateGasExecutionError(new BaseError("execution reverted"), { account: privateKeyToAccount(`0x${"01".repeat(32)}`) });

  it("holds only for a local account whose gas estimate failed", () => {
    const local = { type: "local" } as Account;
    expect(sentNothing(estimateRevert(), local)).toBe(true);
    expect(sentNothing(new ContractFunctionExecutionError(estimateRevert(), { abi: [], functionName: "x" }), local)).toBe(true);
    // A revert-shaped error by itself is not proof: viem builds one from any internal RPC error.
    expect(sentNothing(simulationRevert("0x"), local)).toBe(false);
    expect(sentNothing(new Error("socket hang up"), local)).toBe(false);
    // Through eth_sendTransaction the node estimates, and may already hold the transaction.
    expect(sentNothing(estimateRevert(), { type: "json-rpc" } as Account)).toBe(false);
  });
});

describe("finalize", () => {
  function proposer(estimate: () => Promise<bigint>) {
    const calls: string[] = [];
    const publicClient = {
      getBlockNumber: vi.fn(async () => (calls.push("block"), 1000n)),
      simulateContract: vi.fn(async () => (calls.push("simulate"), { request: {} })),
      estimateContractGas: vi.fn(estimate),
    };
    const reader = {
      findPosition: async () => ({
        salt: SALT,
        key: { currency0: MANAGER, currency1: MANAGER, fee: 500, tickSpacing: 10, hooks: MANAGER },
        tickLower: 0, tickUpper: 10, liquidity: 1n, openedAt: 0n, sqrtPriceX96: 1n << 96n,
        amount0: 0n, amount1: 0n, fees0: 5n, fees1: 7n,
      }),
    };
    const writer = new Writer(
      { chain: { id: 42161 }, publicClient, walletClient: { account: { address: "0x1111111111111111111111111111111111111111" } } } as never,
      reader as never,
      chainCfg,
      new IntentStore(),
      new PolicyGuard(chainCfg),
    );
    return { writer, calls };
  }

  it("stamps the intent with the block read before the simulation", async () => {
    const { writer, calls } = proposer(async () => 1n);
    await writer.proposeClaimFees({ manager: MANAGER, salt: SALT });
    expect(calls).toEqual(["block", "simulate"]);
  });

  it("warns when the simulation passed but the gas estimate did not", async () => {
    const { writer } = proposer(async () => {
      throw new Error("estimate capped");
    });
    const out = (await writer.proposeClaimFees({ manager: MANAGER, salt: SALT })) as { estimatedGas: unknown; warnings?: string[] };
    expect(out.estimatedGas).toBeNull();
    expect(out.warnings?.[0]).toMatch(/Gas estimate failed/);
    const fine = (await proposer(async () => 1n).writer.proposeClaimFees({ manager: MANAGER, salt: SALT })) as { warnings?: string[] };
    expect(fine.warnings).toBeUndefined();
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

// Audit 2026-09, U1. simulateContract decodes against the manager's ABI, which does not carry the
// oracle's, PositionMath's or v4 core's errors — so the agent got `errorName: undefined` and "try
// again" on exactly the reverts the skill says never to retry. The errors below are built the way viem
// builds them, against the ABI the server really passes.
function simulationRevert(data: Hex) {
  const abi = VolatileLPManagerAbi as Abi;
  const revert = new ContractFunctionRevertedError({ abi, data, functionName: "allocate" });
  return new ContractFunctionExecutionError(revert, { abi, functionName: "allocate", contractAddress: MANAGER, args: [] });
}
const ERROR_STRING = [{ type: "error", name: "Error", inputs: [{ type: "string" }] }] as const;

describe("decodeRevert names what the manager ABI does not", () => {
  it("re-decodes the oracle's SpotPriceOutOfBounds", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "SpotPriceOutOfBounds", inputs: [{ type: "uint256" }, { type: "uint256" }] }],
      errorName: "SpotPriceOutOfBounds",
      args: [1n, 2n],
    });
    const out = decodeRevert(simulationRevert(data));
    expect(out.errorName).toBe("SpotPriceOutOfBounds");
    expect(out.selector).toBe(data.slice(0, 10));
    expect(out.friendly).toMatch(/oracle reference/);
  });

  it("still names the manager's own errors", () => {
    const data = encodeErrorResult({ abi: VolatileLPManagerAbi, errorName: "MinLiquidityNotMet", args: [1n, 2n] });
    expect(decodeRevert(simulationRevert(data)).errorName).toBe("MinLiquidityNotMet");
  });

  // It used to come back as `errorName: "Error"`, with the reason itself lost.
  it("puts Error(string) in reason, not errorName", () => {
    const data = encodeErrorResult({ abi: ERROR_STRING, errorName: "Error", args: ["STF"] });
    const out = decodeRevert(simulationRevert(data));
    expect(out.errorName).toBeUndefined();
    expect(out.reason).toBe("STF");
  });

  it("keeps the selector of what nothing can name", () => {
    const out = decodeRevert(simulationRevert("0xdeadbeef"));
    expect(out.errorName).toBeUndefined();
    expect(out.selector).toBe("0xdeadbeef");
  });

  // An empty revert used to surface viem's message as the errorName.
  it("a revert with no data has no errorName", () => {
    const out = decodeRevert(simulationRevert("0x"));
    expect(out.errorName).toBeUndefined();
  });

  it("execute raises SimulateError carrying the name and selector", async () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "SpotPriceOutOfBounds", inputs: [{ type: "uint256" }, { type: "uint256" }] }],
      errorName: "SpotPriceOutOfBounds",
      args: [1n, 2n],
    });
    const { writer, intent, clients, writeContract } = harness();
    clients.publicClient.simulateContract.mockRejectedValueOnce(simulationRevert(data));
    const err = await writer.execute(intent.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulateError);
    expect(err).toMatchObject({ errorName: "SpotPriceOutOfBounds", selector: data.slice(0, 10) });
    expect(writeContract).not.toHaveBeenCalled();
  });
});

// propose_move refusals that happen before any transaction is built.
//
// A move funds its add out of what the source position frees and nothing else. Aimed at a pool with no
// currency in common it can only owe a token the manager does not hold — which is how the 2026-09-10
// attempt reached the chain and reverted. These are policy reasons, not simulation failures: they are
// knowable from the manager's own configuration.
describe("proposeMove refuses what cannot be funded", () => {
  const USDC = ARB_USDC;
  const USDT = ARB_USDT;
  const WBTC = ARB_WBTC;
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
  const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
  const poolKey = (c0: Address, c1: Address) => ({ currency0: c0, currency1: c1, fee: 500, tickSpacing: 10, hooks: ZERO_ADDR });

  const SOURCE = poolKey(USDC, USDT);
  const FOREIGN = poolKey(WBTC, "0x1111111111111111111111111111111111111111" as Address);
  const SHARED = poolKey(USDT, "0x2222222222222222222222222222222222222222" as Address);

  function moveWriter(opts: {
    pools: ReturnType<typeof poolKey>[];
    hasSource?: boolean;
    /** Signer is the NFT owner unless an operator address is given. */
    owner?: Address;
    /** Oracle reference for the destination; undefined `tick` mimics an unreadable feed. */
    ref?: { tick?: number; missing?: Address[]; maxMidOffsetBps?: number };
    /** The code behind the manager: v2.2 has the bridge overload, v2.1 does not. Default v2.1. */
    bridge?: boolean;
    /** Feeds the oracle lacks, per pool: lets a test break the bridge pool's pricing alone. */
    missingFor?: (key: ReturnType<typeof poolKey>) => Address[];
    simulate?: (args: { functionName: string; args: readonly unknown[] }) => void;
    /** Idle balances of managed currencies (`managerConfig().managed`). */
    idle?: { currency: Address; idle: bigint }[];
  }) {
    const reader = {
      async managerOwner() {
        return opts.owner ?? SIGNER;
      },
      async moveSupport() {
        return { move: true, bridge: !!opts.bridge };
      },
      async oracleReference(_m: Address, key: ReturnType<typeof poolKey>) {
        return {
          tick: opts.ref?.tick ?? 0,
          missing: opts.missingFor?.(key) ?? opts.ref?.missing ?? [],
          maxMidOffsetBps: opts.ref?.maxMidOffsetBps ?? 10,
          oracle: "0x000000000000000000000000000000000000dead" as Address,
        };
      },
      async findPosition() {
        return {
          salt: SALT,
          key: SOURCE,
          tickLower: -60,
          tickUpper: 60,
          liquidity: 1_000_000n,
          openedAt: 0n,
          sqrtPriceX96: 1n << 96n,
          amount0: 1_000_000n,
          amount1: 1_000_000n,
          fees0: 0n,
          fees1: 0n,
        };
      },
      async managerConfig() {
        // The real config carries the owner; a harness without it hid any read of cfg.owner (M10).
        return {
          owner: opts.owner ?? SIGNER,
          managed: opts.idle ?? [],
          pools: opts.pools.map((key) => ({ key, sqrtPriceX96: 1n << 96n, liquidity: 10n ** 12n })),
        };
      },
      async poolPrice() {
        return opts.hasSource === false
          ? { poolId: "0x" as Hex, hasSource: false as const, sqrtPriceX96: 0n, tick: 0, lpFee: 0, liquidity: undefined }
          : { poolId: "0x" as Hex, hasSource: true as const, sqrtPriceX96: 1n << 96n, tick: 0, lpFee: 500, liquidity: 10n ** 12n };
      },
    };
    const store = new IntentStore();
    const publicClient = {
      getBlockNumber: async () => 1000n,
      simulateContract: async (a: { functionName: string; args: readonly unknown[] }) => {
        opts.simulate?.(a);
        return { request: {} };
      },
      estimateContractGas: async () => 100_000n,
    };
    return new Writer(
      { chain: { id: 42161 }, publicClient, walletClient: { account: { address: SIGNER } } } as never,
      reader as never,
      chainCfg,
      store,
      new PolicyGuard(chainCfg),
    );
  }

  const idOf = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };

  it("refuses a destination that shares no currency with the position, on a manager that cannot bridge", async () => {
    // Even with a pool that would connect them: a v2.1 clone has no four-argument moveLiquidity.
    const writer = moveWriter({ pools: [SOURCE, FOREIGN, poolKey(USDC, WBTC)] });
    const toPoolId = poolIdOf(FOREIGN) as Hex;
    expect(await idOf(() => writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId }))).toBe("move_no_shared_currency");
  });

  // task_058: the same destination on a v2.2 manager, through USDC/WBTC.
  describe("on a v2.2 manager (bridge overload)", () => {
    const BRIDGE = poolKey(USDC, WBTC);
    const toPoolId = poolIdOf(FOREIGN) as Hex;

    it("bridges and encodes the four-argument moveLiquidity", async () => {
      let sent: { functionName: string; args: readonly unknown[] } | undefined;
      const writer = moveWriter({ pools: [SOURCE, FOREIGN, BRIDGE], bridge: true, simulate: (a) => (sent = a) });
      const res = (await writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId, autoBalance: true })) as unknown as {
        plan: { bridge: { poolId: Hex; sell: Address; buy: Address; amountIn: bigint; minOut: bigint }; idle: { amount1: bigint } };
        spendByToken: Record<string, string>;
      };
      expect(res.plan.bridge.poolId).toBe(poolIdOf(BRIDGE));
      expect(res.plan.bridge.sell.toLowerCase()).toBe(USDC.toLowerCase());
      expect(res.plan.bridge.buy.toLowerCase()).toBe(WBTC.toLowerCase());
      // Never more than the position frees of USDC.
      expect(res.plan.bridge.amountIn).toBeLessThanOrEqual(1_000_000n);
      // USDT is not bridged and stays idle.
      expect(res.plan.idle.amount1).toBe(1_000_000n);
      expect(sent?.functionName).toBe("moveLiquidity");
      expect(sent?.args).toHaveLength(4);
      const bridgeArg = sent!.args[3] as { poolId: Hex; amountIn: bigint };
      expect(bridgeArg.poolId).toBe(poolIdOf(BRIDGE));
      // The cap still sees the principal the source frees.
      expect(res.spendByToken[USDC.toLowerCase()]).toBe("1000000");
    });

    it("bridges the side a sharing destination does not trade, through the source pool (task_336)", async () => {
      // USDC/USDT → USDT/X shares USDT. The USDC side used to be left idle; the source pool itself sells
      // it for USDT after the pull — the WETH/USDC → ETH/USDC case of a manager mixing ETH and WETH.
      let sent: { args: readonly unknown[] } | undefined;
      const writer = moveWriter({ pools: [SOURCE, SHARED, BRIDGE], bridge: true, simulate: (a) => (sent = a) });
      const r = (await writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(SHARED) as Hex, autoBalance: true })) as {
        plan: { bridge?: { poolId: Hex; sell: Address; buy: Address } };
      };
      expect(sent?.args).toHaveLength(4);
      expect(r.plan.bridge?.poolId).toBe(poolIdOf(SOURCE));
      expect(r.plan.bridge?.sell.toLowerCase()).toBe(USDC.toLowerCase());
      expect(r.plan.bridge?.buy.toLowerCase()).toBe(USDT.toLowerCase());
    });

    it("bridges idle of the unshared currency with the freed side (task_337)", async () => {
      let sent: { args: readonly unknown[] } | undefined;
      const writer = moveWriter({ pools: [SOURCE, SHARED, BRIDGE], bridge: true, idle: [{ currency: USDC, idle: 400_000n }], simulate: (a) => (sent = a) });
      const r = (await writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(SHARED) as Hex, autoBalance: true })) as {
        plan: { bridge?: { amountIn: bigint } };
      };
      expect(sent?.args).toHaveLength(4);
      expect(r.plan.bridge!.amountIn).toBeGreaterThan(1_000_000n);
    });

    it("keeps the three-argument form for a sharing destination on a manager without the overload", async () => {
      let sent: { args: readonly unknown[] } | undefined;
      const writer = moveWriter({ pools: [SOURCE, SHARED, BRIDGE], bridge: false, simulate: (a) => (sent = a) });
      await writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(SHARED) as Hex, autoBalance: true });
      expect(sent?.args).toHaveLength(3);
    });

    it("answers move_no_bridge_pool when no configured pool connects the two", async () => {
      const writer = moveWriter({ pools: [SOURCE, FOREIGN], bridge: true });
      expect(await idOf(() => writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId }))).toBe("move_no_bridge_pool");
    });

    it("refuses an operator whose oracle cannot price the bridge pool, before simulating", async () => {
      let simulated = false;
      const writer = moveWriter({
        pools: [SOURCE, FOREIGN, BRIDGE],
        bridge: true,
        owner: "0x3333333333333333333333333333333333333333" as Address,
        missingFor: (k) => (poolIdOf(k) === poolIdOf(BRIDGE) ? [WBTC] : []),
        simulate: () => (simulated = true),
      });
      let err: unknown;
      try {
        await writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId, autoBalance: true });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(PolicyError);
      expect((err as PolicyError).reason).toBe("operator_no_oracle_feed");
      expect((err as PolicyError).message).toMatch(/^Bridge pool /);
      expect(simulated).toBe(false);
    });

    it("lets the owner bridge without asking the oracle", async () => {
      const writer = moveWriter({
        pools: [SOURCE, FOREIGN, BRIDGE],
        bridge: true,
        missingFor: () => [WBTC],
      });
      expect(await idOf(() => writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId, autoBalance: true }))).toBe("no-error");
    });
  });

  it("refuses a destination whose live price cannot be read, rather than sizing against the source's", async () => {
    const writer = moveWriter({ pools: [SOURCE, SHARED], hasSource: false });
    const toPoolId = poolIdOf(SHARED) as Hex;
    expect(await idOf(() => writer.proposeMove({ manager: MANAGER, salt: SALT, toPoolId }))).toBe(
      "move_destination_price_unavailable",
    );
  });
});

// An operator's range is measured against the oracle reference, not the pool (task_054), and the two
// disagree exactly when a move is worth making. The dApp has centred on the reference since task_091;
// this server centred on the pool tick and the manager answered PositionOffReference.
describe("proposeMove centres an operator's range on the oracle reference", () => {
  const USDC = ARB_USDC;
  const USDT = ARB_USDT;
  const SPARE = "0x2222222222222222222222222222222222222222" as Address;
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
  const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
  const OTHER_OWNER = "0x3333333333333333333333333333333333333333" as Address; // an owner that is not the signer
  const pk = (c0: Address, c1: Address) => ({ currency0: c0, currency1: c1, fee: 500, tickSpacing: 10, hooks: ZERO_ADDR });
  const SOURCE = pk(USDC, USDT);
  const DEST = pk(USDT, SPARE);

  // The destination pool sits at tick 0; the oracle says the pair really trades at 600.
  const REF_TICK = 600;

  function writerFor(opts: { owner: Address; ref?: { tick?: number; missing?: Address[]; maxMidOffsetBps?: number } }) {
    const reader = {
      async managerOwner() {
        return opts.owner;
      },
      async moveSupport() {
        return { move: true, bridge: false };
      },
      async oracleReference() {
        return {
          tick: opts.ref?.tick,
          missing: opts.ref?.missing ?? [],
          maxMidOffsetBps: opts.ref?.maxMidOffsetBps ?? 10,
          oracle: "0x000000000000000000000000000000000000dead" as Address,
        };
      },
      async findPosition() {
        return {
          salt: SALT, key: SOURCE, tickLower: -100, tickUpper: 100, liquidity: 1_000_000n, openedAt: 0n,
          sqrtPriceX96: 1n << 96n, amount0: 1_000_000n, amount1: 1_000_000n, fees0: 0n, fees1: 0n,
        };
      },
      async managerConfig() {
        // proposeMove reads the owner off the config it already fetched; proposeRecenter reads it
        // directly. Both have to see the same answer.
        return { owner: opts.owner, pools: [SOURCE, DEST].map((key) => ({ key, sqrtPriceX96: 1n << 96n, liquidity: 10n ** 12n })) };
      },
      async poolPrice() {
        return { poolId: "0x" as Hex, hasSource: true as const, sqrtPriceX96: 1n << 96n, tick: 0, lpFee: 500, liquidity: 10n ** 12n };
      },
    };
    return new Writer(
      {
        chain: { id: 42161 },
        publicClient: { getBlockNumber: async () => 1000n, simulateContract: async () => ({ request: {} }), estimateContractGas: async () => 100_000n },
        walletClient: { account: { address: SIGNER } },
      } as never,
      reader as never,
      chainCfg,
      new IntentStore(),
      new PolicyGuard(chainCfg),
    );
  }

  const move = (w: Writer) => w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex });
  const reason = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };

  it("builds an operator's default range around the reference, not the pool tick", async () => {
    const res = (await move(writerFor({ owner: OTHER_OWNER, ref: { tick: REF_TICK } }))) as unknown as { plan: { to: { tickLower: number; tickUpper: number } } };
    const mid = (res.plan.to.tickLower + res.plan.to.tickUpper) / 2;
    expect(mid).toBe(REF_TICK);
  });

  // task_130. A reference between two multiples of the spacing used to be unreachable: the builder
  // only produced even spacing counts, whose midpoints sit a whole spacing apart, so the default range
  // was refused by the very bound it exists to satisfy. `REF_TICK + 5` on spacing 10 is that case.
  it("reaches a reference sitting between two multiples of the spacing", async () => {
    const offGrid = REF_TICK + 5;
    const w = writerFor({ owner: OTHER_OWNER, ref: { tick: offGrid, maxMidOffsetBps: 10 } });
    const res = (await move(w)) as unknown as { plan: { to: { tickLower: number; tickUpper: number } } };
    const { tickLower, tickUpper } = res.plan.to;
    expect((tickLower + tickUpper) / 2).toBe(offGrid);
    expect(tickLower % 10).toBe(0);
    expect(tickUpper % 10).toBe(0);
  });

  // The owner is not measured against the oracle, so moving their range off the price they are about
  // to trade at would cost them for nothing.
  it("leaves the owner's range on the pool price", async () => {
    // Around the price the range wants both sides and the move carries only USDT, so it needs the
    // balancing swap — without it the add would mint nothing (task_132, next test).
    const w = writerFor({ owner: SIGNER, ref: { tick: REF_TICK } });
    const res = (await w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, autoBalance: true })) as unknown as { plan: { to: { tickLower: number; tickUpper: number } } };
    const mid = (res.plan.to.tickLower + res.plan.to.tickUpper) / 2;
    expect(mid).toBe(0);
  });

  // task_132. One side carried, a range straddling the price, no swap: the contract would size zero
  // liquidity and revert `ZeroLiquidity`. The agent gets a policy answer that says how to fix it.
  it("refuses a move that would mint zero liquidity, and points at autoBalance", async () => {
    const w = writerFor({ owner: SIGNER, ref: { tick: REF_TICK } });
    expect(await reason(() => move(w))).toBe("move_zero_liquidity");
  });

  it("refuses an operator's move into a pool the oracle has no feed for", async () => {
    const w = writerFor({ owner: OTHER_OWNER, ref: { missing: [SPARE] } });
    expect(await reason(() => move(w))).toBe("operator_no_oracle_feed");
  });

  // The same refusal the chain would give, before the gas: a caller-supplied range too far off.
  it("refuses caller ticks whose midpoint is past the bound", async () => {
    const w = writerFor({ owner: OTHER_OWNER, ref: { tick: REF_TICK, maxMidOffsetBps: 10 } });
    const r = await reason(() =>
      w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, tickLower: -100, tickUpper: 100 }),
    );
    expect(r).toBe("operator_range_off_reference");
  });

  it("accepts caller ticks that do sit on the reference", async () => {
    const w = writerFor({ owner: OTHER_OWNER, ref: { tick: REF_TICK, maxMidOffsetBps: 10 } });
    expect(await reason(() =>
      w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, tickLower: REF_TICK - 100, tickUpper: REF_TICK + 100 }),
    )).toBe("no-error");
  });
});

// The audit's R4. Every pre-swap this server builds or accepts is bounded by the leg's own price limit
// and, for an operator, by the oracle's spot bound — the Recenter modal, the allocate row and this
// server each used to apply a different subset, and every path missing one reverted for it.
describe("pre-swaps are bounded the same way on every path", () => {
  const USDC = ARB_USDC;
  const USDT = ARB_USDT;
  const SPARE = "0x2222222222222222222222222222222222222222" as Address;
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
  const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
  const OTHER_OWNER = "0x3333333333333333333333333333333333333333" as Address;
  const pk = (c0: Address, c1: Address) => ({ currency0: c0, currency1: c1, fee: 500, tickSpacing: 10, hooks: ZERO_ADDR });
  const SOURCE = pk(USDC, USDT);
  const DEST = pk(USDT, SPARE);
  // One-sided position, all USDT — the currency the destination trades too — so all of it needs
  // rebalancing into a range around the price.
  const POSITION = {
    salt: SALT, key: SOURCE, tickLower: -100, tickUpper: 100, liquidity: 1_000_000n, openedAt: 0n,
    sqrtPriceX96: 1n << 96n, amount0: 0n, amount1: 2_000_000n, fees0: 0n, fees1: 0n,
  };

  function writerFor(opts: { owner: Address; poolLiquidity: bigint; spot?: number }) {
    const reader = {
      managerOwner: async () => opts.owner,
      oracleStatus: async () => ({ maxSpotDeviationBps: opts.spot ?? 0 }),
      oracleReference: async () => ({
        tick: 0,
        missing: [],
        maxMidOffsetBps: 10,
        maxSpotDeviationBps: opts.spot,
        oracle: "0x000000000000000000000000000000000000dead" as Address,
      }),
      findPosition: async () => POSITION,
      portfolio: async () => [],
      managerConfig: async () => ({ owner: opts.owner, pools: [SOURCE, DEST].map((key) => ({ key, sqrtPriceX96: 1n << 96n, liquidity: opts.poolLiquidity })) }),
      poolPrice: async () => ({ poolId: poolIdOf(DEST), hasSource: true as const, sqrtPriceX96: 1n << 96n, tick: 0, lpFee: 500, liquidity: opts.poolLiquidity }),
    };
    return new Writer(
      {
        chain: { id: 42161 },
        publicClient: { getBlockNumber: async () => 1000n, simulateContract: async () => ({ request: {} }), estimateContractGas: async () => 100_000n },
        walletClient: { account: { address: SIGNER } },
      } as never,
      reader as never,
      chainCfg,
      new IntentStore(),
      new PolicyGuard(chainCfg),
    );
  }
  type Plan = { plan: { swapClamped: boolean; params: { swapAmountIn?: bigint; add?: { swapAmountIn: bigint } } } };
  const recenter = async (w: Writer) => ((await w.proposeRecenter({ manager: MANAGER, salt: SALT, autoBalance: true })) as unknown as Plan).plan;
  const move = async (w: Writer) =>
    ((await w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, autoBalance: true })) as unknown as Plan).plan;
  const reason = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };
  // Deep enough that nothing binds; thin enough that the ~1e6 rebalance moves the price by percent.
  const DEEP = 10n ** 15n;
  const THIN = 10n ** 8n;

  it("leaves a recenter's swap alone in a deep pool", async () => {
    expect((await recenter(writerFor({ owner: SIGNER, poolLiquidity: DEEP }))).swapClamped).toBe(false);
  });

  it("cuts an owner's recenter swap at its own price limit", async () => {
    const deep = await recenter(writerFor({ owner: SIGNER, poolLiquidity: DEEP }));
    const thin = await recenter(writerFor({ owner: SIGNER, poolLiquidity: THIN }));
    expect(thin.swapClamped).toBe(true);
    expect(thin.params.swapAmountIn!).toBeLessThan(deep.params.swapAmountIn!);
  });

  it("cuts an operator's recenter swap further, at the oracle's spot bound", async () => {
    const owner = await recenter(writerFor({ owner: SIGNER, poolLiquidity: THIN, spot: 20 }));
    const op = await recenter(writerFor({ owner: OTHER_OWNER, poolLiquidity: THIN, spot: 20 }));
    expect(op.swapClamped).toBe(true);
    expect(op.params.swapAmountIn!).toBeLessThan(owner.params.swapAmountIn!);
  });

  it("passes the spot bound to an operator's move", async () => {
    const owner = await move(writerFor({ owner: SIGNER, poolLiquidity: THIN, spot: 20 }));
    const op = await move(writerFor({ owner: OTHER_OWNER, poolLiquidity: THIN, spot: 20 }));
    expect(op.swapClamped).toBe(true);
    expect(op.params.add!.swapAmountIn).toBeLessThan(owner.params.add!.swapAmountIn);
  });

  it("refuses an explicit pre-swap the pool cannot absorb, rather than simulating the revert", async () => {
    const w = writerFor({ owner: SIGNER, poolLiquidity: THIN });
    const preSwap = { zeroForOne: false, swapAmountIn: 1_000_000n };
    expect(await reason(() => w.proposeRecenter({ manager: MANAGER, salt: SALT, preSwap }))).toBe("pre_swap_too_large");
    expect(await reason(() => w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, preSwap }))).toBe("pre_swap_too_large");
    // A small one is taken as given.
    expect(await reason(() => w.proposeRecenter({ manager: MANAGER, salt: SALT, preSwap: { zeroForOne: false, swapAmountIn: 1_000n } }))).toBe("no-error");
  });

  // A lone tick used to be dropped without a word and the range auto-centred (the audit's U10).
  it("refuses a lone or off-grid tick on recenter and move instead of ignoring it", async () => {
    const w = writerFor({ owner: SIGNER, poolLiquidity: DEEP });
    expect(await reason(() => w.proposeRecenter({ manager: MANAGER, salt: SALT, newTickLower: -200 }))).toBe("invalid_range");
    expect(await reason(() => w.proposeRecenter({ manager: MANAGER, salt: SALT, newTickLower: -205, newTickUpper: 200 }))).toBe("invalid_range");
    expect(await reason(() => w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, tickUpper: 200 }))).toBe("invalid_range");
    expect(await reason(() => w.proposeRecenter({ manager: MANAGER, salt: SALT, newTickLower: -200, newTickUpper: 200 }))).toBe("no-error");
  });

  it("measures an operator's allocate pre-swap against the spot bound, and the owner's only against the price limit", async () => {
    const leg = {
      currency0: DEST.currency0, currency1: DEST.currency1, fee: DEST.fee, tickSpacing: DEST.tickSpacing,
      amount0Desired: 100_000n, amount1Desired: 100_000n,
      // ~0.6 % of price in this pool: inside the owner's ~1 % limit, past a 20 bps spot bound.
      preSwap: { zeroForOne: true, swapAmountIn: 300_000n },
    };
    const alloc = (owner: Address) => reason(() => writerFor({ owner, poolLiquidity: THIN, spot: 20 }).proposeAllocate({ manager: MANAGER, legs: [leg] }));
    expect(await alloc(SIGNER)).toBe("no-error");
    expect(await alloc(OTHER_OWNER)).toBe("pre_swap_too_large");
  });

  // The audit's M6. Recenter counted the principal AND the swap that sells part of it; move counted the
  // haircut add in the destination's slots plus its swap. The cap measures principal in motion, so a
  // full move weighs at least what a recenter of the same position does — never less on any token.
  it("weighs a full move at least as much as a recenter of the same position", async () => {
    type Spent = { spendByToken: Record<string, string> };
    const w = writerFor({ owner: SIGNER, poolLiquidity: DEEP });
    const rec = (await w.proposeRecenter({ manager: MANAGER, salt: SALT, autoBalance: true })) as unknown as Spent & Plan;
    const mov = (await w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, autoBalance: true })) as unknown as Spent & Plan;
    // Both did swap — otherwise the double count this pins would not have shown.
    expect(rec.plan.params.swapAmountIn!).toBeGreaterThan(0n);
    expect(mov.plan.params.add!.swapAmountIn).toBeGreaterThan(0n);
    const principal = { [USDC.toLowerCase()]: "0", [USDT.toLowerCase()]: "2000000" };
    expect(rec.spendByToken).toEqual(principal);
    // The carried side is the principal, not principal plus the swap that sells part of it.
    expect(mov.spendByToken[USDT.toLowerCase()]).toBe("2000000");
    expect(mov.spendByToken[USDC.toLowerCase()]).toBe("0");
  });

  // Review of M6: measuring only the source principal named only the source pool's currencies, so a
  // cap on a token the destination alone trades — what the pre-swap buys and the add deploys — was
  // silently skipped. SPARE is that token here.
  it("counts the destination-only token a move buys, so a cap on it still applies", async () => {
    const w = writerFor({ owner: SIGNER, poolLiquidity: DEEP });
    const mov = (await w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, autoBalance: true })) as unknown as {
      spendByToken: Record<string, string>;
      plan: Plan["plan"] & { params: { add: { amount1Desired: bigint } } };
    };
    const bought = BigInt(mov.spendByToken[SPARE.toLowerCase()] ?? "0");
    expect(bought).toBeGreaterThan(0n);
    expect(bought).toBe(mov.plan.params.add.amount1Desired);
    const guard = new PolicyGuard({ ...chainCfg, policy: { ...chainCfg.policy, maxAmountPerTx: { [SPARE.toLowerCase()]: "1" } } });
    const spend = new Map(Object.entries(mov.spendByToken).map(([k, v]) => [k, BigInt(v)] as const));
    expect(() => guard.requireAmountsWithinCap(spend)).toThrow(PolicyError);
  });

  it("counts a partial move as the share of principal it frees", async () => {
    const w = writerFor({ owner: SIGNER, poolLiquidity: DEEP });
    const mov = (await w.proposeMove({ manager: MANAGER, salt: SALT, toPoolId: poolIdOf(DEST) as Hex, liquidity: 250_000n, autoBalance: true })) as unknown as {
      spendByToken: Record<string, string>;
    };
    expect(mov.spendByToken[USDT.toLowerCase()]).toBe("500000");
  });
});

// The audit's R5. An operator's allocate built its default band around the pool tick, and an even count
// of spacings put the midpoint on a multiple of the spacing next to it — up to half a spacing, 30 ticks
// at spacing 60, from even a reference the pool agrees with. The manager answered PositionOffReference
// to the very range this server picked. Allocate now shares recenter's and move's operator context.
describe("proposeAllocate centres an operator's new range on the oracle reference", () => {
  const USDC = ARB_USDC;
  const WETH = ARB_WETH;
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
  const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
  const OTHER_OWNER = "0x3333333333333333333333333333333333333333" as Address;
  const STABLE_MGR = "0x4444444444444444444444444444444444444444" as Address;
  const SPACING = 60;
  const KEY = { currency0: USDC, currency1: WETH, fee: 3000, tickSpacing: SPACING, hooks: ZERO_ADDR };
  const cfg: ChainConfig = {
    ...chainCfg,
    managers: [
      { address: MANAGER, type: "volatile" },
      { address: STABLE_MGR, type: "stable" },
    ],
  };

  function writerFor(opts: {
    owner: Address;
    poolTick: number;
    ref?: {
      tick?: number;
      missing?: Address[];
      stale?: Address[];
      maxMidOffsetBps?: number;
      maxSpotDeviationBps?: number;
      maxDeviationBps?: number;
    };
    positions?: { salt: Hex; tickLower: number; tickUpper: number }[];
  }) {
    const reader = {
      managerOwner: async () => opts.owner,
      oracleReference: vi.fn(async () => ({
        tick: opts.ref?.tick,
        missing: opts.ref?.missing ?? [],
        stale: opts.ref?.stale ?? [],
        maxMidOffsetBps: opts.ref?.maxMidOffsetBps ?? 10,
        maxSpotDeviationBps: opts.ref?.maxSpotDeviationBps ?? 50,
        maxDeviationBps: opts.ref?.maxDeviationBps,
        oracle: "0x000000000000000000000000000000000000dead" as Address,
      })),
      portfolio: async () =>
        (opts.positions ?? []).map((p) => ({
          ...p, key: KEY, liquidity: 1_000_000n, openedAt: 0n, sqrtPriceX96: 1n << 96n,
          amount0: 1n, amount1: 1n, fees0: 0n, fees1: 0n,
        })),
      // The price agrees with the tick: the spot check reads √P itself now (task_145), not the floored
      // slot0 tick, and this fixture used to pair every tick with price 1.
      poolPrice: async () => ({
        poolId: poolIdOf(KEY), hasSource: true as const, sqrtPriceX96: getSqrtRatioAtTick(opts.poolTick), tick: opts.poolTick, lpFee: 3000, liquidity: 10n ** 18n,
      }),
      // A Stable leg's range is the pool's fixed one; these tests are about the spot check, not the floor.
      stableRange: async () => undefined,
    };
    const writer = new Writer(
      {
        chain: { id: 42161 },
        publicClient: { getBlockNumber: async () => 1000n, simulateContract: async () => ({ request: {} }), estimateContractGas: async () => 100_000n },
        walletClient: { account: { address: SIGNER } },
      } as never,
      reader as never,
      cfg,
      new IntentStore(),
      new PolicyGuard(cfg),
    );
    return { writer, reader };
  }
  const leg = (extra: Partial<Parameters<Writer["proposeAllocate"]>[0]["legs"][number]> = {}) => ({
    currency0: USDC, currency1: WETH, fee: 3000, tickSpacing: SPACING, amount0Desired: 1_000_000n, amount1Desired: 1_000_000n, ...extra,
  });
  type Plan = { plan: { legs: { tickLower: number; tickUpper: number; topUp?: boolean }[] } };
  const allocate = async (w: Writer, l = leg(), manager = MANAGER) =>
    ((await w.proposeAllocate({ manager, legs: [l] })) as unknown as Plan).plan.legs[0];
  const reason = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };

  // Pool and reference agree to the tick, and the tick sits half a spacing off the grid: the old
  // even-count band had its midpoint 30 ticks (≈30 bps) away and was refused.
  it("puts the midpoint on the reference even when the pool agrees with it off the grid", async () => {
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 30, ref: { tick: 30 } });
    const l = await allocate(writer);
    expect((l.tickLower + l.tickUpper) / 2).toBe(30);
    expect(Math.abs(l.tickLower % SPACING)).toBe(0);
    expect(Math.abs(l.tickUpper % SPACING)).toBe(0);
  });

  // Inside the spot bound, so the add is allowed at all; the range still follows the reference.
  it("centres on the reference, not the pool, when the two disagree", async () => {
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 0, ref: { tick: 150, maxSpotDeviationBps: 200 } });
    const l = await allocate(writer);
    expect((l.tickLower + l.tickUpper) / 2).toBe(150);
  });

  it("leaves the owner's band on the pool and never reads the oracle for it", async () => {
    const { writer, reader } = writerFor({ owner: SIGNER, poolTick: 30, ref: { tick: 5000 } });
    const l = await allocate(writer);
    expect(l).toMatchObject({ tickLower: 60 - 100 * SPACING, tickUpper: 60 + 100 * SPACING });
    expect(reader.oracleReference).not.toHaveBeenCalled();
  });

  it("refuses an operator's allocate into a pool the oracle has no feed for", async () => {
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 0, ref: { missing: [WETH] } });
    expect(await reason(() => allocate(writer))).toBe("operator_no_oracle_feed");
  });

  it("refuses caller ticks whose midpoint is past the bound", async () => {
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 0, ref: { tick: 0 } });
    expect(await reason(() => allocate(writer, leg({ tickLower: 600, tickUpper: 1200 })))).toBe("operator_range_off_reference");
  });

  // Adoption matches by overlap, so it can pick a position that drifted off the reference since it
  // opened. The top-up keeps that position's range, and the manager measures it like any other add.
  it("refuses to top up an adopted position that sits off the reference, and points at recenter", async () => {
    // ±100 spacings shifted by 5 spacings: overlap 0.95 with the reference-centred band, midpoint 300
    // ticks (≈3 %) from the reference.
    const drifted = { salt: SALT, tickLower: -5700, tickUpper: 6300 };
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 0, ref: { tick: 0 }, positions: [drifted] });
    expect(await reason(() => allocate(writer))).toBe("operator_position_off_reference");
    // The owner is not measured, so the same adoption is a normal top-up.
    const owner = writerFor({ owner: SIGNER, poolTick: 0, ref: { tick: 0 }, positions: [drifted] });
    expect(await allocate(owner.writer)).toMatchObject({ topUp: true, tickLower: -5700, tickUpper: 6300 });
  });

  it("tops up an adopted position that does sit on the reference", async () => {
    const onRef = { salt: SALT, tickLower: -6000, tickUpper: 6000 };
    const { writer } = writerFor({ owner: OTHER_OWNER, poolTick: 0, ref: { tick: 0 }, positions: [onRef] });
    expect(await allocate(writer)).toMatchObject({ topUp: true, tickLower: -6000, tickUpper: 6000 });
  });

  // The spot check runs on every operator add, Stable's included (StableLPManager._addLiquidity).
  it("refuses an operator's add into a pool trading past the spot bound, on both products", async () => {
    const off = { owner: OTHER_OWNER, poolTick: 100, ref: { tick: 0, maxSpotDeviationBps: 50 } };
    expect(await reason(() => allocate(writerFor(off).writer))).toBe("operator_spot_off_reference");
    expect(await reason(() => allocate(writerFor(off).writer, leg(), STABLE_MGR))).toBe("operator_spot_off_reference");
    // The owner is not gated.
    expect(await reason(() => allocate(writerFor({ ...off, owner: SIGNER }).writer, leg(), STABLE_MGR))).toBe("no-error");
  });

  // The manager measures spot after the leg's own swap, so a swap back toward the reference may bring
  // the pool inside the bound; that is the simulation's call. One pushing further away is not.
  it("lets a pre-swap toward the reference through to the simulation, and refuses one away from it", async () => {
    const off = { owner: OTHER_OWNER, poolTick: 100, ref: { tick: 0, maxSpotDeviationBps: 50 } };
    const toward = leg({ preSwap: { zeroForOne: true, swapAmountIn: 1_000n } }); // token0 in lowers the price
    const away = leg({ preSwap: { zeroForOne: false, swapAmountIn: 1_000n } });
    expect(await reason(() => allocate(writerFor(off).writer, toward, STABLE_MGR))).toBe("no-error");
    expect(await reason(() => allocate(writerFor(off).writer, away, STABLE_MGR))).toBe("operator_spot_off_reference");
  });

  // task_145 (the audit's U6): a feed past its heartbeat makes the oracle decline, and the operator's
  // call reverts OperatorSwapUnverified — which names nothing. Refused up front, on both products.
  it("refuses an operator while a feed of the pair is stale, and leaves the owner alone", async () => {
    const stale = { owner: OTHER_OWNER, poolTick: 0, ref: { tick: 0, stale: [WETH] } };
    expect(await reason(() => allocate(writerFor(stale).writer))).toBe("operator_oracle_stale");
    expect(await reason(() => allocate(writerFor(stale).writer, leg(), STABLE_MGR))).toBe("operator_oracle_stale");
    expect(await reason(() => allocate(writerFor({ ...stale, owner: SIGNER }).writer))).toBe("no-error");
  });

  // On a 1% pool the fee alone is the oracle's whole 100 bps swap budget: the swap is not cut for it
  // (a smaller one pays the same fee), but the proposal says so.
  it("warns when an operator's pre-swap reaches the oracle's maxDeviationBps, and only then", async () => {
    const warnings = async (fee: number, owner = OTHER_OWNER) => {
      const { writer } = writerFor({ owner, poolTick: 0, ref: { tick: 0, maxDeviationBps: 100 } });
      const out = (await writer.proposeAllocate({
        manager: MANAGER,
        legs: [leg({ fee, preSwap: { zeroForOne: true, swapAmountIn: 1_000n } })],
      })) as { warnings?: string[] };
      return out.warnings ?? [];
    };
    expect((await warnings(10_000)).join(" ")).toMatch(/PriceOutOfBounds/);
    expect(await warnings(3000)).toEqual([]);
    expect(await warnings(10_000, SIGNER)).toEqual([]);
  });
});

// The audit's U10. Allocate mixed one caller tick with the default band's other, recenter and move
// dropped a lone tick without a word, and nothing checked order or grid before the pool reverted.
describe("explicitRange", () => {
  const reasonOf = (fn: () => unknown) => {
    try {
      fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };

  it("is undefined when the caller named no tick", () => {
    expect(explicitRange(undefined, undefined, 10)).toBeUndefined();
  });

  it("returns an ordered, on-grid pair as given", () => {
    expect(explicitRange(-120, 60, 60)).toEqual({ lower: -120, upper: 60 });
  });

  it.each([
    ["one tick alone", -100, undefined],
    ["the other tick alone", undefined, 100],
    ["an unordered pair", 100, -100],
    ["an empty range", 100, 100],
    ["an off-grid tick", -100, 105],
    ["a fractional tick", -100, 100.5],
    ["a tick past v4's bounds", -887280, 0],
  ] as const)("refuses %s with invalid_range", (_what, lower, upper) => {
    expect(reasonOf(() => explicitRange(lower, upper, 10))).toBe("invalid_range");
  });
});

// The audit's R6. A Stable manager mints at the range fixed for the pool at init and ignores the leg's
// ticks, but the floor was sized on a ±100-spacing band around the live tick. A few ticks off par that
// band mints more than the real range does, so the floor sat above what the add could reach and the
// simulation reverted MinLiquidityNotMet.
describe("proposeAllocate sizes a Stable leg on the pool's fixed range", () => {
  const USDC = ARB_USDC;
  const USDT = ARB_USDT;
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
  const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
  const STABLE_MGR = "0x4444444444444444444444444444444444444444" as Address;
  const KEY = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO_ADDR };
  const TICK = 20;
  const SQRT = getSqrtRatioAtTick(TICK);
  const REAL = { tickLower: -100, tickUpper: 100 };
  const cfg: ChainConfig = { ...chainCfg, managers: [{ address: STABLE_MGR, type: "stable" }] };

  function writerFor(range: { tickLower: number; tickUpper: number } | undefined) {
    const reader = {
      managerOwner: async () => SIGNER,
      stableRange: vi.fn(async () => (range ? { ...range, source: "lens" as const } : undefined)),
      poolPrice: async () => ({ poolId: poolIdOf(KEY), hasSource: true as const, sqrtPriceX96: SQRT, tick: TICK, lpFee: 100, liquidity: 10n ** 18n }),
    };
    const writer = new Writer(
      {
        chain: { id: 42161 },
        publicClient: { getBlockNumber: async () => 1000n, simulateContract: async () => ({ request: {} }), estimateContractGas: async () => 100_000n },
        walletClient: { account: { address: SIGNER } },
      } as never,
      reader as never,
      cfg,
      new IntentStore(),
      new PolicyGuard(cfg),
    );
    return { writer, reader };
  }
  const leg = (extra: Record<string, unknown> = {}) => ({
    currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, amount0Desired: 1_000_000_000n, amount1Desired: 1_000_000_000n, ...extra,
  });
  type Plan = { plan: { legs: { tickLower: number | null; tickUpper: number | null; minLiquidity: bigint }[] } };
  const allocate = async (w: Writer, l = leg()) => ((await w.proposeAllocate({ manager: STABLE_MGR, legs: [l] })) as unknown as Plan).plan.legs[0];
  const reason = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "no-error";
    } catch (e) {
      return e instanceof PolicyError ? e.reason : `not-a-policy-error: ${String(e)}`;
    }
  };
  const amounts = { sqrtPriceX96: SQRT, amount0Desired: 1_000_000_000n, amount1Desired: 1_000_000_000n, key: KEY };

  it("puts the floor under what the real range mints, where the guessed band's sat above it", async () => {
    const minted = estimateLiquidity({ ...amounts, ...REAL });
    // The bug, pinned: the old band around tick 20 ([-80, 120] at spacing 1) mints more than the manager will.
    const guessed = estimateLiquidity({ ...amounts, tickLower: TICK - 100, tickUpper: TICK + 100 });
    expect(guessed).toBeGreaterThan(minted);
    const l = await allocate(writerFor(REAL).writer);
    expect(l.minLiquidity).toBeGreaterThan(0n);
    expect(l.minLiquidity).toBeLessThanOrEqual(minted);
  });

  // Review of task_140: the agent's slippageBps (policy default 50) is a swap figure. Read as the floor's
  // band it let an owner's add through 50 bps off spot — and the owner's Stable add has no oracle gate.
  it("sizes the floor on the tight Stable band, not on the swap slippage, and never looser", async () => {
    const at = (floorBps: number) => planAllocLeg({ ...amounts, ...REAL, floorBps }).minLiquidity;
    expect((await allocate(writerFor(REAL).writer)).minLiquidity).toBe(at(5));
    // A caller can tighten it…
    expect((await allocate(writerFor(REAL).writer, leg({ slippageBps: 2 }))).minLiquidity).toBe(at(2));
    // …but a larger swap figure does not loosen it.
    expect((await allocate(writerFor(REAL).writer, leg({ slippageBps: 200 }))).minLiquidity).toBe(at(5));
  });

  it("shows the range the manager will mint at in the plan", async () => {
    expect(await allocate(writerFor(REAL).writer)).toMatchObject({ tickLower: -100, tickUpper: 100 });
  });

  it("goes out with no floor, and says so, when no read names the range", async () => {
    expect(await allocate(writerFor(undefined).writer)).toMatchObject({ tickLower: null, tickUpper: null, minLiquidity: 0n });
  });

  it("refuses ticks that are not the fixed range, known or not", async () => {
    expect(await reason(() => allocate(writerFor(REAL).writer, leg({ tickLower: -80, tickUpper: 120 })))).toBe("stable_range_fixed");
    expect(await reason(() => allocate(writerFor(undefined).writer, leg({ tickLower: -100, tickUpper: 100 })))).toBe("stable_range_fixed");
  });

  it("accepts the fixed range named back to it", async () => {
    expect(await allocate(writerFor(REAL).writer, leg({ tickLower: -100, tickUpper: 100 }))).toMatchObject({ tickLower: -100, tickUpper: 100 });
  });

  it("refuses a lone tick before anything is read", async () => {
    const { writer, reader } = writerFor(REAL);
    expect(await reason(() => allocate(writer, leg({ tickLower: -100 })))).toBe("invalid_range");
    expect(reader.stableRange).not.toHaveBeenCalled();
  });
});

// task_228: the send carries the estimate plus 25 %, never the bare estimate.
describe("execute — gas headroom", () => {
  it("sends with gas = estimate × 125 % and reports it as gasLimit", async () => {
    const { writer, intent, writeContract, clients } = harness();
    clients.publicClient.estimateContractGas.mockResolvedValueOnce(453_720n);
    const res = (await writer.execute(intent.id)) as { gasLimit: bigint };
    const sent = (writeContract.mock.calls[0] as unknown as [{ gas: bigint }])[0];
    expect(sent.gas).toBe(567_150n);
    expect(res.gasLimit).toBe(567_150n);
    expect(withHeadroom(100n)).toBe((100n * GAS_HEADROOM_PCT) / 100n);
  });

  // A revert in the estimate: "execute — a revert before anything was sent" above runs it through
  // viem's real local-account path, now in the writer's own estimate.

  it("any other estimate failure sends nothing and leaves the id for a retry", async () => {
    const { writer, store, intent, writeContract, clients } = harness();
    clients.publicClient.estimateContractGas.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(writer.execute(intent.id)).rejects.toThrow("fetch failed");
    expect(writeContract).not.toHaveBeenCalled();
    expect(store.get(intent.id)?.broadcast).toBeUndefined();
  });
});
