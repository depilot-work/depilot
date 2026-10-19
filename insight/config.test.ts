import { describe, expect, it } from "vitest";
import { loadConfig, makeClients, rpcUrlFor } from "./config.js";

// The environment has to be able to say "these chains and no others". Merging over a default map can
// only add or rename, never drop — and a chain that cannot be dropped keeps answering from whatever
// rows an earlier backfill left in its schema.
describe("INSIGHT_SCHEMAS", () => {
  const env = (v?: string) => ({ ...(v === undefined ? {} : { INSIGHT_SCHEMAS: v }) }) as NodeJS.ProcessEnv;

  it("is the whole list when set, not an overlay", () => {
    expect(loadConfig(env("1:eth,130:uni")).schemas).toEqual({ 1: "eth", 130: "uni" });
  });

  it("keeps the built-in map when unset", () => {
    expect(loadConfig(env()).schemas).toEqual({ 1: "eth", 130: "uni", 8453: "base", 42161: "arb" });
  });

  it("treats an empty value as unset rather than as an empty list", () => {
    // A variable left blank in an env file is a deployment that never configured it, not one that asked
    // for no chains at all — and reading it as "no chains" would silently disable the index.
    expect(loadConfig(env("  ")).schemas).toEqual({ 1: "eth", 130: "uni", 8453: "base", 42161: "arb" });
  });

  it("skips malformed pairs and keeps the rest", () => {
    expect(loadConfig(env("1:eth,nonsense,:orphan,130:uni")).schemas).toEqual({ 1: "eth", 130: "uni" });
  });

  it("trims the schema name", () => {
    expect(loadConfig(env("1: eth ")).schemas).toEqual({ 1: "eth" });
  });
});

// task_176: a consumer can move to its own provider key without touching the variable the site reads.
describe("rpcUrlFor / makeClients", () => {
  const env = { ARBITRUM_RPC_URL: "https://shared/k", MONITOR_RPC_URL_42161: "https://own/k" } as NodeJS.ProcessEnv;

  it("prefers the per-process override, then the shared variable", () => {
    expect(rpcUrlFor(42161, env, "MONITOR_RPC_URL_")).toEqual({ url: "https://own/k", from: "MONITOR_RPC_URL_42161" });
    expect(rpcUrlFor(42161, env)).toEqual({ url: "https://shared/k", from: "ARBITRUM_RPC_URL" });
    expect(rpcUrlFor(8453, env, "MONITOR_RPC_URL_")).toBeUndefined();
  });

  it("builds a client only for configured chains and routes requests through the given fetch", async () => {
    const seen: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 0, result: "0x10" }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const clients = makeClients(env, { overridePrefix: "MONITOR_RPC_URL_", retryDelayMs: 1, fetchFor: () => fetchFn });
    expect([...clients.keys()]).toEqual([42161]);
    await expect(clients.get(42161)!.getBlockNumber()).resolves.toBe(16n);
    expect(seen).toEqual(["https://own/k"]);
  });
});
