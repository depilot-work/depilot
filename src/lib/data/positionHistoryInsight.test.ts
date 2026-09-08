import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchInsightHistory, InsightUnavailable, insightBase } from "./positionHistoryInsight";

const MANAGER = "0x7c77e35faed086b948e68cd2ab534991995c3b3b" as const;
const SALT = `0x${"ab".repeat(32)}` as const;

const answer = (over: Record<string, unknown> = {}) => ({
  source: "graph",
  indexed_to_block: 58127233,
  degraded: [],
  positions: [{ chainId: 130, manager: MANAGER, salt: SALT, lifetimeFees0: "1", lifetimeFees1: "2", events: [] }],
  ...over,
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("insightBase", () => {
  it("defaults to the app's own host, where the service is mounted on /v2", () => {
    expect(insightBase()).toBe("https://unisafe.envelop.is");
  });

  it("takes INSIGHT_URL and drops its trailing slashes", () => {
    vi.stubEnv("INSIGHT_URL", "http://localhost:8787//");
    expect(insightBase()).toBe("http://localhost:8787");
  });
});

describe("fetchInsightHistory", () => {
  it("asks the manager-keyed route and carries the provenance back", async () => {
    fetchMock.mockResolvedValue(ok(answer()));
    const a = await fetchInsightHistory(130, MANAGER);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `https://unisafe.envelop.is/v2/managers/130/${MANAGER}/history`,
    );
    expect(a.source).toBe("graph");
    expect(a.indexedToBlock).toBe(58127233);
    expect(a.positions).toHaveLength(1);
  });

  it("narrows to one position with ?salt=", async () => {
    fetchMock.mockResolvedValue(ok(answer()));
    await fetchInsightHistory(130, MANAGER, SALT);
    expect(String(fetchMock.mock.calls[0][0])).toContain(`salt=${SALT}`);
  });

  // The whole point of the cascade: the service says which source answered and why the ones ahead of
  // it did not, and that has to survive the trip rather than being flattened into "we have data".
  it("keeps the degradation trail", async () => {
    fetchMock.mockResolvedValue(
      ok(answer({ source: "oracle", indexed_to_block: null, degraded: [{ source: "graph", reason: "no cursor yet" }] })),
    );
    const a = await fetchInsightHistory(1, MANAGER);
    expect(a.source).toBe("oracle");
    expect(a.indexedToBlock).toBeUndefined();
    expect(a.degraded).toEqual([{ source: "graph", reason: "no cursor yet" }]);
  });

  // An empty answer is an answer. A manager the index knows with nothing recorded must not look like
  // an outage, or the caller runs a 183-call scan for a position that genuinely has no history.
  it("returns an empty list rather than throwing", async () => {
    fetchMock.mockResolvedValue(ok(answer({ positions: [] })));
    await expect(fetchInsightHistory(130, MANAGER)).resolves.toMatchObject({ positions: [], source: "graph" });
  });

  it.each([
    ["a transport failure", () => Promise.reject(new Error("ECONNREFUSED"))],
    ["a 502", () => Promise.resolve({ ok: false, status: 502 } as Response)],
    ["malformed JSON", () => Promise.resolve({ ok: true, status: 200, json: async () => { throw new Error("bad"); } } as unknown as Response)],
    ["a non-object body", () => Promise.resolve(ok("nope"))],
    ["no positions field", () => Promise.resolve(ok(answer({ positions: undefined })))],
  ])("throws InsightUnavailable on %s", async (_name, impl) => {
    fetchMock.mockImplementation(impl);
    await expect(fetchInsightHistory(130, MANAGER)).rejects.toBeInstanceOf(InsightUnavailable);
  });

  // A source name this app does not know is a contract change, not data to caption. Rendering it as
  // "from our index" would put a promise on numbers whose origin nobody has checked.
  it("refuses an unknown source instead of guessing at its provenance", async () => {
    fetchMock.mockResolvedValue(ok(answer({ source: "vibes" })));
    await expect(fetchInsightHistory(130, MANAGER)).rejects.toThrow(/unknown source/);
  });

  it("drops malformed degradation entries without losing the answer", async () => {
    fetchMock.mockResolvedValue(ok(answer({ degraded: [{ source: "graph" }, null, { source: "graph", reason: "behind" }] })));
    const a = await fetchInsightHistory(130, MANAGER);
    expect(a.degraded).toEqual([{ source: "graph", reason: "behind" }]);
  });
});
