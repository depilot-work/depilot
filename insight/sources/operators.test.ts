import { describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { lensOperatorsSource } from "./operators.js";
import { SourceUnavailable } from "./types.js";

const MANAGER = "0xcd302d069307312ef0a48ee2de6c41cd9754477b" as Address;
const OP_A = "0xd5228c948036ebe777b95f0124548882cbef05d2" as Address;
const OP_B = "0x00000000000000000000000000000000000000aa" as Address;

const lensFor = () => "0x15e2f43954e7c32044363b19ea64bb290f85bdbe" as Address;
const q = { chainId: 42161, manager: MANAGER };

describe("lensOperatorsSource", () => {
  it("answers from the contract, never partial", async () => {
    const readContract = vi.fn().mockResolvedValue([OP_A, OP_B]);
    const src = lensOperatorsSource({ enabled: true, clientFor: () => ({ readContract }) as never, lensFor });
    await expect(src.fetch(q)).resolves.toEqual({ data: { operators: [OP_A, OP_B], partial: false } });
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "operators", args: [MANAGER] }),
    );
  });

  // The whole point of preferring this source: the manager that exposed the bug had one operator, set
  // an hour before, and the log scan behind it reported none.
  it("returns an empty list as an answer, not as a failure", async () => {
    const src = lensOperatorsSource({
      enabled: true,
      clientFor: () => ({ readContract: vi.fn().mockResolvedValue([]) }) as never,
      lensFor,
    });
    await expect(src.fetch(q)).resolves.toEqual({ data: { operators: [], partial: false } });
  });

  // A manager whose implementation predates the public getter reverts. That is "asked and refused",
  // not "could not ask": deterministic, so nothing retries it or serves it from a stale snapshot
  // before the cascade falls through to the index and the scan.
  it("declines deterministically when the manager cannot enumerate", async () => {
    const src = lensOperatorsSource({
      enabled: true,
      clientFor: () => ({ readContract: vi.fn().mockRejectedValue(new Error("execution reverted")) }) as never,
      lensFor,
    });
    await expect(src.fetch(q)).rejects.toMatchObject({ deterministic: true });
  });

  it.each([
    ["no RPC for the chain", () => undefined, lensFor],
    ["no lens address for the chain", () => ({ readContract: vi.fn() }) as never, () => undefined],
  ])("declines when there is %s", async (_name, clientFor, lens) => {
    const src = lensOperatorsSource({ enabled: true, clientFor: clientFor as never, lensFor: lens as never });
    await expect(src.fetch(q)).rejects.toBeInstanceOf(SourceUnavailable);
  });
});
