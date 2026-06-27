import { describe, it, expect } from "vitest";
import { chainShort, chainLogo, chainColor } from "@config/chainMeta";
import { stablecoinsFor } from "@config/stablecoins";
import { deploymentAddresses, isChainDeployed } from "@/lib/contracts";

describe("chainMeta", () => {
  it("known chains", () => {
    expect(chainShort(1)).toBe("ETH");
    expect(chainShort(130)).toBe("UNI");
    expect(chainShort(1301)).toBe("UNs");
    expect(chainLogo(1)).toBe("/chains/1.svg");
    expect(chainColor(130)).toBe("#F50DB4");
  });
  it("unknown chain → fallbacks", () => {
    expect(chainShort(999)).toBe("?");
    expect(chainLogo(999)).toBeUndefined();
    expect(chainColor(999)).toBe("#52525b");
  });
});

describe("stablecoinsFor", () => {
  it("returns the allowlist for configured chains", () => {
    expect(stablecoinsFor(1)?.length).toBeGreaterThanOrEqual(5);
    expect(stablecoinsFor(130)?.length).toBeGreaterThanOrEqual(2);
  });
  it("returns null for chains without an allowlist", () => {
    expect(stablecoinsFor(999)).toBeNull();
  });
});

describe("contracts deployment config", () => {
  it("Unichain (130) is deployed (factory + lens present)", () => {
    expect(isChainDeployed(130)).toBe(true);
    expect(deploymentAddresses(130).factory).toBeDefined();
  });
  it("unknown chain is not deployed and yields undefined addresses", () => {
    expect(isChainDeployed(999)).toBe(false);
    const a = deploymentAddresses(999);
    expect(a.factory).toBeUndefined();
    expect(a.lens).toBeUndefined();
  });
});
