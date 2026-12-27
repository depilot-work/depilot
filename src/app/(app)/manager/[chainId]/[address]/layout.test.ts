import { describe, expect, it } from "vitest";
import { managerMetadata } from "./layout";

// task_113: the share card called every manager a stablecoin one, whatever its name said.
describe("managerMetadata", () => {
  const url = "https://unisafe.envelop.is/manager/42161/0x60723973ABF3BBC2ce7EB4400B728390D55e264b";

  it("does not call a Volatile manager a stablecoin one — in any of the three descriptions", () => {
    const m = managerMetadata({ name: "Envelop Volatile LP Manager", chainName: "Arbitrum One", address: "0x60723973ABF3BBC2ce7EB4400B728390D55e264b", url });
    const descriptions = [m.description, m.openGraph?.description, m.twitter?.description];
    for (const d of descriptions) {
      expect(d).toContain("Envelop Volatile LP Manager");
      expect(d).toContain("Arbitrum One");
      expect(d).not.toMatch(/stablecoin/i);
    }
    expect(m.title).toBe("Envelop Volatile LP Manager · 0x6072…264b");
  });

  it("names the class only through the manager's own name", () => {
    const stable = managerMetadata({ name: "Envelop Stable LP Manager", chainName: "Unichain", address: "0x7c77000000000000000000000000000000000000", url });
    const anon = managerMetadata({ name: null, chainName: undefined, address: "0x7c77000000000000000000000000000000000000", url });
    expect(stable.description).toContain("Envelop Stable LP Manager — an NFT-owned Uniswap v4 LP manager on Unichain");
    expect(anon.description).toBe("Manager — an NFT-owned Uniswap v4 LP manager, earning Uniswap v4 trading fees via Depilot.");
  });
});
