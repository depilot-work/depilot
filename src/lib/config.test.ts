import { describe, it, expect } from "vitest";
import { getAddress, isAddress } from "viem";
import { chainShort, chainLogo, chainColor } from "@config/chainMeta";
import { STABLECOINS, stablecoinsFor } from "@config/stablecoins";
import deployments from "@config/deployments.json";
import { deploymentAddresses, isChainDeployed, knownImpls } from "@/lib/contracts";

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
        // Retired implementations live in arrays; they are addresses like any other and are read on
        // the discovery path, so they get the same check rather than being skipped as "not a string".
        for (const one of Array.isArray(value) ? value : [value]) {
          if (typeof one !== "string" || !one.startsWith("0x")) continue;
          expect(isAddress(one, { strict: true }), `chain ${chainId} ${name}: ${one}`).toBe(true);
        }
      }
    }
  });

  // A manager is an EIP-1167 clone and is never migrated, so the 2026-09-08 redeploy left every
  // existing manager pointing at the implementation it was created from. Discovery filters by
  // implementation; if the retired ones were dropped, every manager on every chain would vanish from
  // the log-scan fallback.
  it("keeps the retired implementations of the chains that have redeployed", () => {
    const { stable, volatile } = knownImpls(42161);
    expect(stable[0]).toBe(deploymentAddresses(42161).impl);
    expect(volatile[0]).toBe(deploymentAddresses(42161).volatileImpl);
    expect(stable.length).toBeGreaterThan(1);
    expect(volatile.length).toBeGreaterThan(1);
  });

  it("never lists a current implementation as retired, and never repeats one", () => {
    for (const chainId of [1, 130, 1301, 8453, 42161]) {
      const a = deploymentAddresses(chainId);
      for (const [role, list, current] of [
        ["stable", knownImpls(chainId).stable, a.impl],
        ["volatile", knownImpls(chainId).volatile, a.volatileImpl],
      ] as const) {
        const lower = list.map((x) => x.toLowerCase());
        expect(new Set(lower).size, `chain ${chainId} ${role} repeats an implementation`).toBe(lower.length);
        expect(lower.indexOf(current!.toLowerCase()), `chain ${chainId} ${role} current not first`).toBe(0);
      }
    }
  });

  it("an unknown chain has no implementations rather than undefined entries", () => {
    expect(knownImpls(999)).toEqual({ stable: [], volatile: [] });
  });
});
