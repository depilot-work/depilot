import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EngineStore, managerKey, positionKey } from "./engine.store.js";
import { registerEngineTools } from "./engine.tools.js";
import { PolicyError } from "./policy.js";
import { H, MANAGER, NOW, SALT, mcp, world } from "./engine.testkit.js";
import type { Runtime } from "./runtime.js";

// task_204: the engine's tools, called the way the MCP server calls them (the handler wrapper is
// replaced by one that returns the value or the PolicyError reason).

type Handler = (a: Record<string, unknown>) => Promise<unknown>;

function server(over: { mode?: string; ops?: number[]; world?: Parameters<typeof world>[0] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tools-"));
  const settingsPath = join(dir, "autopilot.json");
  writeFileSync(settingsPath, JSON.stringify({ mode: over.mode ?? "live", managers: [{ chainId: 42161, address: MANAGER, strategy: "envelop/follow-price" }] }));
  const store = new EngineStore(join(dir, "state"), { source: "mcp" });
  const w = world(over.world);
  const runtime = { ...(w.runtime as object), engine: store } as unknown as Runtime;
  const tools: Record<string, Handler> = {};
  const fake = { registerTool: (name: string, _meta: unknown, h: Handler) => void (tools[name] = h) };
  const handle = (fn: Handler) => async (a: Record<string, unknown>) => {
    try {
      return await fn(a);
    } catch (e) {
      if (e instanceof PolicyError) return { reason: e.reason, error: e.message };
      throw e;
    }
  };
  registerEngineTools(fake as never, { config: mcp, runtime, handle: handle as never, version: "1.6.0", requireWallet: () => runtime, insight: w.insight, now: () => NOW, settingsPath });
  return { tools, store, w };
}

const seed = (store: EngineStore, ops: number[] = []) =>
  store.update((s) => {
    s.positions[positionKey(42161, MANAGER, SALT)] = { recenters: [], outSince: NOW - 2 * H };
    s.managers[managerKey(42161, MANAGER)] = { ops, failures: 0 };
  });

describe("engine tools", () => {
  it("get_brief shows the position, the strategy and the candidate; ids are stable across calls", async () => {
    const { tools, store } = server();
    await seed(store);
    const brief = (await tools.get_brief({ chainId: 42161, manager: MANAGER })) as {
      positions: { inRange: boolean }[];
      strategy: { id: string };
      candidates: { candidateId: string; action: string }[];
      budget: { opsPerDay: number };
    };
    expect(brief.positions[0].inRange).toBe(false);
    expect(brief.strategy.id).toBe("envelop/follow-price");
    expect(brief.candidates[0].action).toBe("recenter");
    expect(brief.budget.opsPerDay).toBe(10);
    const again = (await tools.list_candidates({ chainId: 42161, manager: MANAGER })) as { candidates: { candidateId: string }[] };
    expect(again.candidates[0].candidateId).toBe(brief.candidates[0].candidateId);
  });

  it("execute_candidate sends what the engine still produces and journals the session's why", async () => {
    const { tools, store, w } = server();
    await seed(store);
    const { candidates } = (await tools.list_candidates({ chainId: 42161, manager: MANAGER })) as { candidates: { candidateId: string }[] };
    const r = (await tools.execute_candidate({ chainId: 42161, manager: MANAGER, candidateId: candidates[0].candidateId, why: "out for 2 h" })) as { kind: string };
    expect(r.kind).toBe("sent");
    expect(w.execute).toHaveBeenCalledTimes(1);
    expect(store.journal().events.some((e) => e.source === "mcp" && /session: out for 2 h/.test(e.reason ?? ""))).toBe(true);
    expect(store.read().managers[managerKey(42161, MANAGER)].ops).toEqual([NOW]);
  });

  it("refuses an id the engine no longer produces", async () => {
    const { tools, store, w } = server();
    await seed(store);
    const r = (await tools.execute_candidate({ chainId: 42161, manager: MANAGER, candidateId: "c_0000000000000000", why: "x" })) as { reason: string };
    expect(r.reason).toBe("candidate_gone");
    expect(w.execute).not.toHaveBeenCalled();
  });

  it("shares the executor's budget: no send once today's ops are spent", async () => {
    const { tools, store, w } = server();
    await seed(store, Array.from({ length: 10 }, (_, i) => NOW - i * 60_000));
    const { candidates } = (await tools.list_candidates({ chainId: 42161, manager: MANAGER })) as { candidates: { candidateId: string }[] };
    const r = (await tools.execute_candidate({ chainId: 42161, manager: MANAGER, candidateId: candidates[0].candidateId, why: "x" })) as { kind: string; why: string };
    expect(r).toMatchObject({ kind: "not_sent", why: "10 ops on this manager in 24 h" });
    expect(w.execute).not.toHaveBeenCalled();
    const b = (await tools.get_budget({})) as { managers: { opsToday: number }[] };
    expect(b.managers[0].opsToday).toBe(10);
  });

  it("get_journal pages by cursor", async () => {
    const { tools, store } = server();
    await store.append([{ kind: "run" }, { kind: "judge", reason: "heartbeat" }, { kind: "run" }]);
    const p = (await tools.get_journal({ after: 1, limit: 1 })) as { events: { seq: number; kind: string }[]; next: number };
    expect(p.events.map((e) => e.kind)).toEqual(["judge"]);
    expect(p.next).toBe(2);
  });

  it("get_brief and get_journal carry no RPC key when the oracle read fails (task_212)", async () => {
    const { tools, store } = server({
      world: { oracleReference: async () => Promise.reject(new Error("HTTP request failed.\n\nURL: https://arb-mainnet.g.alchemy.com/v2/SECRETKEY")) },
    });
    await seed(store);
    // An event written before the backstop existed, straight into the file, is redacted on the way out too.
    writeFileSync(store.journalPath, JSON.stringify({ seq: 1, t: NOW, kind: "failed", source: "old", error: "URL: https://x.example/v2/SECRETKEY" }) + "\n");
    const brief = JSON.stringify(await tools.get_brief({ chainId: 42161, manager: MANAGER }));
    expect(brief).toMatch(/oracle read failed/);
    expect(brief).not.toContain("SECRETKEY");
    expect(JSON.stringify(await tools.get_journal({ after: 0, limit: 10 }))).not.toContain("SECRETKEY");
  });

  it("execute_candidate reports a send without a receipt as unconfirmed, not sent (task_211)", async () => {
    const { tools, store } = server({ world: { execute: async () => ({ txHash: `0x${"cd".repeat(32)}`, status: "pending" }) } });
    await seed(store);
    const { candidates } = (await tools.list_candidates({ chainId: 42161, manager: MANAGER })) as { candidates: { candidateId: string }[] };
    const r = (await tools.execute_candidate({ chainId: 42161, manager: MANAGER, candidateId: candidates[0].candidateId, why: "t" })) as { kind: string };
    expect(r.kind).toBe("unconfirmed");
    expect(store.read().unconfirmed[managerKey(42161, MANAGER)]).toBeDefined();
    expect(store.read().positions[positionKey(42161, MANAGER, SALT)].recenters).toEqual([]);
  });
});
