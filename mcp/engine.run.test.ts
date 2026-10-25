import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EngineStore, positionKey, managerKey } from "./engine.store.js";
import { AutopilotSchema } from "./engine.config.js";
import { runPass, rulesBrain, type Brain } from "./engine.run.js";
import { H, MANAGER, NOW, SALT, mcp, world } from "./engine.testkit.js";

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
