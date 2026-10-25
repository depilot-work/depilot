import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { EngineStore, positionKey, managerKey } from "./engine.store.js";
import { AutopilotSchema } from "./engine.config.js";
import { runPass, rulesBrain, type Brain } from "./engine.run.js";
import type { InsightClient } from "./engine.observe.js";
import type { McpConfig } from "./config.js";
import type { Runtime } from "./runtime.js";

// The executor's pass end to end with a fake chain and a fake insight; the store is real (a temp dir),
// so what is checked is what a second process — the MCP server, the duty check — would read.

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const MANAGER = "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8" as Address;
const WETH = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1" as Address;
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const SALT = `0x${"aa".repeat(32)}` as Hex;
const TX = `0x${"cd".repeat(32)}` as Hex;
const key = { currency0: WETH, currency1: USDC, fee: 3000, tickSpacing: 60, hooks: "0x0000000000000000000000000000000000000000" as Address };

const mcp = {
  configPath: "/x/mcp.json",
  policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true },
  intentTtlBlocks: 200,
  chains: { 42161: { chainId: 42161, execute: true, managers: [{ address: MANAGER, type: "volatile" }], policy: {}, intentTtlBlocks: 200 } },
} as unknown as McpConfig;

function world(opts: { tick?: number; execute?: () => Promise<unknown>; authorized?: boolean } = {}) {
  const execute = vi.fn(opts.execute ?? (async () => ({ txHash: TX, status: "success", gasUsed: 400_000n })));
  const proposeRecenter = vi.fn(async () => ({ intentId: "0x01" as Hex }));
  const rt = {
    chain: { chainId: 42161, execute: true, managers: [{ address: MANAGER, type: "volatile" }], policy: { defaultSlippageBps: 50 } },
    authStatus: [{ manager: MANAGER, authorized: opts.authorized ?? true }],
    clients: { publicClient: { getGasPrice: async () => 10_000_000n, readContract: async ({ address }: { address: string }) => (address === USDC ? 6 : 18) } },
    reader: {
      portfolio: async () => [
        {
          salt: SALT,
          key,
          tickLower: -600,
          tickUpper: 600,
          liquidity: 1n,
          openedAt: BigInt(NOW / 1000 - 10 * 86_400),
          sqrtPriceX96: getSqrtRatioAtTick(opts.tick ?? 1000),
          amount0: 10_000_000_000_000_000n,
          amount1: 40_000_000n,
          fees0: 0n,
          fees1: 2_000_000n,
        },
      ],
      managerConfig: async () => ({ managed: [], extra: [] }),
      oracleReference: async () => ({ tick: opts.tick ?? 1000, tickExact: opts.tick ?? 1000, maxMidOffsetBps: 10, missing: [], stale: [] }),
    },
    writer: { proposeRecenter, execute },
  };
  const runtime = { get: async () => rt } as unknown as Runtime;
  const insight = {
    prices: async () => ({ prices: { [WETH]: 4000, [USDC]: 1, "0x0000000000000000000000000000000000000000": 4000 }, gas: { gwei: 0.01, opsUsd: { recenter: 0.03, allocate: 0.02, reinvest: 0.015 } } }),
    history: async () => ({ positions: [{ salt: SALT, openedAt: NOW / 1000 - 10 * 86_400, lifetimeFees0: "0", lifetimeFees1: "0" }] }),
    pools: async () => ({ ranked: [] }),
  } as unknown as InsightClient;
  return { rt, runtime, insight, execute, proposeRecenter };
}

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
