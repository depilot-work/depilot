import { describe, expect, it, vi } from "vitest";
import { fmtPrice, fromWireState, priceFromSqrt, readPoolState, toWireState, type StateViewReader } from "./poolState";
import { canReadPoolState, loadPoolStateRpc } from "@/lib/server/poolStateRpc";

// task_191: price, current tick and liquidity on the pool page come from v4 StateView.
const POOL_ID = "0x09588c415f6c809de684d3dd749e76d6bf0c12ac37d1d59a79e746013384a722";
const STATE_VIEW = "0x76fd297e2d437cd7f76d50f01afe6160f86e9990";
const Q96 = 2n ** 96n;

const reader = (sqrtPriceX96: bigint, tick: number, liquidity: bigint, lpFee = 500): StateViewReader & { readContract: ReturnType<typeof vi.fn> } => ({
  readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === "getSlot0" ? [sqrtPriceX96, tick, 0, lpFee] : liquidity,
  ),
});

describe("readPoolState", () => {
  it("reads slot0 and the active liquidity for the lowercased poolId", async () => {
    const r = reader(Q96, 4, 979_943_022_682n);
    const s = await readPoolState(r, STATE_VIEW, POOL_ID.toUpperCase().replace("0X", "0x"));
    expect(s).toEqual({ sqrtPriceX96: Q96, tick: 4, lpFee: 500, liquidity: 979_943_022_682n });
    const calls = r.readContract.mock.calls.map((c) => c[0] as { functionName: string; args: string[]; address: string });
    expect(calls.map((c) => c.functionName).sort()).toEqual(["getLiquidity", "getSlot0"]);
    expect(calls.every((c) => c.args[0] === POOL_ID && c.address === STATE_VIEW)).toBe(true);
  });

  it("answers null for a pool nobody initialised (StateView returns zeroes) and for a non-V4 id", async () => {
    expect(await readPoolState(reader(0n, 0, 0n), STATE_VIEW, POOL_ID)).toBeNull();
    const r = reader(Q96, 0, 1n);
    expect(await readPoolState(r, STATE_VIEW, "0x" + "ab".repeat(20))).toBeNull();
    expect(r.readContract).not.toHaveBeenCalled();
  });

  it("throws what the RPC threw — 'the chain did not answer' is not 'no pool'", async () => {
    const r: StateViewReader = { readContract: async () => Promise.reject(new Error("HTTP request failed")) };
    await expect(readPoolState(r, STATE_VIEW, POOL_ID)).rejects.toThrow("HTTP request failed");
  });
});

describe("price from sqrtPriceX96", () => {
  it("is 1 at parity for same-decimal tokens, and adjusts for a decimal gap", () => {
    expect(priceFromSqrt(Q96, 6, 6)).toBeCloseTo(1, 12);
    // ETH (18) / USDC (6) at $3,000: raw price = 3000e6 / 1e18 = 3e-9.
    const sqrt = BigInt(Math.round(Math.sqrt(3e-9) * 2 ** 96));
    expect(priceFromSqrt(sqrt, 18, 6)).toBeCloseTo(3000, 3);
  });

  it("refuses without decimals rather than print a raw ratio as a price", () => {
    expect(priceFromSqrt(Q96, undefined, 6)).toBeUndefined();
    expect(priceFromSqrt(0n, 6, 6)).toBeUndefined();
  });

  it("formats at any magnitude", () => {
    expect(fmtPrice(1.0004250071)).toBe("1.000425");
    expect(fmtPrice(3412.1834)).toBe("3,412.18");
    expect(fmtPrice(0.000029312)).toBe("0.00002931");
  });
});

describe("wire form (task_074: unstable_cache cannot store a bigint)", () => {
  it("round-trips through JSON", () => {
    const s = { sqrtPriceX96: Q96 * 3n, tick: -12, lpFee: 100, liquidity: 2n ** 120n };
    const wire = JSON.parse(JSON.stringify(toWireState(s)));
    expect(fromWireState(wire)).toEqual(s);
  });
});

describe("loadPoolStateRpc", () => {
  it("reads through the chain's StateView with an injected reader", async () => {
    const s = await loadPoolStateRpc(42161, POOL_ID, {}, reader(Q96, 4, 7n));
    expect(s?.tick).toBe(4);
  });

  it("answers null where the chain cannot be read — no RPC URL", async () => {
    expect(await loadPoolStateRpc(42161, POOL_ID, {})).toBeNull();
    expect(canReadPoolState(42161, {})).toBe(false);
    expect(canReadPoolState(42161, { ARBITRUM_RPC_URL: "https://rpc.example" })).toBe(true);
  });

  it("can read Unichain Sepolia: its StateView is configured (task_191)", () => {
    expect(canReadPoolState(1301, { UNICHAIN_SEPOLIA_RPC_URL: "https://rpc.example" })).toBe(true);
  });
});
