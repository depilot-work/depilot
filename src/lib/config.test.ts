import { describe, it, expect } from "vitest";
import { getAddress, isAddress } from "viem";
import { chainShort, chainLogo, chainColor } from "@config/chainMeta";
import { STABLECOINS, stablecoinsFor } from "@config/stablecoins";
import deployments from "@config/deployments.json";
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

  // This list is handed to UniLens.managerConfig verbatim as `extraTokens`, so viem checksums every
  // entry at encode time and one mis-cased character throws — taking the whole manager read down for
  // that chain. Three Unichain entries shipped that way and nothing caught it: a wrong checksum is
  // invisible to both the type checker and the linter. The file's own header promises checksummed
  // addresses, so hold it to that.
  it.each(Object.keys(STABLECOINS).map(Number))("chain %i: every address is in canonical checksum case", (chainId) => {
    for (const address of STABLECOINS[chainId]) {
      expect(getAddress(address), `${address} is not checksummed`).toBe(address);
    }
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

  // Same failure mode as the stablecoin list — these feed every contract call. Checked with `strict`
  // rather than canonical case on purpose: an all-lowercase address is the valid un-checksummed form
  // and several entries here are written that way, so only a mis-cased one should fail.
  it("every deployment address is a valid address", () => {
    for (const [chainId, entry] of Object.entries(deployments)) {
      if (typeof entry !== "object" || entry === null) continue; // top-level "_comment"
      for (const [name, value] of Object.entries(entry)) {
        if (typeof value !== "string" || !value.startsWith("0x")) continue;
        expect(isAddress(value, { strict: true }), `chain ${chainId} ${name}: ${value}`).toBe(true);
      }
    }
  });
});
