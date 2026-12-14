import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeLedger, LedgerRpcUnavailable, LedgerUnavailable } from "./service";

describe("ledger answer when the RPC fails (task_291)", () => {
  it("throws LedgerUnavailable without the RPC URL's key", async () => {
    const client = {
      getBlockNumber: async () => {
        throw Object.assign(new Error("HTTP request failed.\n\nStatus: 401\nURL: https://rpc.example/SECRETKEY\nRequest body: {}"), {
          shortMessage: "HTTP request failed. URL: https://rpc.example/SECRETKEY",
        });
      },
      readContract: async () => {
        throw new Error("unused");
      },
    };
    const ledger = makeLedger({ clients: new Map([[8453, client]]), dir: mkdtempSync(join(tmpdir(), "ledger-svc-")) });
    const err = await ledger.answer(8453, "0x2960102e088f56860295f0807d1f025dc7adb7bc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(err).toBeInstanceOf(LedgerRpcUnavailable);
    expect((err as Error).message).toContain("rpc.example");
    expect((err as Error).message).not.toContain("SECRETKEY");
  });
});
