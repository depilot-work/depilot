import { describe, expect, it } from "vitest";
import { decodeFunctionData, type Address } from "viem";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { buildInitData, parseCreateProduct, poolsEncodable } from "@/lib/create/initData";
import { MAX_POOLS } from "@/lib/data/pools";
import type { PoolConfig } from "@/lib/types";

// The create flow had no tests at all while its calldata was built in three places. These assert on
// DECODED arguments rather than opaque hex, because the thing that matters is what the factory will
// see: the CREATE2 salt is keccak256(initData), so any drift here silently moves every manager's
// predicted address.

const OWNER = "0x1111111111111111111111111111111111111111" as Address;
const DESC = "0x2222222222222222222222222222222222222222" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const ORACLE = "0x3333333333333333333333333333333333333333" as Address;
const USDC = "0xaaaa000000000000000000000000000000000001" as Address;
const USDT = "0xaaaa000000000000000000000000000000000002" as Address;
const WETH = "0xaaaa000000000000000000000000000000000003" as Address;

const pool = (currency1: Address, over: Partial<PoolConfig> = {}): PoolConfig => ({
  key: { currency0: USDC, currency1, fee: 100, tickSpacing: 1, hooks: ZERO },
  tickLower: -100,
  tickUpper: 100,
  ...over,
});

const base = { owner: OWNER, name: "My vault", descriptor: DESC, oracle: ORACLE };

function decode(abi: typeof StableLPManagerAbi | typeof VolatileLPManagerAbi, data: `0x${string}`) {
  const { functionName, args } = decodeFunctionData({ abi, data });
  expect(functionName).toBe("initialize");
  return (args as readonly Record<string, unknown>[])[0];
}

// viem decodes addresses checksummed; the fixtures are lowercase. Compare on one casing.
const lcKey = (k: { currency0: string; currency1: string; fee: number; tickSpacing: number; hooks: string }) => ({
  ...k,
  currency0: k.currency0.toLowerCase(),
  currency1: k.currency1.toLowerCase(),
  hooks: k.hooks.toLowerCase(),
});

describe("buildInitData", () => {
  // v2.2 (task_057): the oracle rides in InitParams, right after the descriptor, for both products.
  it.each(["stable", "volatile"] as const)("%s: the chain's oracle is encoded into initialize", (product) => {
    const data = buildInitData({ ...base, product, pools: [pool(USDT)] })!;
    const p = decode(product === "stable" ? StableLPManagerAbi : VolatileLPManagerAbi, data);
    expect(p.oracle).toBe(ORACLE);
    expect(p.descriptor).toBe(DESC);
  });

  // No oracle is not "address(0)": that would create a manager whose operators are blocked (or, with
  // a wrong address, unguarded). The flow refuses instead.
  it.each([undefined, ZERO])("refuses to encode without an oracle (%s)", (oracle) => {
    expect(buildInitData({ ...base, oracle, product: "stable", pools: [pool(USDT)] })).toBeUndefined();
    expect(buildInitData({ ...base, oracle, product: "volatile", pools: [pool(USDT)] })).toBeUndefined();
  });

  // The CREATE2 salt is keccak256(initData): the oracle is part of the predicted address.
  it("a different oracle is a different initData, hence a different predicted address", () => {
    const a = buildInitData({ ...base, product: "volatile", pools: [pool(WETH)] });
    const b = buildInitData({ ...base, oracle: DESC, product: "volatile", pools: [pool(WETH)] });
    expect(a).not.toBe(b);
  });

  it("encodes StableLPManager.initialize with the per-pool ranges intact", () => {
    const pools = [pool(USDT), pool(WETH, { tickLower: -60, tickUpper: 60 })];
    const data = buildInitData({ ...base, product: "stable", pools })!;
    const p = decode(StableLPManagerAbi, data);
    expect(p.owner).toBe(OWNER);
    expect(p.descriptor).toBe(DESC);
    expect((p.pools as { key: never; tickLower: number; tickUpper: number }[]).map((x) => ({ ...x, key: lcKey(x.key) }))).toEqual([
      { key: lcKey(pools[0].key), tickLower: -100, tickUpper: 100 },
      { key: lcKey(pools[1].key), tickLower: -60, tickUpper: 60 },
    ]);
  });

  it("encodes VolatileLPManager.initialize with bare pool keys — the ranges are dropped", () => {
    const pools = [pool(USDT), pool(WETH)];
    const stable = buildInitData({ ...base, product: "stable", pools })!;
    const volatile = buildInitData({ ...base, product: "volatile", pools })!;
    expect(volatile).not.toBe(stable);
    expect((decode(VolatileLPManagerAbi, volatile).pools as never[]).map(lcKey)).toEqual([
      lcKey(pools[0].key),
      lcKey(pools[1].key),
    ]);
  });

  // Volatile chooses its range per allocate call, so a range it will never read must not block it.
  // Guarding volatile with isValidPoolConfig instead of isValidPoolKey is an easy regression.
  it("accepts a degenerate range for volatile and refuses it for stable", () => {
    const pools = [pool(USDT, { tickLower: 0, tickUpper: 0 })];
    expect(buildInitData({ ...base, product: "volatile", pools })).toBeDefined();
    expect(buildInitData({ ...base, product: "stable", pools })).toBeUndefined();
  });

  it("refuses an unresolved tickSpacing for both products", () => {
    const pools = [pool(USDT, { key: { ...pool(USDT).key, tickSpacing: 0 } })];
    expect(buildInitData({ ...base, product: "stable", pools })).toBeUndefined();
    expect(buildInitData({ ...base, product: "volatile", pools })).toBeUndefined();
  });

  it("refuses stable ranges off the spacing grid or with lower >= upper", () => {
    const key = { currency0: USDC, currency1: USDT, fee: 3000, tickSpacing: 60, hooks: ZERO };
    expect(buildInitData({ ...base, product: "stable", pools: [{ key, tickLower: -61, tickUpper: 60 }] })).toBeUndefined();
    expect(buildInitData({ ...base, product: "stable", pools: [{ key, tickLower: 60, tickUpper: 60 }] })).toBeUndefined();
    expect(buildInitData({ ...base, product: "stable", pools: [{ key, tickLower: -60, tickUpper: 60 }] })).toBeDefined();
  });

  it("refuses a missing owner and an empty selection", () => {
    expect(buildInitData({ ...base, product: "stable", owner: undefined, pools: [pool(USDT)] })).toBeUndefined();
    expect(buildInitData({ ...base, product: "stable", pools: [] })).toBeUndefined();
  });

  // The hard floor under the UI cap: one pool past it reverts on-chain (TooManyPools), so it must never
  // be encodable. Written against MAX_POOLS, not a literal — the contract's cap went from 8 to 32 on
  // 2026-09-08, and a test pinned to the old number is what kept the UI refusing a ninth pool.
  it("caps at the contract's MAX_POOLS", () => {
    const full = Array.from({ length: MAX_POOLS }, (_, i) => pool(`0xbbbb${String(i).padStart(36, "0")}` as Address));
    expect(buildInitData({ ...base, product: "stable", pools: full })).toBeDefined();
    expect(buildInitData({ ...base, product: "stable", pools: [...full, pool(WETH)] })).toBeUndefined();
  });

  it("maps a blank name to bytes32(0) — the contract's default name", () => {
    const pools = [pool(USDT)];
    const zero32 = `0x${"00".repeat(32)}`;
    expect(decode(StableLPManagerAbi, buildInitData({ ...base, product: "stable", name: "", pools })!).name).toBe(zero32);
    expect(decode(StableLPManagerAbi, buildInitData({ ...base, product: "stable", name: "   ", pools })!).name).toBe(zero32);
  });

  it("takes a 31-byte name and refuses 32 bytes, counting UTF-8 rather than characters", () => {
    const pools = [pool(USDT)];
    expect(buildInitData({ ...base, product: "stable", name: "a".repeat(31), pools })).toBeDefined();
    expect(buildInitData({ ...base, product: "stable", name: "a".repeat(32), pools })).toBeUndefined();
    // 28 ASCII + a 4-byte emoji = 32 bytes from 29 characters.
    expect(buildInitData({ ...base, product: "stable", name: `${"a".repeat(28)}🙂`, pools })).toBeUndefined();
  });

  it("defaults a missing descriptor to address(0)", () => {
    const data = buildInitData({ product: "stable", owner: OWNER, oracle: ORACLE, name: "x", pools: [pool(USDT)] })!;
    expect(decode(StableLPManagerAbi, data).descriptor).toBe(ZERO);
  });

  // Same input ⇒ same address; a different pool ORDER ⇒ a different address. Sorting the selection
  // would therefore be a deliberate product decision, not a tidy-up.
  it("is deterministic and order-sensitive", () => {
    const a = [pool(USDT), pool(WETH)];
    const b = [pool(WETH), pool(USDT)];
    expect(buildInitData({ ...base, product: "stable", pools: a })).toBe(buildInitData({ ...base, product: "stable", pools: [...a] }));
    expect(buildInitData({ ...base, product: "stable", pools: a })).not.toBe(buildInitData({ ...base, product: "stable", pools: b }));
  });
});

describe("poolsEncodable", () => {
  it("judges volatile on the key alone", () => {
    const pools = [pool(USDT, { tickLower: 5, tickUpper: 5 })];
    expect(poolsEncodable("volatile", pools)).toBe(true);
    expect(poolsEncodable("stable", pools)).toBe(false);
  });
});

describe("parseCreateProduct", () => {
  it("accepts the two products and nothing else", () => {
    expect(parseCreateProduct("stable")).toBe("stable");
    expect(parseCreateProduct("volatile")).toBe("volatile");
    for (const raw of [null, undefined, "", "Stable", "vol", "stable ", "1"]) {
      expect(parseCreateProduct(raw)).toBeUndefined();
    }
  });
});
