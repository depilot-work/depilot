import { describe, expect, it, vi } from "vitest";
import shelfFixture from "@/lib/data/__fixtures__/think-tank-shelf.json";
import catalogFixture from "@/lib/data/__fixtures__/think-tank-catalog.json";
import {
  aggregate,
  checkerKeyMatches,
  buildVersion,
  discoveryChainIds,
  healthReport,
  probeThinkTankShelf,
  probeChain,
  probeDiscovery,
  probeSubgraph,
  probeSubgraphSource,
  SUBGRAPH_MAX_LAG_SECONDS,
  pricesChainIds,
  probedChainIds,
  subgraphChainIds,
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

/** An `eth_getBlockByNumber("latest", false)` result: block `n`, produced `ageSeconds` ago (task_246). */
const headBlock = (n = 16, ageSeconds = 0) => ({
  number: `0x${n.toString(16)}`,
  timestamp: `0x${(Math.floor(Date.now() / 1000) - ageSeconds).toString(16)}`,
});

describe("probeDiscovery — возраст снимка", () => {
  const jsonPools = (over: Record<string, unknown> = {}) =>
    jsonResponse({ pools: [{ poolId: "0x1" }], source: "gateway", ...over });

  it("краснеет на снимке старше двух TTL, даже когда пулы отдаются", async () => {
    // Состояние 2026-08-21: витрина отвечала 200 с одним пулом из записи четырёхчасовой давности при
    // TTL в час, ревалидация падала 561 раз в сутки, а `failed[]` был пуст. ДО task_072 ЭТОТ ТЕСТ
    // ПАДАЕТ: старая проба смотрела только на длину списка.
    const now = () => 1_700_000_000_000;
    const fetchImpl = vi.fn(async () => jsonPools({ updatedAt: now() - 4 * 3600_000 }));
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch, now });

    expect(out.ok).toBe(false);
    expect(out.detail).toContain("240m old");
    expect(out.detail).toContain("stale beyond 2x TTL");
  });

  it("не краснеет на снимке в пределах порога: ленивая ревалидация штатно опаздывает", async () => {
    const now = () => 1_700_000_000_000;
    const fetchImpl = vi.fn(async () => jsonPools({ updatedAt: now() - 90 * 60_000 }));
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch, now });

    expect(out.ok).toBe(true);
    expect(out.detail).toContain("90m old");
  });

  it("называет возраст и когда всё хорошо — иначе по detail не отличить свежее от последнего уцелевшего", async () => {
    const now = () => 1_700_000_000_000;
    const fetchImpl = vi.fn(async () => jsonPools({ updatedAt: now() - 60_000 }));
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch, now });

    expect(out).toMatchObject({ ok: true });
    expect(out.detail).toBe("1 pools via gateway, snapshot 1m old");
  });

  it("перенесённую витрину сабграфа (task_164) не краснит, но говорит, с какого времени она перенесена", async () => {
    const now = () => 1_700_000_000_000;
    const fetchImpl = vi.fn(async () =>
      jsonPools({ source: "subgraph", updatedAt: now() - 60_000, carriedFrom: now() - 3 * 3600_000 }),
    );
    const out = await probeDiscovery(8453, { fetchImpl: fetchImpl as unknown as typeof fetch, now });

    expect(out).toMatchObject({ ok: true });
    expect(out.detail).toBe("1 pools via subgraph, carried 180m, snapshot 1m old");
  });

  it("без updatedAt ведёт себя как раньше: отсутствие поля не повод краснеть", async () => {
    const fetchImpl = vi.fn(async () => jsonPools());
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(out).toMatchObject({ ok: true, detail: "1 pools via gateway" });
  });

  it("пустой ответ по-прежнему краснит раньше проверки возраста", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ pools: [], source: "empty", updatedAt: 0 }));
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(out).toMatchObject({ ok: false, detail: "no pools (source empty)" });
  });
});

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
        { id: 1, result: headBlock() },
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
        { id: 1, result: headBlock() },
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
    expect(out).toMatchObject({ ok: false, detail: "upstream HTTP 502 (rpc.example, 2 attempts, first: HTTP 502)" });
  });

  it("surfaces a JSON-RPC error instead of pretending the chain answered — and does not retry one that will not change", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([{ id: 1, error: { code: -32601, message: "method not found" } }, { id: 2, result: "0x6080" }]),
    );
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "eth_getBlockByNumber: rpc -32601 method not found" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  // task_117: 2026-09-17, eleven times in 1.5 h — the provider let eth_blockNumber through and
  // refused eth_getCode inside the same HTTP 200 batch, and the probe called it "no code at lens".
  // The contract had not moved; the provider's per-second limit had.
  describe("a limit error inside a 200 batch is the provider blinking, not a missing contract", () => {
    const limited = { id: 2, error: { code: -32007, message: "30/second request limit reached" } };
    const clean = [
      { id: 1, result: headBlock() },
      { id: 2, result: "0x6080" },
    ];

    it("passes with a note when the retry answers cleanly", async () => {
      const fetchImpl = vi
        .fn()
        .mockImplementationOnce(async () => jsonResponse([{ id: 1, result: headBlock() }, limited]))
        .mockImplementationOnce(async () => jsonResponse(clean));
      const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
      expect(out).toMatchObject({ ok: true, detail: "block 16 (rpc.example, 2 attempts, first: rpc -32007)" });
    });

    it("names the provider's error when the retry is throttled too — never 'no code'", async () => {
      const fetchImpl = vi.fn(async () => jsonResponse([{ id: 1, result: headBlock() }, limited]));
      const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
      expect(out.ok).toBe(false);
      expect(out.detail).toBe(
        "eth_getCode: rpc -32007 30/second request limit reached (rpc.example, 2 attempts, first: rpc -32007)",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("treats a batch that came back without the eth_getCode row the same way", async () => {
      const fetchImpl = vi.fn(async () => jsonResponse([{ id: 1, result: headBlock() }]));
      const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
      expect(out).toMatchObject({
        ok: false,
        detail: "eth_getCode: no row in batch response (rpc.example, 2 attempts, first: 1/2 rows)",
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("recognises the limit by message when the code is a provider's own", async () => {
      const fetchImpl = vi
        .fn()
        .mockImplementationOnce(async () =>
          jsonResponse([{ id: 1, result: headBlock() }, { id: 2, error: { code: -32000, message: "Too Many Requests" } }]),
        )
        .mockImplementationOnce(async () => jsonResponse(clean));
      const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
      expect(out).toMatchObject({ ok: true, detail: "block 16 (rpc.example, 2 attempts, first: rpc -32000)" });
    });
  });

  it("turns a hanging upstream into a failed check, not a thrown request — after a second try", async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "TimeoutError" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  // task_062: Base stalled to its full budget four times in a day while the public RPC answered in
  // 200 ms. A blink is not an outage; the check says it took two attempts, and names the host.
  it("passes when the upstream blinks once and answers on the retry, and says so", async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      })
      .mockImplementationOnce(async () => jsonResponse([{ id: 1, result: headBlock() }, { id: 2, result: "0x6080" }]));
    const out = await probeChain(130, { fetchImpl: fetchImpl as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: true, detail: "block 16 (rpc.example, 2 attempts, first: TimeoutError)" });
  });

  it("retries a 429 or 5xx but not a 4xx that will not change", async () => {
    const limited = vi.fn(async () => jsonResponse({}, 429));
    const out = await probeChain(130, { fetchImpl: limited as unknown as typeof fetch, env });
    expect(out).toMatchObject({ ok: false, detail: "upstream HTTP 429 (rpc.example, 2 attempts, first: HTTP 429)" });
    expect(limited).toHaveBeenCalledTimes(2);

    const forbidden = vi.fn(async () => jsonResponse({}, 403));
    await probeChain(130, { fetchImpl: forbidden as unknown as typeof fetch, env });
    expect(forbidden).toHaveBeenCalledTimes(1);
  });

  // task_176: both attempts of every probe landed inside a neighbour's one-second burst on the shared
  // key; the retry now waits a full RPS window, and a configured fallback is asked before going red.
  it("waits out a provider RPS window before retrying a 429", async () => {
    let t = 0;
    const at: number[] = [];
    const limited = vi.fn(async () => {
      at.push(Date.now());
      return jsonResponse({}, 429);
    });
    t = Date.now();
    await probeChain(130, { fetchImpl: limited as unknown as typeof fetch, env });
    expect(at[1] - t).toBeGreaterThanOrEqual(1000);
  });

  it("asks the fallback when the primary still throttles, and names both", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.startsWith("https://rpc.example") ? jsonResponse({}, 429) : jsonResponse([{ id: 1, result: headBlock() }, { id: 2, result: "0x6080" }]),
    );
    const out = await probeChain(130, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { ...env, UNICHAIN_RPC_URL_FALLBACK: "https://spare.example/key" },
    });
    expect(out).toMatchObject({
      ok: true,
      detail: "block 16; via fallback spare.example, primary: upstream HTTP 429 (rpc.example, 2 attempts, first: HTTP 429)",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("asks the fallback when the primary's quota is spent (HTTP 402), without retrying the primary (task_275)", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.startsWith("https://rpc.example") ? jsonResponse({}, 402) : jsonResponse([{ id: 1, result: headBlock() }, { id: 2, result: "0x6080" }]),
    );
    const out = await probeChain(130, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { ...env, UNICHAIN_RPC_URL_FALLBACK: "https://spare.example/key" },
    });
    expect(out).toMatchObject({ ok: true, detail: "block 16; via fallback spare.example, primary: upstream HTTP 402" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not use the fallback for a failure a second provider would not change", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 403));
    const out = await probeChain(130, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { ...env, UNICHAIN_RPC_URL_FALLBACK: "https://spare.example/key" },
    });
    expect(out).toMatchObject({ ok: false, detail: "upstream HTTP 403" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  // task_246: 2026-11-10 the mainnet node sat on one block for four hours, then rolled back to genesis,
  // and every probe of it was green — eth_blockNumber answered, nobody asked how old the block was.
  describe("a head that does not move is not a healthy chain", () => {
    const mainnet = { MAINNET_RPC_URL: "https://rpc.example/key" };
    const serve = (head: unknown) => vi.fn(async () => jsonResponse([{ id: 1, result: head }, { id: 2, result: "0x6080" }]));

    it("asks for the latest block, not just its number", async () => {
      const fetchImpl = serve(headBlock());
      await probeChain(1, { fetchImpl: fetchImpl as unknown as typeof fetch, env: mainnet });
      const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
      expect(body[0]).toMatchObject({ id: 1, method: "eth_getBlockByNumber", params: ["latest", false] });
    });

    it("fails when the mainnet head is ten minutes old, and says how old", async () => {
      const fetchImpl = serve(headBlock(26387208, 600));
      const out = await probeChain(1, { fetchImpl: fetchImpl as unknown as typeof fetch, env: mainnet });
      expect(out).toMatchObject({ ok: false, critical: true });
      expect(out.detail).toMatch(/^head 26387208 is 60\ds old \(limit 120s\)$/);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("passes a fresh head, and a mainnet head inside its slot-skip allowance", async () => {
      const fresh = await probeChain(1, { fetchImpl: serve(headBlock(100, 5)) as unknown as typeof fetch, env: mainnet });
      expect(fresh).toMatchObject({ ok: true, detail: "block 100" });
      const skipped = await probeChain(1, { fetchImpl: serve(headBlock(100, 90)) as unknown as typeof fetch, env: mainnet });
      expect(skipped.ok).toBe(true);
    });

    it("holds an L2 to a tighter limit than mainnet", async () => {
      const out = await probeChain(130, { fetchImpl: serve(headBlock(100, 90)) as unknown as typeof fetch, env });
      expect(out.ok).toBe(false);
      expect(out.detail).toMatch(/limit 60s/);
    });

    it("never calls block 0 healthy — a node resyncing from genesis", async () => {
      const out = await probeChain(1, { fetchImpl: serve(headBlock(0)) as unknown as typeof fetch, env: mainnet });
      expect(out).toMatchObject({ ok: false, detail: "head block 0: node is not synced" });
    });

    it("treats a block without a timestamp as a missing row: retried, then named — never health", async () => {
      const fetchImpl = serve({ number: "0x10" });
      const out = await probeChain(1, { fetchImpl: fetchImpl as unknown as typeof fetch, env: mainnet });
      expect(out).toMatchObject({
        ok: false,
        detail: "eth_getBlockByNumber: malformed result (rpc.example, 2 attempts, first: 1/2 rows)",
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("treats a null block the same way", async () => {
      const fetchImpl = serve(null);
      const out = await probeChain(1, { fetchImpl: fetchImpl as unknown as typeof fetch, env: mainnet });
      expect(out).toMatchObject({ ok: false, detail: "eth_getBlockByNumber: no result (rpc.example, 2 attempts, first: 1/2 rows)" });
    });
  });

  it("marks the testnet non-critical so its flakiness cannot degrade production", async () => {
    const out = await probeChain(1301, { env: {} });
    expect(out.critical).toBe(false);
  });
});

describe("probeSubgraph", () => {
  const PROBED = subgraphChainIds()[0];

  it("judges a missing key as the source being unusable (the task_056 state)", async () => {
    const out = await probeSubgraphSource(PROBED, { env: {} });
    expect(out).toMatchObject({ ok: false, detail: "THEGRAPH_API_KEY not set" });
  });

  // task_189: the subgraph is a reserve. The reported check is green whatever the source does, and
  // says in `detail` which of three states the reserve is in.
  it("reports the reserve green, non-critical, with its state in the detail", async () => {
    expect(await probeSubgraph(PROBED, { env: {} })).toMatchObject({
      name: `subgraph:${PROBED}`,
      ok: true,
      critical: false,
      reserve: true,
      detail: "reserve, off: THEGRAPH_API_KEY not set",
    });
    const refused = vi.fn(async () => jsonResponse({ errors: [{ message: "auth error: payment required for subsequent requests for this API key" }] }));
    expect(await probeSubgraph(PROBED, { fetchImpl: refused as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" } })).toMatchObject({
      ok: true,
      detail: "reserve, off: gateway: auth error: payment required for subsequent requests for this API key",
    });
    const broken = vi.fn(async () => jsonResponse({}, 429));
    expect(await probeSubgraph(PROBED, { fetchImpl: broken as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" } })).toMatchObject({
      ok: true,
      detail: "reserve, failing: gateway HTTP 429",
    });
    const live = vi.fn(async () => jsonResponse({ data: { _meta: { block: { number: 42 } } } }));
    expect(await probeSubgraph(PROBED, { fetchImpl: live as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" } })).toMatchObject({
      ok: true,
      detail: "reserve: indexed to block 42",
    });
  });

  it("probes every configured subgraph, not just the primary chain", () => {
    // Base reads discovery FROM its subgraph, so leaving it unprobed hid the outage that matters most.
    expect(subgraphChainIds()).toEqual(expect.arrayContaining([130, 8453]));
  });

  it("passes on a live _meta block", async () => {
    let requested = "";
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      requested = String(url);
      return jsonResponse({ data: { _meta: { block: { number: 42 } } } });
    });
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: true, detail: "indexed to block 42" });
    // The caller-supplied key must be the one that reaches the gateway, not whatever the ambient
    // process.env happens to hold.
    expect(requested).toContain("deadbeef");
  });

  it("goes red when the gateway answers with a live block AND an indexing error — the 13.5-hour state", async () => {
    // Verbatim from production, 2026-08-18 18:08 → 2026-08-19: `_meta` answered with a block number
    // that grew from call to call, and the entity query in the same response carried
    // `no attestation: indexing_error`. The probe was green the whole time while `fetchPool` failed.
    // BEFORE task_070 THIS TEST FAILS — the old probe asked only `_meta` and never saw `errors`
    // when `data` was present.
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: { _meta: { block: { number: 56376671 } } },
        errors: [
          {
            message:
              "bad indexers: {0x3b9ba748691f135b71582dc3292e5e3ed7e13341: Unavailable(too far behind), " +
              "0xf92f430dd8567b0d466358c79594ab58d919a6d4: BadResponse(no attestation: indexing_error)}",
          },
        ],
      }),
    );
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out.ok).toBe(false);
    expect(out.detail).toContain("bad indexers");
  });

  it("asks for an entity, not only for metadata", async () => {
    // The whole point of the task: `_meta` answers while the index is in an error state, so a probe
    // built on it alone reports "the subgraph responds" and gets read as "the subgraph is usable".
    let sent = "";
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sent = String(init?.body ?? "");
      return jsonResponse({ data: { _meta: { block: { number: 42 } }, pools: [] } });
    });
    await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(sent).toContain("pools(first: 1)");
    expect(sent).toContain("poolDayData");
    expect(sent).toContain("_meta");
  });

  // task_167: Ethereum 2026-10-09…11 — every indexer refused attestation, the entity query took 15.6 s
  // against a 4 s budget, and the probe said `TimeoutError` while `_meta` knew better in 0.15 s.
  const byQuery = (meta: unknown, entity: () => Promise<Response>) =>
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      String(init?.body ?? "").includes("hasIndexingErrors") ? jsonResponse(meta) : entity(),
    );
  const never = (init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

  it("names indexing errors instead of waiting out the budget for a TimeoutError", async () => {
    let entitySignal: AbortSignal | undefined;
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (String(init?.body ?? "").includes("hasIndexingErrors")) {
        return jsonResponse({ data: { _meta: { hasIndexingErrors: true, block: { number: 26167738 } } } });
      }
      entitySignal = init?.signal ?? undefined;
      return never(init);
    });
    const started = Date.now();
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
      timeoutMs: 4_000,
    });
    expect(out).toMatchObject({ ok: false, detail: "indexing errors, indexed to block 26167738" });
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(entitySignal?.aborted).toBe(true); // the hanging request is let go, not left running
  });

  it("stays green when the subgraph has non-fatal indexing errors but serves entities", async () => {
    const fetchImpl = byQuery({ data: { _meta: { hasIndexingErrors: true, block: { number: 9 } } } }, async () =>
      jsonResponse({ data: { _meta: { block: { number: 9 } }, pools: [] } }),
    );
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: true, detail: "indexed to block 9" });
  });

  it("stays green on an empty subgraph: no pools is a state of the data, not a failure of the source", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ data: { _meta: { block: { number: 7 } }, pools: [] } }));
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: true, detail: "indexed to block 7" });
  });

  it("carries the gateway's own reason instead of the useless 'no _meta block'", async () => {
    // Verbatim shape of the 2026-08-11 outage: HTTP 200, no data, and the reason only in `errors`.
    const message =
      "bad indexers: {0x3b9ba748691f135b71582dc3292e5e3ed7e13341: Unavailable(no status: indexer not available), " +
      "0xf92f430dd8567b0d466358c79594ab58d919a6d4: BadResponse(no attestation: indexing_error)}";
    const fetchImpl = vi.fn(async () => jsonResponse({ errors: [{ message }] }));
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out.ok).toBe(false);
    expect(out.detail).toContain("indexer not available");
    expect(out.detail!.length).toBeLessThanOrEqual(170); // must still fit an alert line
  });

  it("still says something when the body has neither data nor a usable error", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: false, detail: "no _meta block" });
  });

  it("reports a gateway HTTP failure", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429));
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "deadbeef" },
    });
    expect(out).toMatchObject({ ok: false, detail: "gateway HTTP 429" });
  });
});

describe("probeDiscovery", () => {
  it("asks the app's own pools route — the URL the create flow actually fetches", async () => {
    let requested = "";
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      requested = String(url);
      return jsonResponse({ pools: [{ poolId: "0x1" }], source: "gateway" });
    });
    const out = await probeDiscovery(8453, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { PORT: "3210" },
    });
    expect(requested).toBe("http://127.0.0.1:3210/api/pools/8453");
    expect(out).toMatchObject({ name: "discovery:8453", ok: true, critical: true, detail: "1 pools via gateway" });
  });

  it("fails on an empty chain — that is the create flow being empty, which is an outage", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ pools: [], source: "empty" }));
    const out = await probeDiscovery(1, { fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(out).toMatchObject({ ok: false, detail: "no pools (source empty)" });
  });

  it("counts a stale snapshot as working — the fallback doing its job is not an outage", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ pools: [{ poolId: "0x1" }], source: "subgraph", stale: true }));
    const out = await probeDiscovery(8453, { fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(out.ok).toBe(true);
    expect(out.detail).toContain("stale");
  });

  it("reports the route's own failure rather than swallowing it", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "bad chainId" }, 400));
    const out = await probeDiscovery(999, { fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(out).toMatchObject({ ok: false, detail: "pools HTTP 400" });
  });

  it("skips testnets, which legitimately have nothing to discover", () => {
    expect(discoveryChainIds()).not.toContain(1301);
    expect(discoveryChainIds()).toEqual(expect.arrayContaining([1, 130, 8453, 42161]));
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
  // Every probe now speaks to a different upstream, so the stub routes by URL: the RPC batch, the
  // Graph gateway, and the app's own pools route.
  const allRpcEnv: Record<string, string> = Object.fromEntries(
    ["MAINNET_RPC_URL", "UNICHAIN_RPC_URL", "UNICHAIN_SEPOLIA_RPC_URL", "ARBITRUM_RPC_URL", "BASE_RPC_URL"].map((k) => [
      k,
      "https://rpc.example/key",
    ]),
  );
  const healthyEnv: Record<string, string> = { ...allRpcEnv, THEGRAPH_API_KEY: "key" };
  // + 1: the Think Tank shelf (task_223).
  const CHECK_COUNT = probedChainIds().length + subgraphChainIds().length + discoveryChainIds().length * 2 + pricesChainIds().length + 1;

  /** A world where every upstream answers; `broken` names the ones that should not. */
  const upstream = (broken: { rpc?: boolean; subgraph?: boolean; discovery?: boolean; volatile?: boolean; prices?: boolean } = {}) =>
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("shelf.json")) return jsonResponse({ ...shelfFixture, generated_at: new Date().toISOString() });
      if (u.includes("rpc.example")) {
        if (broken.rpc) throw new Error("network down");
        return jsonResponse([{ id: 1, result: headBlock(1) }, { id: 2, result: "0x60" }]);
      }
      if (u.includes("/api/prices/")) {
        if (broken.prices) return jsonResponse({ prices: {}, source: "empty" }, 502);
        return jsonResponse({ prices: { "0xabc": 1.5 }, source: "gateway" });
      }
      if (u.includes("127.0.0.1")) {
        if (broken.discovery) return jsonResponse({ pools: [], source: "empty" });
        if (broken.volatile && u.includes("stableOnly=false")) return jsonResponse({ pools: [], source: "empty" });
        return jsonResponse({ pools: [{ poolId: "0x1" }], source: "gateway" });
      }
      if (broken.subgraph) return jsonResponse({ errors: [{ message: "bad indexers: indexing_error" }] });
      return jsonResponse({ data: { _meta: { block: { number: 42 } } } });
    }) as unknown as typeof fetch;

  // `log` is stubbed in every case but the one that asserts on it — a probe failure prints, and a
  // dozen lines per case would bury the suite's own output.
  const run = (fetchImpl: typeof fetch, env: Record<string, string | undefined>) =>
    healthReport({ fetchImpl, env, log: () => {} });

  it("probes every routable chain, every configured subgraph and every mainnet's discovery", async () => {
    const report = await run(upstream(), healthyEnv);

    expect(report.checks).toHaveLength(CHECK_COUNT);
    expect(report.status).toBe("ok");
    expect(report.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining(["rpc:130", "subgraph:130", "subgraph:8453", "discovery:8453"]),
    );
  });

  // task_081: the volatile shelf is its own cache entry and its own probe, and it is critical for
  // the same reason the stable one is. With only the volatile half empty the report is degraded,
  // names the half, and is not "fail" — the stable probes still answer.
  it("probes the volatile shelf separately, critically, and names it", async () => {
    const report = await run(upstream({ volatile: true }), healthyEnv);

    expect(report.status).toBe("degraded");
    expect(report.failed).toEqual(discoveryChainIds().map((id) => `discovery:${id}:volatile`));
    const v = report.checks.find((c) => c.name === "discovery:8453:volatile");
    expect(v).toMatchObject({ ok: false, critical: true, detail: "no pools (source empty)" });
    expect(report.checks.find((c) => c.name === "discovery:8453")?.ok).toBe(true);
  });

  // task_078: an empty price map is a degradation nobody could see. It is still not an outage.
  it("names an empty price map without going degraded", async () => {
    const report = await run(upstream({ prices: true }), healthyEnv);

    expect(report.status).toBe("ok");
    expect(report.failed).toEqual(expect.arrayContaining(["prices:1", "prices:8453"]));
    expect(report.checks.find((c) => c.name === "prices:8453")).toMatchObject({ ok: false, critical: false, detail: "prices HTTP 502" });
  });

  it("fails when nothing critical answers", async () => {
    const dead = vi.fn(async () => {
      throw new Error("network down");
    });
    const report = await healthReport({ fetchImpl: dead as unknown as typeof fetch, env: {}, log: () => {} });

    expect(report.status).toBe("fail");
    expect(report.version).toBe("dev");
  });

  // The whole point of task_061: these two states used to be indistinguishable, and only one of them
  // is worth waking someone for.
  // task_189: the subgraphs are a reserve. A dead one is the expected state (the key is unpaid), so it
  // stays out of `failed` — the list the synthetic checker alarms on — and says its state in `detail`.
  it("keeps a dead subgraph out of `failed` — it is a reserve — and still says how it is", async () => {
    const report = await run(upstream({ subgraph: true }), healthyEnv);

    expect(report.status).toBe("ok");
    expect(report.failed).toEqual([]);
    expect(report.checks.find((c) => c.name === "subgraph:130")).toMatchObject({ ok: true, reserve: true });
    expect(report.checks.find((c) => c.name === "subgraph:130")?.detail).toMatch(/^reserve, failing: .*indexing_error/);
  });

  it("degrades when discovery itself comes back empty — that is the create flow being empty", async () => {
    const report = await run(upstream({ discovery: true }), healthyEnv);

    expect(report.status).toBe("degraded");
    // Both shelves of every chain: the stub empties the whole route (task_081).
    expect(report.failed).toEqual(discoveryChainIds().flatMap((id) => [`discovery:${id}`, `discovery:${id}:volatile`]));
  });

  // The 2026-08-11 incident in one sentence: `status` said something was wrong and nothing said
  // what. These cases are the fix — a caller that reads only the head of the body still learns the
  // name (task_060).
  describe("failed", () => {
    it("names the failing check, and survives a truncated body", async () => {
      const report = await run(upstream({ prices: true }), healthyEnv);

      // The head of the serialized body carries the answer — the property this exists for.
      expect(JSON.stringify(report).slice(0, 60)).toContain("prices:");
    });

    it("is empty when everything answered", async () => {
      const report = await run(upstream(), healthyEnv);

      expect(report.status).toBe("ok");
      expect(report.failed).toEqual([]);
    });

    it("names a non-critical failure the status deliberately ignores", async () => {
      const { UNICHAIN_SEPOLIA_RPC_URL: _dropped, ...withoutTestnet } = healthyEnv;
      const report = await run(upstream(), withoutTestnet);

      // A flaky testnet is not an outage, but it is still something that broke.
      expect(report.status).toBe("ok");
      expect(report.failed).toEqual(["rpc:1301"]);
    });

    it("logs one line per failure and nothing when healthy", async () => {
      const lines: string[] = [];
      const dead = vi.fn(async () => {
        throw new Error("network down");
      });
      await healthReport({ fetchImpl: dead as unknown as typeof fetch, env: {}, log: (l) => lines.push(l) });

      // Every check but the reserve ones (task_189), which are green by construction.
      expect(lines).toHaveLength(CHECK_COUNT - subgraphChainIds().length);
      const first = JSON.parse(lines[0]) as { evt: string; t: number; name: string; detail: string | null };
      expect(first.evt).toBe("health.probe.failed");
      expect(typeof first.t).toBe("number"); // task_077: the record carries its own time
      expect(first.name).toBe(`rpc:${probedChainIds()[0]}`);
      expect(first.detail).toBeTruthy();

      const quiet: string[] = [];
      await healthReport({ fetchImpl: upstream(), env: healthyEnv, log: (l) => quiet.push(l) });
      expect(quiet).toEqual([]);
    });
  });
});

// task_223: the Think Tank feed is decoration on the landing; its probe is never critical.
describe("probeThinkTankShelf", () => {
  const GEN = Date.parse(shelfFixture.generated_at);
  const at = (h: number) => () => GEN + h * 3_600_000;
  const serve = (body: unknown, status = 200) => vi.fn(async () => jsonResponse(body, status)) as unknown as typeof fetch;

  it("still reads the catalogue's catalog.json, should the env point back at it", async () => {
    const gen = Date.parse(catalogFixture.generated_at);
    const out = await probeThinkTankShelf({ fetchImpl: serve(catalogFixture), env: {}, now: () => gen + 1_800_000 });
    expect(out).toMatchObject({ ok: true, critical: false });
    expect(out.detail).toMatch(/^7 strategies, data 0\.5 h old/);
  });

  it("is green with the count and the age of the data", async () => {
    const out = await probeThinkTankShelf({ fetchImpl: serve(shelfFixture), env: {}, now: at(0.5) });
    expect(out).toMatchObject({ name: "think-tank:shelf", ok: true, critical: false });
    expect(out.detail).toBe("7 strategies, data 0.5 h old (2026-11-04T10:30:00.000Z)");
  });

  it("stays green but says stale between 2 and 24 h", async () => {
    const out = await probeThinkTankShelf({ fetchImpl: serve(shelfFixture), env: {}, now: at(5) });
    expect(out.ok).toBe(true);
    expect(out.detail).toMatch(/5\.0 h old .*, stale$/);
  });

  it("goes red, non-critically, once the shelf is hidden", async () => {
    const old = await probeThinkTankShelf({ fetchImpl: serve(shelfFixture), env: {}, now: at(30) });
    expect(old).toMatchObject({ ok: false, critical: false });
    expect(old.detail).toMatch(/over 24 h: strategies hidden$/);
    const bad = await probeThinkTankShelf({ fetchImpl: serve({ ...shelfFixture, schema: "think-tank.shelf/2" }), env: {}, now: at(0) });
    expect(bad).toMatchObject({ ok: false, detail: "unsupported schema think-tank.shelf/2; strategies hidden" });
    const down = await probeThinkTankShelf({ fetchImpl: serve("bad gateway", 502), env: {}, now: at(0) });
    expect(down).toMatchObject({ ok: false, detail: "HTTP 502; strategies hidden" });
  });

  it("is red on 404: the factory publishes shelf.json, a missing one is a break", async () => {
    const out = await probeThinkTankShelf({ fetchImpl: serve({ message: "404 File Not Found" }, 404), env: {}, now: at(0) });
    expect(out).toMatchObject({ ok: false, critical: false, detail: "HTTP 404; strategies hidden" });
  });
});

// Обход кэша — это ручка, которой можно нагрузить платные апстримы, поэтому её сравнение проверяется
// не «работает ли», а «не пускает ли лишнего». Ошибка здесь дороже, чем в самих пробах: пробу видно
// в отчёте, а дырявый секрет — нет.
describe("checkerKeyMatches", () => {
  it("пускает по точному совпадению", () => {
    expect(checkerKeyMatches("s3cret", "s3cret")).toBe(true);
  });

  it("не пускает по неверному ключу той же длины", () => {
    expect(checkerKeyMatches("s3creT", "s3cret")).toBe(false);
  });

  it("не пускает по префиксу и по более длинному ключу", () => {
    expect(checkerKeyMatches("s3cre", "s3cret")).toBe(false);
    expect(checkerKeyMatches("s3cret!", "s3cret")).toBe(false);
  });

  it("не пускает никого, когда секрет не задан — «обхода нет» это не «пускать всех»", () => {
    expect(checkerKeyMatches("что угодно", undefined)).toBe(false);
    expect(checkerKeyMatches("что угодно", "")).toBe(false);
    expect(checkerKeyMatches(null, undefined)).toBe(false);
  });

  it("не пускает без заголовка, даже когда секрет задан", () => {
    expect(checkerKeyMatches(null, "s3cret")).toBe(false);
    expect(checkerKeyMatches("", "s3cret")).toBe(false);
  });
});

describe("probeSubgraph — возраст индекса (task_121)", () => {
  const PROBED = subgraphChainIds()[0];
  const now = () => 1_789_900_000_000;
  const at = (ageSeconds: number) =>
    vi.fn(async () => jsonResponse({ data: { _meta: { block: { number: 51511018, timestamp: now() / 1000 - ageSeconds } }, pools: [] } }));

  it("краснеет, когда индекс отстал от головы больше порога, и говорит на сколько", async () => {
    // Base 2026-09-19 09:49Z → 09-20 07:35Z: индекс на одном блоке 21 ч 46 мин, проба зелёная,
    // витрины и страницы Base подают вчерашнее как «24h». ДО task_121 ЭТОТ ТЕСТ ПАДАЕТ.
    const out = await probeSubgraphSource(PROBED, {
      fetchImpl: at(78_615) as unknown as typeof fetch,
      env: { THEGRAPH_API_KEY: "k" },
      now,
    });
    expect(out).toMatchObject({ ok: false, critical: false, detail: "indexed to block 51511018, ~1310 min behind head" });
  });

  it("зелёная на свежем индексе и на границе порога", async () => {
    expect(
      await probeSubgraphSource(PROBED, { fetchImpl: at(10) as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" }, now }),
    ).toMatchObject({ ok: true, detail: "indexed to block 51511018" });
    expect(
      await probeSubgraphSource(PROBED, {
        fetchImpl: at(SUBGRAPH_MAX_LAG_SECONDS) as unknown as typeof fetch,
        env: { THEGRAPH_API_KEY: "k" },
        now,
      }),
    ).toMatchObject({ ok: true });
  });

  it("просит timestamp у гейтвея", async () => {
    let sent = "";
    const fetchImpl = vi.fn(async (_u: unknown, init?: RequestInit) => {
      sent = String(init?.body);
      return jsonResponse({ data: { _meta: { block: { number: 1 } }, pools: [] } });
    });
    await probeSubgraphSource(PROBED, { fetchImpl: fetchImpl as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" } });
    expect(sent).toContain("timestamp");
  });
});

describe("probeDiscovery — возраст данных под снимком (task_121)", () => {
  const now = () => 1_789_900_000_000;
  const jsonPools = (over: Record<string, unknown> = {}) =>
    jsonResponse({ pools: [{ poolId: "0x1" }], source: "subgraph", updatedAt: now() - 35 * 60_000, ...over });

  it("дописывает отставание индекса, оставаясь зелёной", async () => {
    const fetchImpl = vi.fn(async () => jsonPools({ indexedAt: now() / 1000 - 22 * 3600 }));
    const out = await probeDiscovery(8453, { fetchImpl: fetchImpl as unknown as typeof fetch, now });
    expect(out).toMatchObject({ ok: true, detail: "1 pools via subgraph, snapshot 35m old, index 22h behind" });
  });

  it("молчит про индекс, когда он в пределах порога", async () => {
    const fetchImpl = vi.fn(async () => jsonPools({ indexedAt: now() / 1000 - 20 }));
    const out = await probeDiscovery(8453, { fetchImpl: fetchImpl as unknown as typeof fetch, now });
    expect(out.detail).toBe("1 pools via subgraph, snapshot 35m old");
  });
});

describe("probeSubgraph — причина вместо TimeoutError (task_116)", () => {
  const PROBED = subgraphChainIds()[0];

  it("на таймауте называет последний отказ загрузчика пула, когда он есть", async () => {
    const { cachedPoolLoader, resetPoolFetchFailures } = await import("@/lib/data/poolCache");
    resetPoolFetchFailures();
    const now = () => 1_789_900_000_000;
    const load = cachedPoolLoader(
      (fn) => fn,
      { keyPrefix: "pool", revalidate: 300, now, log: () => {} },
      async () => {
        throw new Error("bad indexers: {0x2f09…: Unavailable(no status: failed to get indexing progress)}");
      },
    );
    await load(PROBED, "0x1").catch(() => {});

    const fetchImpl = vi.fn(async () => {
      throw new DOMException("aborted", "TimeoutError");
    });
    const out = await probeSubgraphSource(PROBED, { fetchImpl: fetchImpl as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" }, now });
    expect(out.ok).toBe(false);
    expect(out.detail).toBe("TimeoutError; last pool fetch: bad indexers: {0x2f09…: Unavailable(no status: failed to get indexing progress)}");
    resetPoolFetchFailures();
  });

  it("не повторяет себя, когда загрузчик тоже упал по таймауту", async () => {
    const { cachedPoolLoader, resetPoolFetchFailures } = await import("@/lib/data/poolCache");
    resetPoolFetchFailures();
    const now = () => 1_789_900_000_000;
    await cachedPoolLoader((fn) => fn, { keyPrefix: "pool", revalidate: 300, now, log: () => {} }, async () => {
      throw new DOMException("aborted", "TimeoutError");
    })(PROBED, "0x1").catch(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("aborted", "TimeoutError");
    });
    const out = await probeSubgraphSource(PROBED, { fetchImpl: fetchImpl as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" }, now });
    expect(out).toMatchObject({ ok: false, detail: "TimeoutError" });
    resetPoolFetchFailures();
  });

  it("без свежего отказа — как раньше: одно имя исключения", async () => {
    const { resetPoolFetchFailures } = await import("@/lib/data/poolCache");
    resetPoolFetchFailures();
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("aborted", "TimeoutError");
    });
    const out = await probeSubgraphSource(PROBED, { fetchImpl: fetchImpl as unknown as typeof fetch, env: { THEGRAPH_API_KEY: "k" } });
    expect(out).toMatchObject({ ok: false, detail: "TimeoutError" });
  });
});
