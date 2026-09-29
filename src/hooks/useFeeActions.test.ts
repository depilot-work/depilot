import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Address, Hex } from "viem";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import type { AllocLeg } from "@/lib/planner/allocate";

// M1: one fee hook for both products (the page used to mount two and read one). The ABI follows the
// product so each call is type-checked against the contract it goes to; reinvest is Stable-only.
const writeContract = vi.fn();
vi.mock("@/hooks/useTxStatus", () => ({
  // The simulation passes here; what a failing one does is covered in writeGuards.test.tsx.
  useTxStatus: () => ({ writeContract, guard: async () => true, cid: 42161, variables: undefined, status: { reset: vi.fn() } }),
}));

const { useFeeActions } = await import("./useFeeActions");
const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const SALT = ("0x" + "11".repeat(32)) as Hex;
// A complete leg: reinvest now encodes it for the simulation, which an empty object would not survive.
const LEG: AllocLeg = {
  poolId: SALT,
  zeroForOne: true,
  swapAmountIn: 0n,
  swapPriceLimit: 0n,
  amount0Desired: 1n,
  amount1Desired: 1n,
  minLiquidity: 1n,
};

beforeEach(() => writeContract.mockClear());

describe("useFeeActions", () => {
  it("claims on a Volatile manager with the Volatile ABI", () => {
    const { result } = renderHook(() => useFeeActions(MANAGER, 42161, "volatile"));
    result.current.claimFees(SALT);
    expect(writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ abi: VolatileLPManagerAbi, address: MANAGER, functionName: "claimFees", args: [SALT] }),
    );
  });

  it("claims and reinvests on a Stable manager with the Stable ABI", async () => {
    const { result } = renderHook(() => useFeeActions(MANAGER, 42161, "stable"));
    result.current.claimFees(SALT);
    await result.current.reinvest(LEG);
    expect(writeContract).toHaveBeenNthCalledWith(1, expect.objectContaining({ abi: StableLPManagerAbi, functionName: "claimFees" }));
    expect(writeContract).toHaveBeenNthCalledWith(2, expect.objectContaining({ abi: StableLPManagerAbi, functionName: "reinvest", args: [LEG] }));
  });

  it("never sends reinvest to a Volatile manager, which has none", async () => {
    const { result } = renderHook(() => useFeeActions(MANAGER, 42161, "volatile"));
    await result.current.reinvest(LEG);
    expect(writeContract).not.toHaveBeenCalled();
  });

  it("sends nothing until the product is known", async () => {
    const { result } = renderHook(() => useFeeActions(MANAGER, 42161, undefined));
    result.current.claimFees(SALT);
    await result.current.reinvest(LEG);
    expect(writeContract).not.toHaveBeenCalled();
  });
});
