import { describe, expect, it } from "vitest";
import { oracleOrMonitor, type OwnedManager } from "./useManagers";

// task_235: the oracle hung (500 after 30 s) and every visit to /app fell through to the log scan.
const A: OwnedManager[] = [{ chainId: 8453, manager: "0x5934dFf2D3485245fD0Eeb7533DA68Dae8e4480d", product: "volatile" }];
const B: OwnedManager[] = [{ chainId: 42161, manager: "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8" }];
const later = <T>(v: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(v), ms));

describe("oracleOrMonitor", () => {
  it("takes the oracle when it answers in time", async () => {
    expect(await oracleOrMonitor(later(A, 5), later(B, 1), 50)).toEqual({ managers: A, source: "oracle" });
  });
  it("takes the monitor when the oracle is slow or failed", async () => {
    expect(await oracleOrMonitor(later(A, 500), later(B, 1), 20)).toEqual({ managers: B, source: "monitor" });
    expect(await oracleOrMonitor(Promise.resolve(null), later(B, 5), 50)).toEqual({ managers: B, source: "monitor" });
  });
  it("waits the slow oracle out when the monitor cannot say, and gives up when neither can", async () => {
    expect(await oracleOrMonitor(later(A, 40), Promise.resolve(null), 10)).toEqual({ managers: A, source: "oracle" });
    expect(await oracleOrMonitor(Promise.resolve(null), Promise.resolve(null), 10)).toBeNull();
  });
});
