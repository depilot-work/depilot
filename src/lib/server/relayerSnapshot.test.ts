import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRelayerSnapshot } from "./relayerSnapshot";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const body = {
  address: ADDRESS,
  updatedAt: 1794470000,
  chains: [{ chainId: 8453, name: "Base", balance: "0.0123", symbol: "ETH", capacity: 42, status: "ok" }],
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("fetchRelayerSnapshot", () => {
  it("asks insight's /v2/relayer through the data cache and returns the parsed snapshot", async () => {
    vi.stubEnv("INSIGHT_URL", "http://lp-insight:8787/");
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body });
    const s = await fetchRelayerSnapshot();
    expect(s?.address).toBe(ADDRESS);
    expect(s?.chains[0].capacity).toBe(42);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://lp-insight:8787/v2/relayer");
    expect(init.next).toEqual({ revalidate: 120 });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("is null on a 503 (no snapshot yet)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: "warming up" }) });
    expect(await fetchRelayerSnapshot()).toBeNull();
  });

  it("is null when insight does not answer within the timeout", async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();
    expect(await fetchRelayerSnapshot(30)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("is null when the connection fails or the body is not a snapshot", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await fetchRelayerSnapshot()).toBeNull();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ hello: "world" }) });
    expect(await fetchRelayerSnapshot()).toBeNull();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError("bad json")) });
    expect(await fetchRelayerSnapshot()).toBeNull();
  });
});
