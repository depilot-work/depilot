import { describe, expect, it } from "vitest";
import { ledgerCurrencies } from "./service";
import { NATIVE } from "./scanner";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";

describe("ledger currencies (task_292)", () => {
  it("leaves native ETH out on a manager that does not manage it", () => {
    const c = ledgerCurrencies([{ currency: USDC }, { currency: USDT }], [USDC]);
    expect(c).not.toContain(NATIVE);
    expect(c).toContain(USDC.toLowerCase());
    expect(c).toContain(USDT.toLowerCase());
  });

  it("keeps native ETH where the manager manages it", () => {
    const c = ledgerCurrencies([{ currency: NATIVE }, { currency: USDC }], []);
    expect(c).toContain(NATIVE);
  });
});
