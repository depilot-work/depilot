import { describe, it, expect, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress } from "viem";
import { fetchOperators, OPERATOR_SET_EVENT } from "./operators";

const MGR = "0xManager00000000000000000000000000000000" as const; // param only — never decoded
const A = "0xaaa1111111111111111111111111111111111111" as const;
const B = "0xbbb2222222222222222222222222222222222222" as const;

// A real encoded OperatorSet log (operator indexed → topic; allowed non-indexed → data), matching
// what the on-chain getLogs returns and what fetchOperators now decodes via decodeEventLog.
const ev = (operator: `0x${string}`, allowed: boolean) => ({
  topics: encodeEventTopics({ abi: [OPERATOR_SET_EVENT], eventName: "OperatorSet", args: { operator } }),
  data: encodeAbiParameters([{ type: "bool" }], [allowed]),
});

describe("fetchOperators — folds OperatorSet logs (last per operator wins)", () => {
  it("returns only currently-allowed operators", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      getLogs: vi.fn(async () => [ev(A, true), ev(B, true), ev(A, false)]),
    };
    expect(await fetchOperators(client, MGR)).toEqual({ operators: [getAddress(B)], truncated: false });
  });

  it("re-enabling after a disable keeps the operator", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      getLogs: vi.fn(async () => [ev(A, true), ev(A, false), ev(A, true)]),
    };
    expect(await fetchOperators(client, MGR)).toEqual({ operators: [getAddress(A)], truncated: false });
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
    expect(out.operators.sort()).toEqual([getAddress(A), getAddress(B)].sort());
    // A full-range query the provider refused, then a clean chunked walk: nothing was skipped.
    expect(out.truncated).toBe(false);
  });

  it("empty log set → no operators", async () => {
    const client = { getBlockNumber: vi.fn(async () => 1n), getLogs: vi.fn(async () => []) };
    expect(await fetchOperators(client, MGR)).toEqual({ operators: [], truncated: false });
  });

  // Regression: the old copy of the chunked loop had no retry and no tolerance, so one failing span
  // rejected the whole call and the operators page rendered an empty list on a manager that has them.
  it("survives a transient span failure instead of blanking the list", async () => {
    const seen = new Set<string>();
    const client = {
      getBlockNumber: vi.fn(async () => 30_000n),
      getLogs: vi.fn(async (args: unknown) => {
        const { fromBlock, toBlock } = args as { fromBlock: bigint; toBlock: bigint };
        if (toBlock - fromBlock > 10_000n) throw new Error("range too wide"); // full-range attempt
        const span = String(fromBlock);
        if (span === "10000" && !seen.has(span)) {
          seen.add(span); // fail once, succeed on the retry
          throw new Error("transient");
        }
        return span === "0" ? [ev(A, true)] : span === "10000" ? [ev(B, true)] : [];
      }),
    };
    const r = await fetchOperators(client, MGR, { fromBlock: 0n });
    expect(r.operators.sort()).toEqual([getAddress(A), getAddress(B)].sort());
    // The span failed once and the retry succeeded, so the history IS complete.
    expect(r.truncated).toBe(false);
  });

  it("keeps the operators it could read when a span fails permanently", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 30_000n),
      getLogs: vi.fn(async (args: unknown) => {
        const { fromBlock, toBlock } = args as { fromBlock: bigint; toBlock: bigint };
        if (toBlock - fromBlock > 10_000n) throw new Error("range too wide");
        if (fromBlock === 10_000n) throw new Error("persistent");
        return fromBlock === 0n ? [ev(A, true)] : [];
      }),
    };
    const partial = await fetchOperators(client, MGR, { fromBlock: 0n });
    expect(partial.operators).toEqual([getAddress(A)]);
    // The dangerous case, and the reason `truncated` is part of the result rather than a log line.
    // The fold is last-write-wins over the whole history, so the span this scan could not read might
    // have held `OperatorSet(A, false)` — leaving a REVOKED operator reported as active. Callers must
    // be able to tell "these are the operators" from "these are the ones I could see".
    expect(partial.truncated).toBe(true);
  });
});
