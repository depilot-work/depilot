import { describe, expect, it, vi } from "vitest";
import { handleChainRoute, parseChainId } from "@/lib/server/chainRoute";

const params = (chainId: string) => Promise.resolve({ chainId });

const opts = {
  cacheControl: "public, max-age=300",
  emptyPayload: { prices: {} },
  errorMessage: "fallback message",
};

describe("parseChainId", () => {
  it("accepts a positive integer", () => {
    expect(parseChainId("1")).toBe(1);
    expect(parseChainId("42161")).toBe(42161);
  });

  it("rejects anything that is not one", () => {
    for (const bad of ["0", "-1", "1.5", "", "abc", "1e3x", "NaN"]) {
      expect(parseChainId(bad), bad).toBeUndefined();
    }
  });
});

describe("handleChainRoute", () => {
  it("400s on a bad chain id, naming what it got, without calling the loader", async () => {
    const load = vi.fn();
    const res = await handleChainRoute(params("nope"), { ...opts, load });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad chainId nope" });
    expect(load).not.toHaveBeenCalled();
  });

  it("merges the chain id into the payload and sets cache-control", async () => {
    const res = await handleChainRoute(params("130"), {
      ...opts,
      load: async (chainId) => ({ prices: { a: 1 }, chainSeen: chainId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await res.json()).toEqual({ chainId: 130, prices: { a: 1 }, chainSeen: 130 });
  });

  // The empty payload is what lets the client keep destructuring `prices` on a failure instead of
  // crashing on a missing key.
  it("502s with the empty payload and the thrown message", async () => {
    const res = await handleChainRoute(params("1"), {
      ...opts,
      load: async () => {
        throw new Error("upstream exploded");
      },
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ chainId: 1, prices: {}, error: "upstream exploded" });
  });

  it("falls back to the configured message when a non-Error is thrown", async () => {
    const res = await handleChainRoute(params("1"), {
      ...opts,
      load: async () => {
        throw "just a string";
      },
    });
    expect(await res.json()).toEqual({ chainId: 1, prices: {}, error: "fallback message" });
  });
});
