import { describe, expect, it, vi } from "vitest";
import {
  aggregate,
  buildVersion,
  healthReport,
  probeChain,
  probeSubgraph,
  probedChainIds,
  type HealthCheck,
} from "@/lib/server/health";

// These probes exist to catch states in which the app answers 200 and serves nothing — a dead RPC,
// a Graph key that never reached the container, a lens address pointing at empty space. So the
// tests are mostly about failure: a probe that cannot fail is not monitoring.

const check = (over: Partial<HealthCheck> = {}): HealthCheck => ({
  name: "x",
  ok: true,
  ms: 1,
  critical: true,
  ...over,
});

const jsonResponse = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe("aggregate", () => {
  it("is ok when every critical check passed", () => {
    expect(aggregate([check(), check({ ok: false, critical: false })])).toBe("ok");
  });

  it("degrades on one failing critical check, but does not fail", () => {
    expect(aggregate([check(), check({ ok: false })])).toBe("degraded");
  });

  it("fails only when nothing critical answers", () => {
    expect(aggregate([check({ ok: false }), check({ ok: false })])).toBe("fail");
  });

  it("ignores non-critical checks entirely — a flaky testnet is not an outage", () => {
    expect(aggregate([check({ ok: false, critical: false })])).toBe("ok");
  });

  it("is ok when there is nothing critical to judge", () => {
    expect(aggregate([])).toBe("ok");
  });
});

describe("probeChain", () => {
  const env = { UNICHAIN_RPC_URL: "https://rpc.example/key" };

  it("passes when the upstream returns a block and the lens has code", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        { id: 1, result: "0x10" },
        { id: 2, result: "0x6080" },
      ]),
    );
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out.ok).toBe(true);
    expect(out.detail).toBe("block 16");
    expect(out.critical).toBe(true);
  });

  it("fails when the deployed lens address has no code — a wrong address reads like a healthy chain", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        { id: 1, result: "0x10" },
        { id: 2, result: "0x" },
      ]),
    );
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/no code at lens/);
  });

  it("names the missing variable but never the URL, which carries the provider key", async () => {
    const out = await probeChain(130, { env: {} });
    expect(out.ok).toBe(false);
    expect(out.detail).toBe("UNICHAIN_RPC_URL not set");
  });

  it("reports an upstream HTTP error without a body", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 502));
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "upstream HTTP 502" });
  });

  it("surfaces a JSON-RPC error instead of pretending the chain answered", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([{ id: 1, error: { message: "rate limited" } }]));
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "rate limited" });
  });

  it("turns a hanging upstream into a failed check, not a thrown request", async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "TimeoutError" });
  });

  it("marks the testnet non-critical so its flakiness cannot degrade production", async () => {
    const out = await probeChain(1301, { env: {} });
    expect(out.critical).toBe(false);
  });
});

describe("probeSubgraph", () => {
  it("fails loudly when the key never reached the container (the task_056 state)", async () => {
    const out = await probeSubgraph({ env: {} });
    expect(out).toMatchObject({ ok: false, critical: true, detail: "THEGRAPH_API_KEY not set" });
  });

  it("passes on a live _meta block", async () => {
    let requested = "";
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      requested = String(url);
      return jsonResponse({ data: { _meta: { block: { number: 42 } } } });
    });
    const out = await probeSubgraph({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: true, detail: "indexed to block 42" });
    // The caller-supplied key must be the one that reaches the gateway, not whatever the ambient
    // process.env happens to hold.
    expect(requested).toContain("deadbeef");
  });

  it("fails when the gateway answers without _meta — an authenticated 200 is not an answer", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ errors: [{ message: "bad key" }] }));
    const out = await probeSubgraph({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: false, detail: "no _meta block" });
  });

  it("reports a gateway HTTP failure", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429));
    const out = await probeSubgraph({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: false, detail: "gateway HTTP 429" });
  });
});

describe("buildVersion", () => {
  it("reports the deployed commit", () => {
    expect(buildVersion({ APP_COMMIT: "abc1234" })).toBe("abc1234");
  });

  it("falls back to dev, never to an empty string", () => {
    expect(buildVersion({})).toBe("dev");
    expect(buildVersion({ APP_COMMIT: "" })).toBe("dev");
  });
});

describe("healthReport", () => {
  it("probes every routable chain plus the subgraph, and fails when nothing critical answers", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    // `log` is stubbed in every case but the one that asserts on it — a probe failure prints, and
    // six lines per case would bury the suite's own output.
    const report = await healthReport({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {}, log: () => {} });

    expect(report.checks).toHaveLength(probedChainIds().length + 1);
    expect(report.status).toBe("fail");
    expect(report.version).toBe("dev");
    expect(report.checks.map((c) => c.name)).toContain("subgraph");
  });

  it("degrades — not fails — when only the subgraph is missing", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([{ id: 1, result: "0x1" }, { id: 2, result: "0x60" }]));
    const env = Object.fromEntries(
      ["MAINNET_RPC_URL", "UNICHAIN_RPC_URL", "UNICHAIN_SEPOLIA_RPC_URL", "ARBITRUM_RPC_URL", "BASE_RPC_URL"].map(
        (k) => [k, "https://rpc.example/key"],
      ),
    );
    const report = await healthReport({ fetchImpl: fetchImpl as unknown as typeof fetch, env, log: () => {} });
    expect(report.status).toBe("degraded");
    expect(report.checks.find((c) => c.name === "subgraph")?.ok).toBe(false);
  });

  // The 2026-08-11 incident in one sentence: `status` said something was wrong and nothing said
  // what. These four cases are the fix — a caller that reads only the head of the body still learns
  // the name (task_060).
  describe("failed", () => {
    const allRpcEnv = Object.fromEntries(
      ["MAINNET_RPC_URL", "UNICHAIN_RPC_URL", "UNICHAIN_SEPOLIA_RPC_URL", "ARBITRUM_RPC_URL", "BASE_RPC_URL"].map(
        (k) => [k, "https://rpc.example/key"],
      ),
    );
    const healthyRpc = () => jsonResponse([{ id: 1, result: "0x1" }, { id: 2, result: "0x60" }]);

    it("names every failing check, and survives a truncated body", async () => {
      const fetchImpl = vi.fn(async () => healthyRpc());
      const report = await healthReport({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: allRpcEnv,
        log: () => {},
      });

      expect(report.failed).toEqual(["subgraph"]);
      // The head of the serialized body carries the answer — the property this exists for.
      expect(JSON.stringify(report).slice(0, 60)).toContain("subgraph");
    });

    it("is empty when everything answered", async () => {
      const fetchImpl = vi.fn(async (url: string) =>
        String(url).includes("rpc.example")
          ? healthyRpc()
          : jsonResponse({ data: { _meta: { block: { number: 42 } } } }),
      );
      const report = await healthReport({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: { ...allRpcEnv, THEGRAPH_API_KEY: "key" },
        log: () => {},
      });

      expect(report.status).toBe("ok");
      expect(report.failed).toEqual([]);
    });

    it("names a non-critical failure the status deliberately ignores", async () => {
      const { UNICHAIN_SEPOLIA_RPC_URL: _dropped, ...withoutTestnet } = allRpcEnv;
      const fetchImpl = vi.fn(async (url: string) =>
        String(url).includes("rpc.example")
          ? healthyRpc()
          : jsonResponse({ data: { _meta: { block: { number: 42 } } } }),
      );
      const report = await healthReport({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: { ...withoutTestnet, THEGRAPH_API_KEY: "key" },
        log: () => {},
      });

      // A flaky testnet is not an outage, but it is still something that broke.
      expect(report.status).toBe("ok");
      expect(report.failed).toEqual(["rpc:1301"]);
    });

    it("logs one line per failure and nothing when healthy", async () => {
      const lines: string[] = [];
      const failing = vi.fn(async () => {
        throw new Error("network down");
      });
      await healthReport({ fetchImpl: failing as unknown as typeof fetch, env: {}, log: (l) => lines.push(l) });

      expect(lines).toHaveLength(probedChainIds().length + 1);
      const first = JSON.parse(lines[0]) as { evt: string; name: string; detail: string | null };
      expect(first.evt).toBe("health.probe.failed");
      expect(first.name).toBe(`rpc:${probedChainIds()[0]}`);
      expect(first.detail).toBeTruthy();

      const quiet: string[] = [];
      const healthy = vi.fn(async (url: string) =>
        String(url).includes("rpc.example")
          ? healthyRpc()
          : jsonResponse({ data: { _meta: { block: { number: 42 } } } }),
      );
      await healthReport({
        fetchImpl: healthy as unknown as typeof fetch,
        env: { ...allRpcEnv, THEGRAPH_API_KEY: "key" },
        log: (l) => quiet.push(l),
      });
      expect(quiet).toEqual([]);
    });
  });
});
