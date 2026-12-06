import { describe, expect, it } from "vitest";
import { createPublicClient } from "viem";
import { arbitrum } from "viem/chains";
import { rpcTransport } from "./chain.js";

// task_282: the reserve takes over when the primary is out of requests, and is never asked otherwise.
describe("rpcTransport", () => {
  const rpc = (status: number, hits: string[], name: string) =>
    (async (_input: RequestInfo | URL, init?: RequestInit) => {
      hits.push(name);
      const { id } = JSON.parse(String(init?.body));
      return status === 200
        ? new Response(JSON.stringify({ jsonrpc: "2.0", id, result: "0x10" }), { status, headers: { "content-type": "application/json" } })
        : new Response("Too Many Requests", { status });
    }) as typeof fetch;

  const client = (primary: typeof fetch, reserve: typeof fetch) => {
    // One fetchFn per endpoint: route by URL.
    const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("reserve") ? reserve(input, init) : primary(input, init)) as typeof fetch;
    return createPublicClient({ chain: arbitrum, transport: rpcTransport("https://primary.example.com", "https://reserve.example.com", { fetchFn, retryDelay: 1 }) });
  };

  it("moves to the reserve on 429", async () => {
    const hits: string[] = [];
    const c = client(rpc(429, hits, "primary"), rpc(200, hits, "reserve"));
    expect(await c.getBlockNumber()).toBe(16n);
    expect(hits.filter((h) => h === "primary").length).toBeLessThanOrEqual(2);
    expect(hits.at(-1)).toBe("reserve");
  });

  it("does not touch the reserve while the primary answers", async () => {
    const hits: string[] = [];
    const c = client(rpc(200, hits, "primary"), rpc(200, hits, "reserve"));
    expect(await c.getBlockNumber()).toBe(16n);
    expect(hits).toEqual(["primary"]);
  });

  it("is a plain http transport without a reserve", () => {
    expect(rpcTransport("https://primary.example.com")({ chain: arbitrum }).config.type).toBe("http");
    expect(rpcTransport("https://primary.example.com", "https://reserve.example.com")({ chain: arbitrum }).config.type).toBe("fallback");
  });
});
