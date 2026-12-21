import { describe, expect, it } from "vitest";
import { ledgerCurrencies } from "./service";
import { NATIVE } from "./scanner";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
const POISON = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02914";

describe("ledger currencies (task_292, task_298)", () => {
  it("keeps native ETH even when the manager does not manage it", () => {
    // The app probes address(0) as an extra idle token on every manager, so ETH deposits must count.
    const c = ledgerCurrencies([{ currency: USDC }, { currency: USDT }], [USDC]);
    expect(c).toContain(NATIVE);
    expect(c).toContain(USDC.toLowerCase());
    expect(c).toContain(USDT.toLowerCase());
    expect(c).not.toContain(POISON.toLowerCase());
    expect(new Set(c).size).toBe(c.length);
  });

  it("keeps native ETH where the manager manages it, without duplicates", () => {
    const c = ledgerCurrencies([{ currency: NATIVE }, { currency: USDC }], []);
    expect(c).toContain(NATIVE);
    expect(c.filter((x) => x === NATIVE)).toHaveLength(1);
    expect(new Set(c).size).toBe(c.length);
  });
});
