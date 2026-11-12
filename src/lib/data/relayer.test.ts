import { describe, expect, it } from "vitest";
import { fmtRelayerBalance, parseRelayerSnapshot } from "./relayer";

const ADDRESS = "0x1111111111111111111111111111111111111111";

const snapshot = (over: Record<string, unknown> = {}) => ({
  address: ADDRESS,
  updatedAt: 1794470000,
  chains: [
    { chainId: 8453, name: "Base", balanceWei: "12300000000000000", balance: "0.0123", symbol: "ETH", costWei: "1", costUsd: 0.01, capacity: 42, status: "ok" },
    { chainId: 42161, name: "Arbitrum", balanceWei: "0", balance: "0", symbol: "ETH", costWei: "1", costUsd: 0.02, capacity: 0, status: "empty" },
  ],
  ...over,
});

describe("parseRelayerSnapshot", () => {
  it("keeps what the footer prints and drops the rest of insight's fields", () => {
    expect(parseRelayerSnapshot(snapshot())).toEqual({
      address: ADDRESS,
      updatedAt: 1794470000,
      chains: [
        { chainId: 8453, name: "Base", balance: "0.0123", symbol: "ETH", capacity: 42, status: "ok" },
        { chainId: 42161, name: "Arbitrum", balance: "0", symbol: "ETH", capacity: 0, status: "empty" },
      ],
    });
  });

  it("is null for anything without a valid address", () => {
    expect(parseRelayerSnapshot(null)).toBeNull();
    expect(parseRelayerSnapshot("x")).toBeNull();
    expect(parseRelayerSnapshot({ error: "no snapshot yet" })).toBeNull();
    expect(parseRelayerSnapshot(snapshot({ address: "0x123" }))).toBeNull();
  });

  it("drops networks the relayer does not serve and entries that are not objects", () => {
    const s = parseRelayerSnapshot(snapshot({ chains: [{ chainId: 1, balance: "1", status: "ok" }, "junk", null] }));
    expect(s?.chains).toEqual([]);
    expect(parseRelayerSnapshot(snapshot({ chains: "nope" }))?.chains).toEqual([]);
  });

  it("reads an unknown status as unavailable and refuses to print a balance that is not a decimal", () => {
    const s = parseRelayerSnapshot(
      snapshot({ chains: [{ chainId: 130, balance: "<b>1</b>", symbol: "E T H", capacity: -1, status: "weird" }] }),
    );
    expect(s?.chains[0]).toEqual({ chainId: 130, name: "Unichain", balance: "", symbol: "ETH", capacity: null, status: "unavailable" });
  });

  it("floors a fractional capacity and tolerates a missing updatedAt", () => {
    const s = parseRelayerSnapshot(snapshot({ updatedAt: "soon", chains: [{ chainId: 8453, balance: "1", capacity: 7.9, status: "low" }] }));
    expect(s?.updatedAt).toBe(0);
    expect(s?.chains[0].capacity).toBe(7);
  });
});

describe("fmtRelayerBalance", () => {
  it("truncates to four decimals without rounding up and trims trailing zeros", () => {
    expect(fmtRelayerBalance("0.012399")).toBe("0.0123");
    expect(fmtRelayerBalance("1.50000")).toBe("1.5");
    expect(fmtRelayerBalance("2.00001")).toBe("2");
    expect(fmtRelayerBalance("3")).toBe("3");
    expect(fmtRelayerBalance("")).toBe("");
  });
});
