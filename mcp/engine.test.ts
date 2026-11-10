import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Abi, Address, Hex } from "viem";
import { FileLock, LockBusy } from "./engine.lock.js";
import { EngineStore, NONCE_GRACE_MS, TICKS_KEEP_MS } from "./engine.store.js";
import { defaultStateDir } from "./engine.fs.js";
import { PolicyGuard } from "./policy.js";
import { computeIntentId, IntentStore, type Intent } from "./intents.js";
import { Writer } from "./write.js";
import type { ChainConfig } from "./config.js";

// task_200: the engine's state is shared by two processes that sign with one key. A second FileLock
// on the same path stands in for the other process — its in-process queue is its own, so the only
// thing keeping the two apart is the file.

const dir = () => mkdtempSync(join(tmpdir(), "engine-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("FileLock", () => {
  it("keeps a second holder out until the first releases", async () => {
    const d = dir();
    const a = new FileLock(join(d, "send.lock"));
    const b = new FileLock(join(d, "send.lock"), { waitMs: 5_000 });
    const order: string[] = [];
    const first = a.run("a", async () => {
      order.push("a in");
      await sleep(150);
      order.push("a out");
    });
    await sleep(20);
    await b.run("b", async () => void order.push("b in"));
    await first;
    expect(order).toEqual(["a in", "a out", "b in"]);
  });

  it("gives up with LockBusy naming the holder", async () => {
    const d = dir();
    const a = new FileLock(join(d, "send.lock"));
    const b = new FileLock(join(d, "send.lock"), { waitMs: 100 });
    let release!: () => void;
    const held = a.run("execute recenter", () => new Promise<void>((r) => (release = r)));
    await sleep(20);
    const err = await b.run("b", async () => 1).catch((e) => e);
    expect(err).toBeInstanceOf(LockBusy);
    expect((err as Error).message).toMatch(/execute recenter/);
    release();
    await held;
  });

  it("takes over a lock whose holder died on this host", async () => {
    const d = dir();
    const path = join(d, "send.lock");
    writeFileSync(path, JSON.stringify({ token: "x", pid: 999_999, host: (await import("node:os")).hostname(), purpose: "dead", at: 0 }));
    const b = new FileLock(path, { waitMs: 200, alive: () => false });
    expect(await b.run("b", async () => "ran")).toBe("ran");
  });

  it("takes over a lock nobody touched for staleMs, and the old holder's verify fails", async () => {
    const d = dir();
    const path = join(d, "send.lock");
    const a = new FileLock(path, { heartbeatMs: 60_000 });
    const b = new FileLock(path, { waitMs: 2_000, staleMs: 50 });
    let verifyError: unknown;
    let release!: () => void;
    const held = a.run("a", async () => {
      const old = new Date(Date.now() - 10_000);
      utimesSync(path, old, old);
      await new Promise<void>((r) => (release = r));
      try {
        a.verify();
      } catch (e) {
        verifyError = e;
      }
    });
    await sleep(20);
    await b.run("b", async () => {
      release();
      await held;
    });
    expect((verifyError as Error)?.message).toMatch(/taken over/);
  });

  it("is re-entrant in one call chain and queues other callers of the same process", async () => {
    const d = dir();
    const a = new FileLock(join(d, "send.lock"));
    expect(await a.run("outer", () => a.run("inner", async () => a.inside))).toBe(true);
    const log: number[] = [];
    await Promise.all([1, 2, 3].map((n) => a.run(`p${n}`, async () => (await sleep(5), log.push(n)))));
    expect(log).toEqual([1, 2, 3]);
  });
});

describe("EngineStore", () => {
  it("numbers journal events across two writers without a repeat", async () => {
    const d = dir();
    const run = new EngineStore(d, { source: "run" });
    const mcp = new EngineStore(d, { source: "mcp" });
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => run.append([{ kind: "decision", reason: `r${i}` }])),
      ...Array.from({ length: 10 }, (_, i) => mcp.append([{ kind: "notify", reason: `m${i}` }])),
    ]);
    const { events, next } = run.journal(0, 100);
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(next).toBe(20);
    expect(new Set(events.map((e) => e.source))).toEqual(new Set(["run", "mcp"]));
    expect(run.journal(15, 100).events.map((e) => e.seq)).toEqual([16, 17, 18, 19, 20]);
  });

  it("rotates the journal and pages across the archive; a cursor behind the kept archives is a gap", async () => {
    const d = dir();
    const s = new EngineStore(d, { source: "run", maxJournalBytes: 300, keepArchives: 2 });
    for (let i = 0; i < 30; i++) await s.append([{ kind: "decision", reason: "x".repeat(40) }]);
    const all = s.journal(0, 1000).events.map((e) => e.seq);
    expect(all[all.length - 1]).toBe(30);
    expect(all).toEqual([...all].sort((a, b) => a - b));
    expect(all[0]).toBeGreaterThan(1);
    expect(s.journal(0, 1000).gap).toBe(false); // cursor 0 = "from whatever is kept"
    expect(s.journal(1, 1000).gap).toBe(true);
  });

  it("skips a torn last line", async () => {
    const d = dir();
    const s = new EngineStore(d, { source: "run" });
    await s.append([{ kind: "run" }]);
    writeFileSync(s.journalPath, readFileSync(s.journalPath, "utf8") + '{"seq":2,"t":1,"ki', { flag: "w" });
    expect(s.journal().events.map((e) => e.seq)).toEqual([1]);
  });

  it("shares PolicyGuard's ops/hour between two guards and across a reload", async () => {
    const d = dir();
    const cfg = { chainId: 42161, policy: { maxOpsPerHour: 2 } } as unknown as ChainConfig;
    const s1 = new EngineStore(d, { source: "mcp" });
    const s2 = new EngineStore(d, { source: "run" });
    const g1 = new PolicyGuard(cfg, s1.opWindow(42161));
    const g2 = new PolicyGuard(cfg, s2.opWindow(42161));
    const now = Date.now();
    await s1.lock.run("t", async () => g1.recordOp(now));
    await s2.lock.run("t", async () => g2.recordOp(now));
    expect(() => g2.requireRateLimit(now)).toThrow(/2 ops\/hour/);
    const g3 = new PolicyGuard(cfg, new EngineStore(d, { source: "run" }).opWindow(42161));
    expect(() => g3.requireRateLimit(now)).toThrow(/rate|ops/i);
    expect(() => g3.requireRateLimit(now + 3_600_001)).not.toThrow();
    // Another chain has its own window.
    expect(() => new PolicyGuard({ ...cfg, chainId: 1 }, s1.opWindow(1)).requireRateLimit(now)).not.toThrow();
  });

  it("picks the nonce past both the node's pending count and the last one recorded", async () => {
    const d = dir();
    const s = new EngineStore(d, { source: "run" });
    const A = "0x1111111111111111111111111111111111111111";
    expect(await s.nextNonce(1, A, 5)).toBe(5);
    await s.lock.run("t", async () => s.recordNonce(1, A, 7));
    expect(await s.nextNonce(1, A, 5)).toBe(8);
    expect(await s.nextNonce(1, A, 12)).toBe(12);
    expect(await s.nextNonce(42161, A, 0)).toBe(0);
  });

  // task_211: a send the node accepted and then dropped must not leave a hole every later send queues behind.
  it("gives a dropped send's nonce back, keeps one still in the mempool or too fresh to judge", async () => {
    let t = 1_800_000_000_000;
    const s = new EngineStore(dir(), { source: "run", now: () => t });
    const A = "0x1111111111111111111111111111111111111111";
    const H = `0x${"ee".repeat(32)}`;
    await s.lock.run("t", async () => s.recordNonce(1, A, 7, H));
    const gone = vi.fn(async () => false);
    // Fresh: a lagging RPC may simply not show it yet — the record wins, the node is not even asked.
    expect(await s.nextNonce(1, A, 7, gone)).toBe(8);
    expect(gone).not.toHaveBeenCalled();
    t += NONCE_GRACE_MS + 1;
    expect(await s.nextNonce(1, A, 7, async () => true)).toBe(8); // still in the mempool
    expect(await s.nextNonce(1, A, 7, gone)).toBe(7); // dropped: fill the hole
    expect(gone).toHaveBeenCalledWith(H);
    expect(await s.nextNonce(1, A, 7)).toBe(8); // no way to ask: the old rule
    expect(await s.nextNonce(1, A, 9, gone)).toBe(9); // the node is past it: nothing to ask
    // forgetNonce (a settled drop, or reset-nonce) hands the choice back to the node.
    await s.update((st) => s.forgetNonce(st, 1, A, 7));
    expect(s.read().nonces["1:" + A]).toBe(6);
    expect(s.read().lastSent["1:" + A]).toBeUndefined();
    expect(await s.nextNonce(1, A, 7)).toBe(7);
    await s.update((st) => s.forgetNonce(st, 1, A));
    expect(s.read().nonces["1:" + A]).toBeUndefined();
  });

  it("redacts URLs in every journal event it writes (task_212 backstop)", async () => {
    const s = new EngineStore(dir(), { source: "run" });
    await s.append([{ kind: "failed", reason: "x", error: "HTTP request failed.\n\nURL: https://arb-mainnet.g.alchemy.com/v2/SECRETKEY", data: { u: ["https://rpc.example/v2/SECRETKEY"] } }]);
    const raw = readFileSync(s.journalPath, "utf8");
    expect(raw).not.toContain("SECRETKEY");
    expect(raw).toContain("arb-mainnet.g.alchemy.com");
  });

  it("keeps eight days of tick samples", () => {
    const d = dir();
    const s = new EngineStore(d, { source: "run" });
    const t0 = 1_800_000_000_000;
    s.recordTick(42161, "0xAB", 10, t0);
    s.recordTick(42161, "0xab", 11, t0 + 600_000);
    expect(s.ticks(42161, "0xab").map((x) => x.tick)).toEqual([10, 11]);
    s.recordTick(42161, "0xab", 12, t0 + TICKS_KEEP_MS + 1);
    expect(s.ticks(42161, "0xab").map((x) => x.tick)).toEqual([11, 12]);
    expect(s.ticks(42161, "0xab", t0 + TICKS_KEEP_MS).map((x) => x.tick)).toEqual([12]);
  });

  it("puts state where each OS expects it", () => {
    expect(defaultStateDir({ ENVELOP_MCP_LP_STATE: "/x" }, "linux")).toBe("/x");
    expect(defaultStateDir({ XDG_STATE_HOME: "/s" }, "linux")).toBe(join("/s", "envelop-mcp-lp"));
    expect(defaultStateDir({ LOCALAPPDATA: "C:\\L" }, "win32")).toMatch(/envelop-mcp-lp$/);
    expect(defaultStateDir({}, "darwin")).toMatch(/Application Support/);
  });
});

describe("Writer with the engine's send guard", () => {
  const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
  const ABI = [{ type: "function", name: "claimFees", inputs: [{ type: "bytes32" }], outputs: [], stateMutability: "nonpayable" }] as const;
  const chainCfg: ChainConfig = {
    chainId: 42161,
    execute: true,
    managers: [{ address: MANAGER, type: "volatile" }],
    policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true },
    intentTtlBlocks: 200,
  };

  function writerOn(
    store: EngineStore,
    pending: number,
    opts: { getTransaction?: () => Promise<unknown>; waitForTransactionReceipt?: () => Promise<unknown> } = {},
  ) {
    let n = 0;
    const writeContract = vi.fn(async (_req: { nonce?: number }) => `0x${(++n).toString(16).padStart(64, "0")}` as Hex);
    const clients = {
      chain: { id: 42161 },
      publicClient: {
        getBlockNumber: async () => 1000n,
        getTransactionCount: async () => pending,
        simulateContract: async () => ({ request: {} }),
        estimateContractGas: async () => 100_000n,
        waitForTransactionReceipt: opts.waitForTransactionReceipt ?? (async () => ({ status: "success", blockNumber: 1001n, gasUsed: 1n, logs: [] })),
        getTransaction: opts.getTransaction ?? (async () => ({})),
      },
      walletClient: { account: { address: "0x1111111111111111111111111111111111111111" }, writeContract },
    };
    const intents = new IntentStore();
    const writer = new Writer(clients as never, {} as never, chainCfg, intents, new PolicyGuard(chainCfg, store.opWindow(42161)), store.sendGuard());
    const put = (salt: string) => {
      const intent: Intent = {
        id: computeIntentId({ chainId: 42161, manager: MANAGER, abi: ABI as unknown as Abi, functionName: "claimFees", callArgs: [salt], blockNumber: 1000n }),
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
      };
      intents.put(intent);
      return intent.id;
    };
    return { writer, writeContract, put };
  }

  it("two processes on one key never reuse a nonce, and every send is journaled once", async () => {
    const d = dir();
    const a = writerOn(new EngineStore(d, { source: "mcp" }), 3);
    const b = writerOn(new EngineStore(d, { source: "run" }), 3); // its RPC lags: still says 3
    const ids = [a.put(`0x${"01".repeat(32)}`), b.put(`0x${"02".repeat(32)}`), a.put(`0x${"03".repeat(32)}`)];
    await Promise.all([a.writer.execute(ids[0]), b.writer.execute(ids[1]), a.writer.execute(ids[2])]);
    const nonces = [...a.writeContract.mock.calls, ...b.writeContract.mock.calls].map((c) => c[0].nonce).sort();
    expect(nonces).toEqual([3, 4, 5]);
    const sent = new EngineStore(d, { source: "x" }).journal().events.filter((e) => e.kind === "sent");
    expect(sent).toHaveLength(3);
    expect(new EngineStore(d, { source: "x" }).read().policyOps["42161"]).toHaveLength(3);
  });

  it("signs into the hole a dropped send left, and says which nonce a send it could not confirm used (task_211)", async () => {
    const d = dir();
    let t = 1_800_000_000_000;
    const store = new EngineStore(d, { source: "run", now: () => t });
    const notFound = Object.assign(new Error("Transaction not found"), { name: "TransactionNotFoundError" });
    const a = writerOn(store, 3, {
      getTransaction: async () => Promise.reject(notFound),
      waitForTransactionReceipt: async () => Promise.reject(new Error("Timed out while waiting for transaction")),
    });
    const r1 = await a.writer.execute(a.put(`0x${"01".repeat(32)}`));
    expect(r1).toMatchObject({ status: "pending", nonce: 3, from: "0x1111111111111111111111111111111111111111" });
    // The node still says 3 pending and does not know the transaction: it was dropped.
    t += NONCE_GRACE_MS + 1;
    await a.writer.execute(a.put(`0x${"02".repeat(32)}`));
    expect(a.writeContract.mock.calls.map((c) => c[0].nonce)).toEqual([3, 3]);
    // Another RPC error is not proof of a drop: the cautious rule (past the record) holds.
    const b = writerOn(store, 3, { getTransaction: async () => Promise.reject(new Error("HTTP request failed")) });
    t += NONCE_GRACE_MS + 1;
    await b.writer.execute(b.put(`0x${"03".repeat(32)}`));
    expect(b.writeContract.mock.calls[0][0].nonce).toBe(4);
  });
});
