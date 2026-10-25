import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledStrategiesDir, loadStrategy, satisfies, StrategyError } from "./strategy.js";

const V = "1.6.0";

function copyOf(id: string, edit?: (j: Record<string, unknown>) => void, md?: string) {
  const d = mkdtempSync(join(tmpdir(), "strategy-"));
  cpSync(join(bundledStrategiesDir!, id), d, { recursive: true });
  if (edit) {
    const j = JSON.parse(readFileSync(join(d, "strategy.json"), "utf8"));
    edit(j);
    writeFileSync(join(d, "strategy.json"), JSON.stringify(j));
  }
  if (md !== undefined) writeFileSync(join(d, "STRATEGY.md"), md);
  return d;
}

describe("bundled strategies", () => {
  it("follow-price parses with the numbers accepted on 2026-10-25", () => {
    const s = loadStrategy("envelop/follow-price", { packageVersion: V, managerType: "volatile" });
    expect(s.signals.out_of_range).toEqual({ mode: "rule", params: { hysteresisFrac: 0.1, dwellMin: 45 } });
    expect(s.signals.width_off_target?.params).toEqual({ ratioAbove: 2, ratioBelow: 0.5 });
    expect(s.signals.recenter_churn?.mode).toBe("judge");
    expect(s.width).toEqual({ sigmas: 2, volWindowHours: 72, horizonHours: 24, minSpacings: 4, maxPct: 30 });
    expect(s.economics).toEqual({ paybackDays: 3, gasCoverMultiple: 2, cooldownHours: 4 });
    expect([...s.actions]).toEqual(["recenter", "allocate_idle", "notify", "hold"]);
    expect(s.actions.has("move")).toBe(false);
    expect(s.budget).toEqual({ opsPerDay: 10, gasUsdPerDay: { "1": 2, "130": 0.5, "8453": 0.5, "42161": 1 } });
    expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(s.guidance).toMatch(/Follow the price/);
  });

  it("compound parses for Stable", () => {
    const s = loadStrategy("envelop/compound", { packageVersion: V, managerType: "stable" });
    expect(s.signals.fees_over_gas?.params.multiple).toBe(5);
    expect(s.economics.cooldownHours).toBe(24);
    expect(s.budget.opsPerDay).toBe(4);
  });
});

describe("loadStrategy refuses", () => {
  it("a hash that no longer matches the pin", () => {
    const pin = loadStrategy("envelop/follow-price", { packageVersion: V, managerType: "volatile" }).sha256;
    const d = copyOf("envelop/follow-price", undefined, "# changed\n");
    expect(() => loadStrategy(d, { packageVersion: V, managerType: "volatile", sha256: pin })).toThrow(/pin the new hash/);
  });
  it("an older package and the wrong manager type", () => {
    expect(() => loadStrategy("envelop/follow-price", { packageVersion: "1.5.1", managerType: "volatile" })).toThrow(/needs envelop-mcp-lp/);
    expect(() => loadStrategy("envelop/follow-price", { packageVersion: V, managerType: "stable" })).toThrow(/volatile managers/);
  });
  it("an unknown signal, an unknown action, a missing parameter, no hold", () => {
    const bad = (edit: (j: Record<string, unknown>) => void) =>
      () => loadStrategy(copyOf("envelop/follow-price", edit), { packageVersion: V, managerType: "volatile" });
    expect(bad((j) => ((j.signals as Record<string, unknown>).rsi_cross = { mode: "rule", params: {} }))).toThrow(StrategyError);
    expect(bad((j) => (j.actions = ["recenter", "short_eth", "hold"]))).toThrow(StrategyError);
    expect(bad((j) => delete ((j.signals as Record<string, { params: Record<string, unknown> }>).out_of_range.params.dwellMin))).toThrow(/needs parameter dwellMin/);
    expect(bad((j) => (j.actions = ["recenter"]))).toThrow(/hold/);
    expect(bad((j) => delete (j.width as Record<string, unknown>).sigmas)).toThrow(/width parameter sigmas/);
    expect(bad((j) => ((j.signals as Record<string, { source?: string }>).heartbeat.source = "envelop-signals"))).toThrow(/reserved/);
    expect(bad((j) => (j.run = "rm -rf /"))).toThrow(StrategyError);
  });
  it("guidance over 8 KB", () => {
    const d = copyOf("envelop/follow-price", undefined, "x".repeat(8193));
    expect(() => loadStrategy(d, { packageVersion: V, managerType: "volatile" })).toThrow(/8192/);
  });
  it("an override of a parameter the strategy does not have", () => {
    expect(() => loadStrategy("envelop/follow-price", { packageVersion: V, managerType: "volatile", set: { "economics.leverage": 3 } })).toThrow(/no parameter/);
  });
});

describe("user overrides", () => {
  it("apply inside the bounds and clamp outside them", () => {
    const s = loadStrategy("envelop/follow-price", {
      packageVersion: V,
      managerType: "volatile",
      set: { "signals.out_of_range.dwellMin": 90, "width.sigmas": 50, "economics.paybackDays": 0.01 },
    });
    expect(s.signals.out_of_range?.params.dwellMin).toBe(90);
    expect(s.width.sigmas).toBe(6);
    expect(s.economics.paybackDays).toBe(0.5);
    expect(s.clamped).toHaveLength(2);
  });
  it("the budget is the tighter of the strategy's and the user's", () => {
    const s = loadStrategy("envelop/follow-price", {
      packageVersion: V,
      managerType: "volatile",
      budget: { opsPerDay: 20, gasUsdPerDay: { "1": 1, "42161": 5, "10": 1 } },
    });
    expect(s.budget.opsPerDay).toBe(10);
    expect(s.budget.gasUsdPerDay).toMatchObject({ "1": 1, "42161": 1, "10": 1 });
  });
});

describe("satisfies", () => {
  it("reads the ranges a requires field uses", () => {
    expect(satisfies("1.6.0", ">=1.6.0 <2.0.0")).toBe(true);
    expect(satisfies("2.0.0", ">=1.6.0 <2.0.0")).toBe(false);
    expect(satisfies("1.7.3", "^1.6.0")).toBe(true);
    expect(satisfies("1.5.9", "^1.6.0")).toBe(false);
    expect(satisfies("1.6.9", "~1.6.0")).toBe(true);
    expect(satisfies("1.7.0", "~1.6.0")).toBe(false);
    expect(satisfies("0.3.1", "^0.3.0")).toBe(true);
    expect(satisfies("0.4.0", "^0.3.0")).toBe(false);
    expect(satisfies("1.0.0", "*")).toBe(true);
  });
});

describe("autopilot settings", () => {
  it("defaults to propose mode and the rules brain", async () => {
    const { AutopilotSchema } = await import("./engine.config.js");
    const s = AutopilotSchema.parse({
      managers: [{ chainId: 42161, address: "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8", strategy: "envelop/follow-price" }],
    });
    expect(s.mode).toBe("propose");
    expect(s.brain).toEqual({ kind: "rules" });
    expect(s.managers[0].address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(s.limits.breakerFailures).toBe(2);
    const api = AutopilotSchema.parse({ brain: { kind: "api" } }).brain;
    expect(api).toMatchObject({ kind: "api", model: "claude-haiku-5-5", apiKeyEnv: "ANTHROPIC_API_KEY" });
  });
});
