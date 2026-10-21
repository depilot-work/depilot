import { describe, it, expect } from "vitest";
import { encodeFunctionData, type Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { isValidPoolConfig, isValidPoolKey, type PoolConfig } from "./types";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const A = "0x2222222222222222222222222222222222222222" as Address;
const B = "0x3333333333333333333333333333333333333333" as Address;

const cfg = (over: Partial<PoolConfig["key"]> = {}, ticks: Partial<PoolConfig> = {}): PoolConfig => ({
  key: { currency0: A, currency1: B, fee: 500, tickSpacing: 10, hooks: ZERO, ...over },
  tickLower: -1000,
  tickUpper: 1000,
  ...ticks,
});

describe("isValidPoolKey", () => {
  it("accepts a well-formed key", () => {
    expect(isValidPoolKey(cfg().key)).toBe(true);
  });
  it("rejects an unresolved (0) or non-integer tickSpacing", () => {
    expect(isValidPoolKey(cfg({ tickSpacing: 0 }).key)).toBe(false);
    expect(isValidPoolKey(cfg({ tickSpacing: NaN }).key)).toBe(false);
    expect(isValidPoolKey(cfg({ tickSpacing: -10 }).key)).toBe(false);
    expect(isValidPoolKey(cfg({ tickSpacing: 1.5 }).key)).toBe(false);
  });
  it("rejects a NaN fee", () => {
    expect(isValidPoolKey(cfg({ fee: NaN }).key)).toBe(false);
  });
});

describe("isValidPoolConfig", () => {
  it("accepts an aligned range", () => {
    expect(isValidPoolConfig(cfg())).toBe(true);
  });
  it("rejects NaN ticks — the half-typed '-' case", () => {
    expect(isValidPoolConfig(cfg({}, { tickLower: NaN }))).toBe(false);
    expect(isValidPoolConfig(cfg({}, { tickUpper: NaN }))).toBe(false);
  });
  it("rejects an empty or inverted range", () => {
    expect(isValidPoolConfig(cfg({}, { tickLower: 1000, tickUpper: 1000 }))).toBe(false);
    expect(isValidPoolConfig(cfg({}, { tickLower: 1000, tickUpper: -1000 }))).toBe(false);
    // The degenerate range rangeAroundTick returns for an unusable spacing.
    expect(isValidPoolConfig(cfg({}, { tickLower: 0, tickUpper: 0 }))).toBe(false);
  });
  it("rejects ticks off the spacing grid", () => {
    expect(isValidPoolConfig(cfg({}, { tickLower: -1005 }))).toBe(false);
  });
});

// The whole point of the predicate: everything it accepts must survive ABI encoding, and the values
// it rejects are exactly the ones that used to throw `RangeError: ... cannot be converted to a BigInt`
// from inside a render.
describe("guards what viem can encode", () => {
  const encode = (pools: PoolConfig[]) =>
    encodeFunctionData({
      abi: StableLPManagerAbi,
      functionName: "initialize",
      args: [{ owner: A, name: `0x${"00".repeat(32)}`, descriptor: ZERO, oracle: ZERO, pools }],
    });

  it("valid config encodes", () => {
    expect(encode([cfg()])).toMatch(/^0x/);
  });
  it("a NaN tick throws — which is why it must never reach the encoder", () => {
    expect(() => encode([cfg({}, { tickLower: NaN })])).toThrowError(/BigInt/);
    expect(isValidPoolConfig(cfg({}, { tickLower: NaN }))).toBe(false);
  });
});
