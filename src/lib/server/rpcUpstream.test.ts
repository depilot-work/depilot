import { afterEach, describe, expect, it } from "vitest";
import {
  FALLBACK_COOLDOWN_MS,
  fallbackVarOf,
  hostOf,
  notePrimaryThrottled,
  primaryCoolingDown,
  resetFallbackState,
  throttleDelayMs,
  upstreamsFor,
} from "./rpcUpstream";

afterEach(() => resetFallbackState());

describe("upstreamsFor (task_176)", () => {
  it("reads the primary and an optional <VAR>_FALLBACK", () => {
    expect(fallbackVarOf("ARBITRUM_RPC_URL")).toBe("ARBITRUM_RPC_URL_FALLBACK");
    expect(upstreamsFor("ARBITRUM_RPC_URL", { ARBITRUM_RPC_URL: "https://a/k" })).toEqual({ primary: "https://a/k", fallback: undefined });
    expect(upstreamsFor("ARBITRUM_RPC_URL", { ARBITRUM_RPC_URL: "https://a/k", ARBITRUM_RPC_URL_FALLBACK: "https://b/k" })).toEqual({
      primary: "https://a/k",
      fallback: "https://b/k",
    });
  });

  it("treats a blank or identical fallback as none — the deploy job writes the variable empty", () => {
    expect(upstreamsFor("X", { X: "https://a/k", X_FALLBACK: "" }).fallback).toBeUndefined();
    expect(upstreamsFor("X", { X: "https://a/k", X_FALLBACK: "https://a/k" }).fallback).toBeUndefined();
    expect(upstreamsFor("X", { X: "" }).primary).toBeUndefined();
  });
});

describe("cooldown", () => {
  it("keeps the primary aside for a while after a 429, per variable", () => {
    expect(primaryCoolingDown("A", 1000)).toBe(false);
    notePrimaryThrottled("A", 1000);
    expect(primaryCoolingDown("A", 1000 + FALLBACK_COOLDOWN_MS - 1)).toBe(true);
    expect(primaryCoolingDown("A", 1000 + FALLBACK_COOLDOWN_MS)).toBe(false);
    expect(primaryCoolingDown("B", 1001)).toBe(false);
  });
});

describe("throttleDelayMs", () => {
  it("waits out at least one RPS window, honours Retry-After, and caps it", () => {
    expect(throttleDelayMs(undefined)).toBe(1100);
    expect(throttleDelayMs("garbage")).toBe(1100);
    expect(throttleDelayMs("1.5")).toBe(1500);
    expect(throttleDelayMs("120")).toBe(2000);
  });
});

describe("hostOf", () => {
  it("names the host, never the path that carries the key", () => {
    expect(hostOf("https://x.quiknode.pro/secret/")).toBe("x.quiknode.pro");
    expect(hostOf("not a url")).toBe("upstream");
  });
});
