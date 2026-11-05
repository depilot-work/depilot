import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataApiError, dataApiPost } from "./dataApiV2";

// task_224: data.v2 answers a short 503 about once an hour; one such answer must not fail a revalidation.

const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run<T>(p: Promise<T>) {
  const settled = p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );
  await vi.runAllTimersAsync();
  return settled;
}

describe("dataApiPost retries", () => {
  it("retries a 503 and returns the second attempt's answer", async () => {
    const fn = vi.fn().mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(200, { pools: [1] }));
    vi.stubGlobal("fetch", fn);
    const r = await run(dataApiPost<{ pools: number[] }>("ListPools", { a: 1 }));
    expect(r).toEqual({ ok: true, v: { pools: [1] } });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(String(fn.mock.calls[1][1].body)).toBe('{"a":1}');
  });

  it("retries a 429 too", async () => {
    const fn = vi.fn().mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(200, { ok: 1 }));
    vi.stubGlobal("fetch", fn);
    expect(await run(dataApiPost("GetTokens", {}))).toEqual({ ok: true, v: { ok: 1 } });
  });

  it.each([410, 400, 404])("does not retry a %i", async (status) => {
    const fn = vi.fn().mockResolvedValue(res(status));
    vi.stubGlobal("fetch", fn);
    const r = await run(dataApiPost("ListPools", {}));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.e).toBeInstanceOf(DataApiError);
    expect(!r.ok && (r.e as DataApiError).status).toBe(status);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after two retries with the last status", async () => {
    const fn = vi.fn().mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(502)).mockResolvedValueOnce(res(504));
    vi.stubGlobal("fetch", fn);
    const r = await run(dataApiPost("ListPools", {}));
    expect(fn).toHaveBeenCalledTimes(3);
    expect(!r.ok && r.e).toBeInstanceOf(DataApiError);
    expect(!r.ok && (r.e as DataApiError).status).toBe(504);
    expect(!r.ok && (r.e as Error).message).toBe("uniswap data api 504");
  });

  it("does not retry a timeout", async () => {
    const fn = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fn);
    const r = await run(dataApiPost("ListPools", {}));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(!r.ok && (r.e as Error).name).toBe("TimeoutError");
  });

  it("a retry that times out reports the service's last answer", async () => {
    const fn = vi.fn().mockResolvedValueOnce(res(503)).mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fn);
    const r = await run(dataApiPost("ListPools", {}));
    expect(fn).toHaveBeenCalledTimes(2);
    expect(!r.ok && (r.e as DataApiError).status).toBe(503);
  });
});
