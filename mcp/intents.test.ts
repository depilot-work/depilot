import { describe, it, expect } from "vitest";
import type { Abi, Address, Hex } from "viem";
import { computeIntentId, IntentStore, type Intent } from "./intents.js";

// An intent is a proposed-but-unsent transaction. Its id is what the agent hands back to execute, so
// the id's determinism and the store's single-use behaviour are the difference between "the human
// approved this plan" and "the human approved some plan".

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const OTHER = "0x467a9803a6db51efbef9cda3837750264d86fa41" as Address;
const ABI = [
  { type: "function", name: "claimFees", inputs: [{ type: "bytes32", name: "salt" }], outputs: [], stateMutability: "nonpayable" },
] as const satisfies Abi;
const SALT = `0x${"11".repeat(32)}` as Hex;

const args = (over: Partial<Parameters<typeof computeIntentId>[0]> = {}) => ({
  chainId: 42161,
  manager: MANAGER,
  abi: ABI as unknown as Abi,
  functionName: "claimFees",
  callArgs: [SALT] as readonly unknown[],
  blockNumber: 1000n,
  ...over,
});

const intent = (over: Partial<Intent> = {}): Intent => ({
  id: computeIntentId(args()),
  op: "claim_fees",
  manager: MANAGER,
  managerType: "volatile",
  chainId: 42161,
  functionName: "claimFees",
  args: [SALT],
  abi: ABI as unknown as Abi,
  createdBlock: 1000n,
  spendByToken: {},
  summary: {},
  ...over,
});

describe("computeIntentId", () => {
  it("is deterministic in the plan's contents and its block", () => {
    expect(computeIntentId(args())).toBe(computeIntentId(args()));
  });

  it("changes when the block moves, so a re-proposal is a new id", () => {
    expect(computeIntentId(args({ blockNumber: 1001n }))).not.toBe(computeIntentId(args()));
  });

  it("changes with the manager, the chain and the calldata", () => {
    const base = computeIntentId(args());
    expect(computeIntentId(args({ manager: OTHER }))).not.toBe(base);
    expect(computeIntentId(args({ chainId: 1 }))).not.toBe(base);
    expect(computeIntentId(args({ callArgs: [`0x${"22".repeat(32)}` as Hex] }))).not.toBe(base);
  });
});

describe("IntentStore", () => {
  it("stores and fetches, id case-insensitively", () => {
    const s = new IntentStore();
    const i = intent();
    s.put(i);
    expect(s.get(i.id.toUpperCase())?.op).toBe("claim_fees");
  });

  it("returns undefined for an unknown id rather than something adjacent", () => {
    expect(new IntentStore().get(`0x${"ff".repeat(32)}`)).toBeUndefined();
  });

  it("is single-use: a deleted intent cannot be executed again", () => {
    const s = new IntentStore();
    const i = intent();
    s.put(i);
    s.delete(i.id);
    expect(s.get(i.id)).toBeUndefined();
  });

  it("clear() drops every pending intent and says how many", () => {
    // A wallet switch invalidates all of them — they were simulated from the old operator, who the new
    // one may not even be authorized alongside.
    const s = new IntentStore();
    s.put(intent());
    s.put(intent({ id: computeIntentId(args({ blockNumber: 2000n })) }));
    expect(s.clear()).toBe(2);
    expect(s.clear()).toBe(0);
  });

  it("hands back the SAME object, which is what makes the broadcast flag stick", () => {
    // write.ts sets `intent.broadcast` on the object it got from the store. If the store copied, the
    // flag would be lost and a failed-after-broadcast execute would be replayable again.
    const s = new IntentStore();
    const i = intent();
    s.put(i);
    const got = s.get(i.id)!;
    got.broadcast = { at: 1 };
    expect(s.get(i.id)?.broadcast).toEqual({ at: 1 });
  });

  describe("isExpired", () => {
    const s = new IntentStore();
    const i = intent({ createdBlock: 1000n });

    it("is fresh inside the TTL", () => {
      expect(s.isExpired(i, 1200n, 200)).toBe(false);
    });

    it("expires strictly past the TTL", () => {
      expect(s.isExpired(i, 1201n, 200)).toBe(true);
    });

    it("is not fooled by a chain that has not advanced", () => {
      expect(s.isExpired(i, 1000n, 200)).toBe(false);
    });
  });
});
