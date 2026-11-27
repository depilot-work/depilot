import { afterEach, describe, expect, it } from "vitest";
import {
  FALLBACK_COOLDOWN_MS,
  fallbackVarOf,
  hostOf,
  isLimitError,
  isLimitReply,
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

describe("isLimitReply (task_275)", () => {
  const rpc = (error: object) => JSON.stringify({ jsonrpc: "2.0", id: 1, error });
  it("switches on 429, 402 and a JSON-RPC limit error inside a 200", () => {
    expect(isLimitReply(429, "")).toBe(true);
    expect(isLimitReply(402, "payment required")).toBe(true);
    expect(isLimitReply(200, rpc({ code: -32007, message: "request limit reached" }))).toBe(true);
    expect(isLimitReply(200, rpc({ code: -32000, message: "Monthly capacity limit exceeded" }))).toBe(true);
    expect(isLimitReply(200, JSON.stringify([{ id: 1, error: { code: -32005 } }, { id: 2, error: { code: 429 } }]))).toBe(true);
  });
  it("does not switch on real answers, real errors, a partly limited batch, or a 403/5xx", () => {
    expect(isLimitReply(200, JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }))).toBe(false);
    expect(isLimitReply(200, rpc({ code: 3, message: "execution reverted" }))).toBe(false);
    expect(isLimitReply(200, rpc({ code: -32602, message: "Log response size exceeded" }))).toBe(false);
    expect(isLimitReply(200, JSON.stringify([{ id: 1, result: "0x1" }, { id: 2, error: { code: -32005 } }]))).toBe(false);
    expect(isLimitReply(200, "not json with error")).toBe(false);
    expect(isLimitReply(403, "")).toBe(false);
    expect(isLimitReply(503, "")).toBe(false);
  });
  it("reads the message when the code is a provider's own", () => {
    expect(isLimitError({ code: -32000, message: "You have exceeded your credit limit" })).toBe(true);
    expect(isLimitError({ code: -32000, message: "header not found" })).toBe(false);
    expect(isLimitError(undefined)).toBe(false);
  });
});
