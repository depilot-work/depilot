import { describe, it, expect, vi } from "vitest";
import { fetchOperators } from "./operators";

const MGR = "0xManager00000000000000000000000000000000" as const;
const A = "0xAaA1111111111111111111111111111111111111" as const;
const B = "0xBbB2222222222222222222222222222222222222" as const;
const ev = (operator: string, allowed: boolean) => ({ args: { operator, allowed } });

describe("fetchOperators — folds OperatorSet logs (last per operator wins)", () => {
  it("returns only currently-allowed operators", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      getLogs: vi.fn(async () => [ev(A, true), ev(B, true), ev(A, false)]),
    };
    expect(await fetchOperators(client, MGR)).toEqual([B]);
  });

  it("re-enabling after a disable keeps the operator", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      getLogs: vi.fn(async () => [ev(A, true), ev(A, false), ev(A, true)]),
    };
    expect(await fetchOperators(client, MGR)).toEqual([A]);
  });

  it("falls back to chunked paging when the full-range query throws", async () => {
    let call = 0;
    const client = {
      getBlockNumber: vi.fn(async () => 12_000n),
      getLogs: vi.fn(async () => {
        call += 1;
        if (call === 1) throw new Error("range too wide");
        return call === 2 ? [ev(A, true)] : [ev(B, true)];
      }),
    };
    const out = await fetchOperators(client, MGR, { fromBlock: 0n });
    expect(call).toBeGreaterThan(1);
    expect(out.sort()).toEqual([A, B].sort());
  });

  it("empty log set → no operators", async () => {
    const client = { getBlockNumber: vi.fn(async () => 1n), getLogs: vi.fn(async () => []) };
    expect(await fetchOperators(client, MGR)).toEqual([]);
  });
});
