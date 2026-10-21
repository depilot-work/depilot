import { describe, expect, it } from "vitest";
import { encodeFunctionData, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import { decodeAllocateLegs } from "@/lib/data/positionHistory";

// A move INTO a salt carries its add leg in the calldata (task_165). v2.2 added a 4-argument overload
// with a bridge swap in another pool (uniswap-smart-wallet task_058); both must still yield the leg.
const SALT_FROM = `0x${"01".repeat(32)}` as Hex;
const SALT_TO = `0x${"02".repeat(32)}` as Hex;
const POOL = `0x${"03".repeat(32)}` as Hex;
const add = {
  poolId: POOL,
  salt: SALT_TO,
  tickLower: -60,
  tickUpper: 60,
  zeroForOne: false,
  swapAmountIn: 0n,
  swapPriceLimit: 0n,
  minAmountOut: 0n,
  amount0Desired: 5n,
  amount1Desired: 7n,
  minLiquidity: 0n,
} as const;

describe("decodeAllocateLegs — moveLiquidity", () => {
  it("reads the add leg of the 3-argument move", () => {
    const data = encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "moveLiquidity", args: [SALT_FROM, 10n, add] });
    expect(decodeAllocateLegs(data)).toEqual([{ salt: SALT_TO, amount0Desired: 5n, amount1Desired: 7n }]);
  });

  it("reads the add leg of the 4-argument move with a bridge swap", () => {
    const bridge = { poolId: POOL, zeroForOne: true, amountIn: 100n, priceLimit: 0n, minOut: 0n } as const;
    const data = encodeFunctionData({
      abi: VolatileLPManagerAbi,
      functionName: "moveLiquidity",
      args: [SALT_FROM, 10n, add, bridge],
    });
    expect(decodeAllocateLegs(data)).toEqual([{ salt: SALT_TO, amount0Desired: 5n, amount1Desired: 7n }]);
  });
});
