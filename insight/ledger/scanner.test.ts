import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LedgerScanner } from "./scanner";

describe("LedgerScanner errors", () => {
  it("never keeps the RPC URL (it carries the provider key) in the error it serves", async () => {
    const client = {
      getBlockNumber: async () => {
        throw Object.assign(new Error("HTTP request failed.\n\nStatus: 401\nURL: https://old-wave.quiknode.pro/secretkey123/\nRequest body: {}"), {
          shortMessage: "HTTP request failed. URL: https://old-wave.quiknode.pro/secretkey123/",
        });
      },
    };
    const s = new LedgerScanner({ chainId: 8453, client: client as never, dir: mkdtempSync(join(tmpdir(), "ledger-")) });
    await s.tick();
    expect(s.lastError).toBeDefined();
    expect(s.lastError).not.toContain("secretkey123");
    expect(s.lastError).toContain("old-wave.quiknode.pro");
  });
});

describe("LedgerScanner prices without archive state", () => {
  it("prices a change by the pool's last Swap before it when getSlot0 at block − 1 is refused", async () => {
    // Real Base manager 0x2960…b7bc, the executor's narrowing at block 68094951 (task_289).
    const M = "0x2960102e088f56860295f0807d1f025dc7adb7bc";
    const PM = "0x498581ff718922c3f8e6a244956af099b2652b2b";
    const POOL = "0x23daa22d82b17ba6204d6230506ad2a9d756cfaba4d7b4758237905e67afa370";
    const SALT = "0x6e7e208e439c5f67dfcdb4c56afd7e709752fb50e6cf35184b9f63ee37f27af0";
    const word = (v: bigint) => (v < 0n ? (1n << 256n) + v : v).toString(16).padStart(64, "0");
    const modify = (tl: number, tu: number, dL: bigint, logIndex: number) => ({
      address: PM,
      topics: ["0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec", POOL, `0x${M.slice(2).padStart(64, "0")}`],
      data: `0x${word(BigInt(tl))}${word(BigInt(tu))}${word(dL)}${SALT.slice(2)}`,
      logIndex,
    });
    const swapLog = {
      address: PM,
      topics: ["0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f", POOL, `0x${"11".repeat(32)}`],
      data: `0x${word(1n)}${word(-1n)}${word(2997216784498246235472992n)}${word(1n)}${word(-203659n)}${word(20000n)}`,
      blockNumber: "0x40f0000",
      transactionHash: `0x${"22".repeat(32)}`,
      logIndex: "0x3",
    };
    const tx = `0x${"33".repeat(32)}`;
    const client = {
      getBlockNumber: async () => 68094961n,
      request: async ({ params: [q] }: { params: [{ address?: string; topics: (string | string[] | null)[] }] }) => {
        if (q.topics[0] === "0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec")
          return [{ ...modify(-204400, -202800, 937585610653n, 2), blockNumber: "0x40f0de7", transactionHash: tx, logIndex: "0x2" }];
        if (q.topics[0] === "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f") return [swapLog];
        return [];
      },
      getTransactionReceipt: async () => ({
        blockNumber: 68094951n,
        transactionIndex: 4,
        transactionHash: tx,
        logs: [modify(-204400, -197200, -841366391264n, 1), modify(-204400, -202800, 937585610653n, 2)],
      }),
      getBlock: async () => ({ timestamp: 1796809955n }),
      readContract: async () => {
        throw new Error("historical state is not available");
      },
    };
    const s = new LedgerScanner({ chainId: 8453, client: client as never, dir: mkdtempSync(join(tmpdir(), "ledger-")), chunksPerTick: 1 });
    s.state.managers = [M];
    s.state.cursor = "68094950";
    await s.tick();
    expect(s.lastError).toBeUndefined();
    const changes = s.state.changes[M];
    expect(changes).toHaveLength(2);
    expect(changes.every((c) => c.sqrtPriceX96 === "2997216784498246235472992")).toBe(true);
  });
});
