import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetFallbackState } from "@/lib/server/rpcUpstream";

// task_275: a key out of requests — in any of the shapes providers say it — sends the request to the reserve.
const { POST } = await import("./route");

const PRIMARY = "https://primary.example/key";
const RESERVE = "https://reserve.example/key";
const ok = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x10" }), { status: 200 });
let ip = 0;
const call = () =>
  POST(
    new NextRequest("http://localhost/api/rpc/42161", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": `10.9.0.${++ip % 250}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
    }),
    { params: Promise.resolve({ chainId: "42161" }) },
  );

describe("/api/rpc reserve fallback (task_275)", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    resetFallbackState();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("ARBITRUM_RPC_URL", PRIMARY);
    vi.stubEnv("ARBITRUM_RPC_URL_FALLBACK", RESERVE);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));

  it.each([
    ["HTTP 429", () => new Response("", { status: 429 })],
    ["HTTP 402", () => new Response("quota", { status: 402 })],
    ["a limit error inside a 200", () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32007, message: "request limit reached" } }))],
  ])("moves to the reserve on %s, then skips the primary for the cooldown", async (_, limited) => {
    fetchMock.mockResolvedValueOnce(limited()).mockResolvedValue(ok());
    const r = await call();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ result: "0x10" });
    expect(urls()).toEqual([PRIMARY, RESERVE]);
    await call();
    expect(urls()).toEqual([PRIMARY, RESERVE, RESERVE]);
  });

  it("moves to the reserve when the primary connection fails, not when it times out", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValue(ok());
    expect((await call()).status).toBe(200);
    expect(urls()).toEqual([PRIMARY, RESERVE]);

    resetFallbackState();
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("t"), { name: "TimeoutError" }));
    expect((await call()).status).toBe(504);
    expect(urls()).toEqual([PRIMARY]);
  });

  it("passes real answers and real errors through without touching the reserve", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } })));
    expect(await (await call()).json()).toMatchObject({ error: { code: 3 } });
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    expect((await call()).status).toBe(503);
    expect(urls()).toEqual([PRIMARY, PRIMARY]);
  });

  it("without a reserve behaves as before", async () => {
    vi.stubEnv("ARBITRUM_RPC_URL_FALLBACK", "");
    fetchMock.mockResolvedValueOnce(new Response("", { status: 429 }));
    expect((await call()).status).toBe(429);
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await call()).status).toBe(504);
    expect(urls()).toEqual([PRIMARY, PRIMARY]);
  });
});
