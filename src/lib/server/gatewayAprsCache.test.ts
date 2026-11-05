import { describe, expect, it, vi } from "vitest";
import { cachedGatewayAprsLoader } from "./gatewayAprsCache";
import { DataApiError } from "@/lib/data/dataApiV2";
import type { CacheWrapper } from "@/lib/data/poolCache";

// task_224: the pool page's APR map failed its background refresh with no line in health.ndjson.

const passThrough: CacheWrapper = (fn) => fn;

describe("cachedGatewayAprsLoader", () => {
  it("logs cache.revalidate.failed with key gateway-aprs,<chain> and rethrows", async () => {
    const log = vi.fn();
    const load = cachedGatewayAprsLoader(passThrough, {
      log,
      fetchImpl: async () => {
        throw new DataApiError("ListPools", 503);
      },
    });
    await expect(load(42161)).rejects.toThrow("uniswap data api 503");
    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(log.mock.calls[0][0]);
    expect(line).toMatchObject({ evt: "cache.revalidate.failed", key: "gateway-aprs,42161", reason: "uniswap data api 503" });
    expect(typeof line.t).toBe("number");
    expect(typeof line.version).toBe("string");
  });

  it("passes an answer through under the shared cache key, without a log line", async () => {
    const log = vi.fn();
    const cache = vi.fn(passThrough) as unknown as CacheWrapper;
    const load = cachedGatewayAprsLoader(cache, { log, fetchImpl: async () => ({}) });
    expect(await load(8453)).toEqual({});
    expect(log).not.toHaveBeenCalled();
    expect((cache as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual(["gateway-aprs", "8453"]);
  });
});
