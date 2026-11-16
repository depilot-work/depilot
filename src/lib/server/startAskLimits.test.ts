import { beforeEach, describe, expect, it } from "vitest";
import { admitRate, spendBudget } from "./startAsk";

// task_271: the per-minute rate and the daily budget are separate; the budget has a ceiling per client.
const LIMITS_KEY = Symbol.for("unisafe.startAsk.limits");
const T0 = Date.parse("2026-11-16T10:00:00Z");

describe("startAsk limits", () => {
  beforeEach(() => {
    delete (globalThis as Record<symbol, unknown>)[LIMITS_KEY];
  });

  it("admitRate does not spend the daily budget", () => {
    for (let i = 0; i < 2000; i++) admitRate(`ip-${i}`, T0);
    expect(spendBudget("a", T0)).toBe(true);
  });

  it("admitRate allows a burst of 10, then 6 a minute", () => {
    for (let i = 0; i < 10; i++) expect(admitRate("a", T0)).toBe(true);
    expect(admitRate("a", T0)).toBe(false);
    expect(admitRate("b", T0)).toBe(true);
    expect(admitRate("a", T0 + 10_000)).toBe(true);
  });

  it("caps a client at 50 a day and the site at 1000", () => {
    for (let i = 0; i < 50; i++) expect(spendBudget("a", T0)).toBe(true);
    expect(spendBudget("a", T0)).toBe(false);
    for (let i = 0; i < 950; i++) expect(spendBudget(`ip-${i}`, T0)).toBe(true);
    expect(spendBudget("fresh", T0)).toBe(false);
  });

  it("resets both counters at the UTC day boundary", () => {
    for (let i = 0; i < 50; i++) spendBudget("a", T0);
    for (let i = 0; i < 950; i++) spendBudget(`ip-${i}`, T0);
    expect(spendBudget("a", T0)).toBe(false);
    expect(spendBudget("fresh", T0)).toBe(false);
    const next = Date.parse("2026-11-17T00:00:00Z");
    expect(spendBudget("a", next)).toBe(true);
    expect(spendBudget("fresh", next)).toBe(true);
  });

  it("upgrades a limits object left on globalThis by the older module", () => {
    (globalThis as Record<symbol, unknown>)[LIMITS_KEY] = { perClient: { take: () => ({ allowed: true }) }, day: "", count: 0 };
    expect(spendBudget("a", T0)).toBe(true);
    expect(admitRate("a", T0)).toBe(true);
  });
});
