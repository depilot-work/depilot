import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Address } from "viem";
import { useRefreshManager } from "./useRefreshManager";

const MANAGER = "0xAbCdEf1111111111111111111111111111111111" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;

const CONFIG = ["readContract", { functionName: "managerConfig", args: [MANAGER.toLowerCase()] }];
const NFT = ["readContract", { functionName: "tokenURI", address: MANAGER }];
const OTHER_CONFIG = ["readContract", { functionName: "managerConfig", args: [OTHER] }];
const HISTORY = ["position-history", 42161, MANAGER];

function setup(manager: Address | undefined) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  for (const key of [CONFIG, NFT, OTHER_CONFIG, HISTORY]) qc.setQueryData(key, "cached");
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  renderHook(() => useRefreshManager(manager), { wrapper }).result.current();
  return (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;
}

describe("useRefreshManager", () => {
  it("marks every on-chain read of the manager stale, whatever the address casing", () => {
    const invalidated = setup(MANAGER);
    expect(invalidated(CONFIG)).toBe(true);
    expect(invalidated(NFT)).toBe(true);
  });

  it("leaves other managers and the history reads alone", () => {
    const invalidated = setup(MANAGER);
    expect(invalidated(OTHER_CONFIG)).toBe(false);
    expect(invalidated(HISTORY)).toBe(false);
  });

  it("does nothing without a manager", () => {
    expect(setup(undefined)(CONFIG)).toBe(false);
  });
});
