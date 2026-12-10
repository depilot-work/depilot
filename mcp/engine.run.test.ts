import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EngineStore, emptyEngineState, positionKey, managerKey } from "./engine.store.js";
import { AutopilotSchema } from "./engine.config.js";
import { JOURNAL_REPEAT_MS, onlyChanges, runPass, rulesBrain, sendCandidate, sessionBrain, type Brain } from "./engine.run.js";
import { H, MANAGER, NOW, SALT, TX, key, mcp, notFound, world } from "./engine.testkit.js";
import { poolIdOf } from "@/lib/planner/allocate";

// The executor's pass end to end with a fake chain and a fake insight; the store is real (a temp dir),
// so what is checked is what a second process — the MCP server, the duty check — would read.

function setup(over: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "run-"));
  const store = new EngineStore(dir, { source: "run" });
  const settings = AutopilotSchema.parse({
    mode: "live",
    managers: [{ chainId: 42161, address: MANAGER, strategy: "envelop/follow-price" }],
    notify: { summaryHourUtc: 23 },
    ...over,
  });
  const notes: string[] = [];
  const notify = async (t: string) => void notes.push(t);
  return { dir, store, settings, notes, notify };
}

const seedOut = (store: EngineStore) =>
  store.update((s) => void (s.positions[positionKey(42161, MANAGER, SALT)] = { recenters: [], outSince: NOW - 2 * H }));

const pass = (s: ReturnType<typeof setup>, w: ReturnType<typeof world>, extra: { now?: number; brain?: Brain } = {}) =>
  runPass({ settings: s.settings, mcp, runtime: w.runtime, store: s.store, insight: w.insight, notify: s.notify, brain: extra.brain ?? rulesBrain, packageVersion: "1.6.0", now: extra.now ?? NOW });

describe("runPass", () => {
  it("live: recenters an out-of-range position on the reference and books it", async () => {
    const s = setup();
    const w = world();
    await seedOut(s.store);
    const r = await pass(s, w);
    expect(r.sent).toBe(1);
    expect(w.proposeRecenter).toHaveBeenCalledWith(expect.objectContaining({ manager: MANAGER, salt: SALT, autoBalance: true }));
    const st = s.store.read();
    expect(st.positions[positionKey(42161, MANAGER, SALT)].recenters).toEqual([NOW]);
    expect(st.managers[managerKey(42161, MANAGER)].ops).toEqual([NOW]);
    expect(st.gas["42161"][0].usd).toBeCloseTo(0.016); // 400k × 0.01 gwei × $4000
    expect(s.notes.some((n) => n.startsWith("✅"))).toBe(true);
    const kinds = s.store.journal().events.map((e) => e.kind);
    expect(kinds).toContain("run");
  });

  it("propose mode simulates and never sends; the note is throttled", async () => {
    const s = setup({ mode: "propose" });
    const w = world();
    await seedOut(s.store);
    await pass(s, w);
    await pass(s, w, { now: NOW + 10 * 60_000 });
    expect(w.execute).not.toHaveBeenCalled();
    expect(s.notes.filter((n) => n.includes("🧪"))).toHaveLength(1);
    expect(s.store.journal().events.some((e) => /propose mode/.test(e.reason ?? ""))).toBe(true);
  });

  it("stops at the daily op budget", async () => {
    const s = setup({ limits: { opsPerDay: 1 } });
    const w = world();
    await seedOut(s.store);
    await s.store.update((st) => void (st.managers[managerKey(42161, MANAGER)] = { ops: [NOW - H], failures: 0 }));
    await pass(s, w);
    expect(w.execute).not.toHaveBeenCalled();
    expect(s.notes.join()).toMatch(/1 ops on this manager/);
  });

  it("freezes a manager after two failed sends and stays frozen", async () => {
    const s = setup();
    const w = world({ execute: async () => Promise.reject(new Error("nonce too low")) });
    await seedOut(s.store);
    await pass(s, w);
    await s.store.update((st) => void (st.positions[positionKey(42161, MANAGER, SALT)].recenters = []));
    await pass(s, w, { now: NOW + 5 * H });
    const m = s.store.read().managers[managerKey(42161, MANAGER)];
    expect(m.frozen?.reason).toMatch(/2 failed/);
    expect(s.notes.join()).toMatch(/frozen/);
    w.execute.mockClear();
    await pass(s, w, { now: NOW + 10 * H });
    expect(w.execute).not.toHaveBeenCalled();
  });

  it("observes only when our operator is not set", async () => {
    const s = setup();
    const w = world({ authorized: false });
    await seedOut(s.store);
    const r = await pass(s, w);
    expect(r.managers[0].blocked).toMatch(/operator is not set/);
    expect(w.execute).not.toHaveBeenCalled();
  });

  it("holds a churning position under the rules brain and lets another brain choose it", async () => {
    const churn = (st: ReturnType<EngineStore["read"]>) =>
      void (st.positions[positionKey(42161, MANAGER, SALT)] = { recenters: [NOW - 20 * H, NOW - 15 * H, NOW - 5 * H], outSince: NOW - 2 * H });
    const a = setup();
    const w1 = world();
    await a.store.update(churn);
    await pass(a, w1);
    expect(w1.execute).not.toHaveBeenCalled();
    expect(a.notes.join()).toMatch(/🤔/);

    const b = setup();
    const w2 = world();
    await b.store.update(churn);
    const picker: Brain = { kind: "api", decide: async (i) => ({ choice: i.candidates[0].id, why: "range keeps breaking up; recenter is cheap" }) };
    await pass(b, w2, { brain: picker });
    expect(w2.execute).toHaveBeenCalledTimes(1);
    expect(b.store.journal().events.some((e) => e.action === "brain")).toBe(true);
  });

  it("refuses a manager the MCP config does not whitelist, and a stop file stops everything", async () => {
    const s = setup({ managers: [{ chainId: 42161, address: "0x0000000000000000000000000000000000000001", strategy: "envelop/follow-price" }] });
    const r = await pass(s, world());
    expect(r.managers[0].error).toMatch(/not whitelisted/);

    const stop = join(s.dir, "stop");
    writeFileSync(stop, "");
    const t = setup({ stopFile: stop });
    const w = world();
    await seedOut(t.store);
    expect((await pass(t, w)).managers).toHaveLength(0);
  });
});

// task_213: the first op on a chain is escalated; a session must be woken for it, not left out.
describe("the first operation on a chain under the session brain (task_213)", () => {
  it("writes a judge event with the candidate and one note, and sends nothing", async () => {
    const s = setup();
    const w = world();
    await seedOut(s.store);
    await pass(s, w, { brain: sessionBrain });
    expect(w.execute).not.toHaveBeenCalled();
    const judge = s.store.journal().events.filter((e) => e.kind === "judge" && e.action === "first_op_on_chain");
    expect(judge).toHaveLength(1);
    expect(judge[0].reason).toMatch(/^first operation on this chain — candidates: c_[0-9a-f]{16}/);
    expect(s.notes.filter((n) => /🔔 .*waits for a decision — session: execute_candidate c_/.test(n))).toHaveLength(1);
    // The next pass: the condition holds — no second event (onlyChanges) and no second note (throttle).
    await pass(s, w, { brain: sessionBrain, now: NOW + 10 * 60_000 });
    expect(s.store.journal().events.filter((e) => e.kind === "judge" && e.action === "first_op_on_chain")).toHaveLength(1);
    expect(s.notes.filter((n) => /🔔/.test(n))).toHaveLength(1);
    expect(w.execute).not.toHaveBeenCalled();
  });

  it("rules still send the first op with a note, and nothing is held", async () => {
    const s = setup();
    const w = world();
    await seedOut(s.store);
    await pass(s, w);
    expect(w.execute).toHaveBeenCalledTimes(1);
    expect(s.notes.join()).toMatch(/🔔 .*first operation of the autopilot on chain 42161$/m);
    expect(s.store.journal().events.some((e) => e.action === "first_op_on_chain")).toBe(false);
  });
});

// task_211: a send the Writer could not confirm is neither a success nor forgotten.
describe("a send without a receipt (task_211)", () => {
  const OP = "0x1111111111111111111111111111111111111111";
  const nk = `42161:${OP}`;
  const pendingSend = async () => ({ txHash: TX, status: "pending", note: "Broadcast; receipt not confirmed within timeout.", nonce: 5, from: OP });
  const MIN = 60_000;

  async function firstPass(w: ReturnType<typeof world>) {
    const s = setup();
    await seedOut(s.store);
    await s.store.update((st) => {
      st.nonces[nk] = 5;
      st.lastSent[nk] = { nonce: 5, hash: TX, at: NOW };
    });
    await pass(s, w);
    return s;
  }

  it("is booked unconfirmed, not sent: no ✅, no breaker reset, no cooldown", async () => {
    const w = world({ execute: pendingSend, getTransaction: async () => ({}) });
    const s = await firstPass(w);
    const st = s.store.read();
    expect(s.notes.some((n) => n.startsWith("✅"))).toBe(false);
    expect(s.notes.some((n) => n.startsWith("⏳") && n.includes(TX))).toBe(true);
    expect(st.unconfirmed[managerKey(42161, MANAGER)]).toMatchObject({ tx: TX, nonce: 5, from: OP, action: "recenter" });
    expect(st.positions[positionKey(42161, MANAGER, SALT)].recenters).toEqual([]);
    expect(st.managers[managerKey(42161, MANAGER)].ops).toEqual([NOW]); // the op is still spent
  });

  it("a dropped send fails toward the breaker, gives its nonce back, and two of them freeze the manager", async () => {
    const w = world({ execute: pendingSend }); // the node knows neither a receipt nor the transaction
    const s = await firstPass(w);
    await pass(s, w, { now: NOW + 10 * MIN });
    const st = s.store.read();
    const m = st.managers[managerKey(42161, MANAGER)];
    expect(m.failures).toBe(1);
    expect(st.nonces[nk]).toBe(4); // the next send takes the node's pending count: no hole
    expect(st.lastSent[nk]).toBeUndefined();
    expect(s.notes.some((n) => n.startsWith("❌") && /dropped from the mempool/.test(n))).toBe(true);
    expect(s.store.journal().events.some((e) => e.kind === "failed" && e.tx === TX && /dropped/.test(e.error ?? ""))).toBe(true);
    // The same pass sent again (still pending) — and the pass after finds it dropped too.
    expect(w.execute).toHaveBeenCalledTimes(2);
    await pass(s, w, { now: NOW + 20 * MIN });
    expect(s.store.read().managers[managerKey(42161, MANAGER)].frozen?.reason).toMatch(/2 failed sends/);
    expect(s.notes.join()).toMatch(/🧊/);
  });

  it("a send mined after the wait is booked as sent once, and nothing is sent while it is pending", async () => {
    let mined = false;
    const w = world({
      execute: pendingSend,
      getTransaction: async () => ({}),
      getTransactionReceipt: async () => (mined ? { status: "success" } : Promise.reject(notFound("TransactionReceiptNotFoundError"))),
    });
    const s = await firstPass(w);
    await pass(s, w, { now: NOW + 10 * MIN });
    expect(w.execute).toHaveBeenCalledTimes(1); // still in the mempool: the manager waits
    expect(s.notes.filter((n) => n.startsWith("⏳"))).toHaveLength(1);
    await pass(s, w, { now: NOW + 40 * MIN });
    expect(s.notes.filter((n) => /⏳ .*still not mined after 40 min/.test(n))).toHaveLength(1);
    mined = true;
    await pass(s, w, { now: NOW + 50 * MIN });
    await pass(s, w, { now: NOW + 60 * MIN });
    const st = s.store.read();
    expect(s.notes.filter((n) => /confirmed/.test(n) && n.startsWith("✅"))).toHaveLength(1);
    expect(st.positions[positionKey(42161, MANAGER, SALT)].recenters).toEqual([NOW]);
    expect(st.managers[managerKey(42161, MANAGER)].failures).toBe(0);
    expect(st.unconfirmed).toEqual({});
    expect(w.execute).toHaveBeenCalledTimes(1);
  });
});

// task_212: an RPC error while reading the oracle reference carries the provider URL with its key.
describe("an oracle read error (task_212)", () => {
  it("leaves no RPC key in the journal, the state or the notes", async () => {
    const s = setup();
    const w = world({ oracleReference: async () => Promise.reject(new Error("HTTP request failed.\n\nURL: https://arb-mainnet.g.alchemy.com/v2/SECRETKEY\nRequest body: {}")) });
    await seedOut(s.store);
    await pass(s, w);
    const journal = readFileSync(s.store.journalPath, "utf8");
    expect(journal).toMatch(/oracle read failed/);
    expect(journal).toContain("arb-mainnet.g.alchemy.com");
    expect(journal).not.toContain("SECRETKEY");
    expect(readFileSync(s.store.statePath, "utf8")).not.toContain("SECRETKEY");
    expect(s.notes.join("\n")).not.toContain("SECRETKEY");
  });
});

describe("onlyChanges (task_215)", () => {
  const M = MANAGER.toLowerCase();
  const ran = new Set([managerKey(42161, MANAGER)]);
  const stale = { kind: "decision" as const, chainId: 42161, manager: MANAGER, action: "oracle_stale", reason: "pool 0x1b2c9a12: no oracle feed" };
  const idle = (days: number) => ({ kind: "decision" as const, chainId: 42161, manager: MANAGER, action: "hold", reason: `idle_above: 2× back in ${days} d` });

  it("writes a condition once, again when it changes beyond its numbers, daily while it lasts, and when it clears", () => {
    const s = emptyEngineState();
    expect(onlyChanges(s, [stale, idle(4394.9)], ran, NOW)).toHaveLength(2);
    expect(onlyChanges(s, [stale, idle(4415.8)], ran, NOW + 10 * 60_000)).toEqual([]);
    const changed = { ...stale, reason: "pool 0x1b2c9a12: oracle answer is stale" };
    expect(onlyChanges(s, [changed, idle(4420)], ran, NOW + 20 * 60_000)).toEqual([changed]);
    expect(onlyChanges(s, [changed, idle(4420)], ran, NOW + 20 * 60_000 + JOURNAL_REPEAT_MS)).toHaveLength(2);
    const cleared = onlyChanges(s, [idle(4420)], ran, NOW + 20 * 60_000 + JOURNAL_REPEAT_MS + 1);
    expect(cleared).toEqual([expect.objectContaining({ action: "oracle_stale", manager: M, reason: expect.stringMatching(/^cleared — was: pool 0x1b2c9a12/) })]);
    expect(onlyChanges(s, [stale], ran, NOW + 20 * 60_000 + JOURNAL_REPEAT_MS + 2)).toHaveLength(2); // back again, and idle cleared
  });

  it("always writes sends, failed sends and a brain's answer; keeps conditions of a manager whose pass failed", () => {
    const s = emptyEngineState();
    const sent = { kind: "decision" as const, chainId: 42161, manager: MANAGER, action: "recenter", reason: "out", tx: "0xabc" };
    const failedSend = { kind: "failed" as const, chainId: 42161, manager: MANAGER, action: "recenter", candidateId: "c_1", error: "reverted" };
    const brain = { kind: "decision" as const, chainId: 42161, manager: MANAGER, action: "brain", reason: "hold: waiting" };
    for (let i = 0; i < 2; i++) expect(onlyChanges(s, [sent, failedSend, brain], ran, NOW + i)).toHaveLength(3);
    onlyChanges(s, [stale], ran, NOW);
    expect(onlyChanges(s, [], new Set(), NOW + 1)).toEqual([]);
    expect(Object.keys(s.journaled)).toHaveLength(1);
  });

  it("tells two pools of one manager apart, and two events under one key do not thrash (task_216)", () => {
    const s = emptyEngineState();
    const a = { ...stale, pool: "0x04b7dd02aa", reason: "pool 0x04b7dd02: no oracle feed" };
    const b = { ...stale, pool: "0x05dbb214bb", reason: "pool 0x05dbb214: no oracle feed" };
    expect(onlyChanges(s, [a, b], ran, NOW)).toHaveLength(2);
    expect(onlyChanges(s, [a, b], ran, NOW + 1)).toEqual([]);
    expect(onlyChanges(s, [a], ran, NOW + 2)).toEqual([expect.objectContaining({ pool: "0x05dbb214bb", action: "oracle_stale", reason: expect.stringMatching(/^cleared/) })]);
    const t = emptyEngineState();
    const x = { ...stale, reason: "x feed" };
    const y = { ...stale, reason: "y feed" };
    expect(onlyChanges(t, [x, y], ran, NOW)).toHaveLength(2);
    expect(onlyChanges(t, [x, y], ran, NOW + 1)).toEqual([]);
  });

  it("forgets a key written by 1.6.1 without throwing", () => {
    const s = emptyEngineState();
    s.journaled[`decision|42161|${M}||oracle_stale`] = { sig: "x", t: NOW, reason: "x" };
    expect(onlyChanges(s, [], ran, NOW + 1)).toEqual([]);
    expect(s.journaled).toEqual({});
  });

  it("a pass that changed nothing writes no run line, and the last pass is still known", async () => {
    const s = setup({ mode: "propose" });
    const w = world();
    await seedOut(s.store);
    await pass(s, w);
    const after1 = s.store.journal().events.length;
    await pass(s, w, { now: NOW + 10 * 60_000 });
    expect(s.store.journal().events.slice(after1)).toEqual([]);
    expect(s.store.read().heartbeat).toBe(NOW + 10 * 60_000);
  });
});

describe("a strategy's scope (task_230)", () => {
  const POOL = poolIdOf(key);
  const run = (scope: unknown) => {
    const s = setup({ managers: [{ chainId: 42161, address: MANAGER, strategy: "envelop/follow-price", scope }] });
    return { s, w: world() };
  };

  it("recenters a position inside the scope, by pool and by salt", async () => {
    for (const scope of [{ pools: [POOL] }, { pools: [POOL], salts: [SALT] }]) {
      const { s, w } = run(scope);
      await seedOut(s.store);
      const r = await pass(s, w);
      expect(r.sent).toBe(1);
      expect(r.managers[0].outOfScope).toBe(0);
    }
  });

  it("leaves a position outside the scope alone — another pool, or another salt in the pool", async () => {
    for (const scope of [{ pools: [`0x${"11".repeat(32)}`] }, { pools: [POOL], salts: [`0x${"bb".repeat(32)}`] }]) {
      const { s, w } = run(scope);
      await seedOut(s.store);
      const r = await pass(s, w);
      expect(r.sent).toBe(0);
      expect(w.proposeRecenter).not.toHaveBeenCalled();
      expect(r.managers[0]).toMatchObject({ positions: 0, outOfScope: 1 });
    }
  });

  it("a bad scope is a config error", () => {
    expect(() => AutopilotSchema.parse({ managers: [{ chainId: 42161, address: MANAGER, strategy: "x/y", scope: { pools: [] } }] })).toThrow();
    expect(() => AutopilotSchema.parse({ managers: [{ chainId: 42161, address: MANAGER, strategy: "x/y", scope: { pools: ["0x12"] } }] })).toThrow();
  });
});

describe("a narrowing whose balancing swap was cut (task_289)", () => {
  const candidate = (signal: "width_off_target" | "out_of_range") =>
    ({
      id: "c1",
      spec: { action: "recenter", chainId: 42161, manager: MANAGER, salt: SALT, tickLower: -600, tickUpper: 600 },
      signal,
      reason: "test",
      costUsd: 0.02,
    }) as never;
  const send = async (signal: "width_off_target" | "out_of_range", share: number) => {
    const s = setup();
    const w = world();
    w.proposeRecenter.mockImplementation(async () => ({ intentId: "0x01" as `0x${string}`, plan: { redeployShare: share } }) as never);
    const r = await sendCandidate({
      store: s.store,
      rt: w.rt as never,
      chainId: 42161,
      manager: MANAGER,
      mode: "live",
      c: candidate(signal),
      budget: { opsPerDay: 6 },
      breakerFailures: 3,
      now: NOW,
    });
    return { r, w };
  };

  it("is held when the new range would take back too little of the principal", async () => {
    const { r, w } = await send("width_off_target", 0.28);
    expect(r).toEqual({ kind: "not_sent", why: expect.stringMatching(/only 28% back/) });
    expect(w.execute).not.toHaveBeenCalled();
  });

  it("still goes out when it takes back nearly all of it", async () => {
    const { r } = await send("width_off_target", 0.97);
    expect(r.kind).toBe("sent");
  });

  it("does not hold a recenter of a position that left its range", async () => {
    const { r } = await send("out_of_range", 0.28);
    expect(r.kind).toBe("sent");
  });
});
