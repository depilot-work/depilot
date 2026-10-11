import { describe, expect, it, vi } from "vitest";
import { chainHistorySource } from "./chainHistory.js";
import { SourceUnavailable } from "./types.js";

// task_165: from the factory block the scan spans 2.8 M blocks on Unichain and 27 M on Arbitrum
// against a 2 M chunked cap, and came back truncated for every salt — after up to 200 getLogs calls.
describe("chainHistorySource", () => {
  const salt = "0xa90b823000000000000000000000000000000000000000000000000000000000" as const;

  it("declines, deterministically and without a single getLogs, when the span cannot fit a scan", async () => {
    const getLogs = vi.fn();
    const client = { getBlockNumber: async () => 513_800_000n, getLogs, getBlock: vi.fn(), getTransaction: vi.fn() };
    const s = chainHistorySource({ enabled: true, clientFor: () => client, fromBlockFor: () => 486_143_228n });
    const err = await s.fetch({ chainId: 42161, manager: "0xcd302d069307312ef0a48ee2de6c41cd9754477b", salt }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceUnavailable);
    expect(err.deterministic).toBe(true);
    expect(err.message).toContain("27656772 blocks");
    expect(getLogs).not.toHaveBeenCalled();
  });

  it("still scans when the span fits (Ethereum: ~0.6 M blocks)", async () => {
    const getLogs = vi.fn(async () => []);
    const client = { getBlockNumber: async () => 26_168_000n, getLogs, getBlock: vi.fn(), getTransaction: vi.fn() };
    const s = chainHistorySource({ enabled: true, clientFor: () => client, fromBlockFor: () => 25_580_292n });
    const r = await s.fetch({ chainId: 1, manager: "0x5470afc9441700ab3c0d21c59675b296bbd89cd8", salt });
    expect(getLogs).toHaveBeenCalled();
    expect(r.data).toHaveLength(1);
  });
});
