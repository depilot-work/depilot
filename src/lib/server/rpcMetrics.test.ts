import { describe, expect, it } from "vitest";
import { methodsOf } from "@/lib/server/rpcMetrics";

// methodsOf is the parser the allowlist will be built on top of (task_046 step 1), so it has to be
// right about the shapes a JSON-RPC endpoint really receives — including the hostile ones, since the
// whole point of the allowlist is that this endpoint is reachable by anyone.

describe("methodsOf", () => {
  it("reads a single call", () => {
    expect(methodsOf('{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}')).toEqual({
      methods: ["eth_chainId"],
      batch: 1,
      span: undefined,
    });
  });

  it("reads every method in a batch, in order", () => {
    const body = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "eth_call" },
      { jsonrpc: "2.0", id: 2, method: "eth_blockNumber" },
    ]);
    const out = methodsOf(body);
    expect(out.methods).toEqual(["eth_call", "eth_blockNumber"]);
    expect(out.batch).toBe(2);
  });

  it("never throws on a malformed body — an unparseable request is data too", () => {
    expect(methodsOf("not json").methods).toEqual(["<unparseable>"]);
    expect(methodsOf("").methods).toEqual(["<unparseable>"]);
  });

  it("ignores entries with no usable method rather than recording junk", () => {
    const body = JSON.stringify([{ method: "eth_call" }, { method: 42 }, {}]);
    const out = methodsOf(body);
    expect(out.methods).toEqual(["eth_call"]);
    expect(out.batch).toBe(3); // still three calls of upstream work
  });

  it("captures the eth_getLogs block span, which is what makes that call expensive", () => {
    const body = JSON.stringify({
      method: "eth_getLogs",
      params: [{ fromBlock: "0x1", toBlock: "0x2711" }], // 1 → 10001
    });
    expect(methodsOf(body).span).toBe(10_000);
  });

  it("reports the widest span in a batch", () => {
    const body = JSON.stringify([
      { method: "eth_getLogs", params: [{ fromBlock: "0x0", toBlock: "0xa" }] },
      { method: "eth_getLogs", params: [{ fromBlock: "0x0", toBlock: "0x64" }] },
    ]);
    expect(methodsOf(body).span).toBe(100);
  });

  // An unbounded range is the interesting case for a span cap, and it carries no numeric width —
  // recording it as absent rather than as 0 keeps it from dragging a max/percentile down.
  it("leaves the span absent for an unbounded range", () => {
    const body = JSON.stringify({ method: "eth_getLogs", params: [{ fromBlock: "earliest", toBlock: "latest" }] });
    expect(methodsOf(body).span).toBeUndefined();
  });

  it("leaves the span absent when the range is not given at all", () => {
    const body = JSON.stringify({ method: "eth_getLogs", params: [{ address: "0xabc" }] });
    expect(methodsOf(body).span).toBeUndefined();
  });

  it("does not confuse another method's params for a log span", () => {
    const body = JSON.stringify({ method: "eth_call", params: [{ fromBlock: "0x1", toBlock: "0x99" }] });
    expect(methodsOf(body).span).toBeUndefined();
  });
});
