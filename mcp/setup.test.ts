import { describe, it, expect } from "vitest";
import type { Address } from "viem";
import { mergeIntoConfig, parseManagerUrl, redactSecrets, type ManagerProbe } from "./setup.js";

// Onboarding runs before there is any config, so these functions decide what the agent is allowed to
// read back and what lands on disk. Two of them are why a secret used to reach the transcript.

const MANAGER = "0x60723973ABF3BBC2ce7EB4400B728390D55e264b" as Address;
const OTHER = "0x467a9803a6DB51EfBEf9CDA3837750264D86fa41" as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;

const probe = (over: Partial<ManagerProbe> = {}): ManagerProbe => ({
  chainId: 42161,
  manager: MANAGER,
  type: "volatile",
  owner: OTHER,
  name: "Envelop Volatile LP Manager #1",
  managedStables: 1,
  managedTokens: [{ address: USDC, symbol: "USDC", decimals: 6 }],
  pools: 4,
  priceOracle: "0x0000000000000000000000000000000000000000",
  oracleWired: false,
  detectedVia: "lens.oracleType",
  ...over,
});

describe("parseManagerUrl", () => {
  it("pulls chain, manager and origin out of a manager link", () => {
    const p = parseManagerUrl(`https://unisafe.envelop.is/manager/42161/${MANAGER}`);
    expect(p.chainId).toBe(42161);
    expect(p.manager.toLowerCase()).toBe(MANAGER.toLowerCase());
    expect(p.origin).toBe("https://unisafe.envelop.is");
  });

  it("tolerates a deeper path, a query and whitespace", () => {
    const p = parseManagerUrl(`  https://unisafe.envelop.is/manager/42161/${MANAGER}/allocate?mode=advanced  `);
    expect(p.chainId).toBe(42161);
  });

  it("refuses a non-URL, a non-http scheme and a path without /manager/", () => {
    expect(() => parseManagerUrl("not a url")).toThrow(/Not a URL/);
    expect(() => parseManagerUrl(`file:///manager/1/${MANAGER}`)).toThrow(/scheme/);
    expect(() => parseManagerUrl("https://unisafe.envelop.is/app")).toThrow(/manager/);
  });

  it("refuses a bad chain id rather than guessing", () => {
    expect(() => parseManagerUrl(`https://unisafe.envelop.is/manager/0/${MANAGER}`)).toThrow(/chain id/);
    expect(() => parseManagerUrl(`https://unisafe.envelop.is/manager/abc/${MANAGER}`)).toThrow(/chain id/);
  });
});

describe("mergeIntoConfig", () => {
  it("adds the manager under its chain and leaves execute off", () => {
    // Nothing gets broadcast rights from onboarding alone; the human flips it deliberately.
    const d = mergeIntoConfig(undefined, { probe: probe() });
    const chain = (d.chains as Record<string, Record<string, unknown>>)["42161"];
    expect(chain.execute).toBe(false);
    expect(chain.managers).toHaveLength(1);
  });

  it("never duplicates a manager already present, whatever the case", () => {
    const first = mergeIntoConfig(undefined, { probe: probe() });
    const second = mergeIntoConfig(first, { probe: probe({ manager: MANAGER.toLowerCase() as Address }) });
    expect((second.chains as Record<string, Record<string, unknown>>)["42161"].managers).toHaveLength(1);
  });

  it("keeps unrelated chains and settings untouched", () => {
    const existing = { chains: { "1": { execute: true, managers: [] } }, intentTtlBlocks: 42 };
    const d = mergeIntoConfig(existing, { probe: probe() });
    expect((d.chains as Record<string, unknown>)["1"]).toEqual({ execute: true, managers: [] });
    expect(d.intentTtlBlocks).toBe(42);
  });

  it("writes the policy block out explicitly instead of leaving it to silent defaults", () => {
    // The values equal the schema defaults either way. The point is that a human reviewing the draft
    // can SEE that maxAmountPerTx is empty — i.e. that no amount cap is in force. An absent block reads
    // as "defaults are fine", and get_status then echoes an empty map that reads as "configured".
    const d = mergeIntoConfig(undefined, { probe: probe() });
    expect(d.policy).toEqual({
      maxOpsPerHour: 20,
      maxLegsPerCall: 8,
      defaultSlippageBps: 50,
      maxAmountPerTx: {},
    });
  });

  it("does not overwrite a policy block the operator already tuned", () => {
    const existing = { policy: { maxOpsPerHour: 3, maxAmountPerTx: { [USDC.toLowerCase()]: "1000000" } } };
    const d = mergeIntoConfig(existing, { probe: probe() });
    expect(d.policy).toEqual(existing.policy);
  });

  it("keeps the advisory frontend source opt-in", () => {
    const d = mergeIntoConfig(undefined, { probe: probe(), frontendOrigin: "https://unisafe.envelop.is" });
    expect(d.frontend).toEqual({ origin: "https://unisafe.envelop.is", enabled: false });
  });

  it("pins the wallet directory once and does not move it later", () => {
    const first = mergeIntoConfig(undefined, { probe: probe(), walletDir: "/home/u/.foundry/keystores" });
    const second = mergeIntoConfig(first, { probe: probe(), walletDir: "/somewhere/else" });
    expect((second.wallet as Record<string, unknown>).dir).toBe("/home/u/.foundry/keystores");
  });
});

describe("redactSecrets", () => {
  const full = {
    chains: { "42161": { rpcUrl: "https://arb-mainnet.g.alchemy.com/v2/SUPERSECRETKEY", execute: true } },
    wallet: { dir: "/home/u/.foundry/keystores", password: "correct horse battery staple", active: "op.json" },
  };

  it("reduces an rpcUrl to its host — the key lives in the path", () => {
    const out = redactSecrets(full);
    const url = ((out.chains as Record<string, Record<string, unknown>>)["42161"].rpcUrl as string);
    expect(url).not.toContain("SUPERSECRETKEY");
    expect(url).toContain("arb-mainnet.g.alchemy.com");
  });

  it("drops the wallet password — it decrypts every keystore in wallet.dir", () => {
    // This is the one that used to reach the model. mergeIntoConfig starts from a deep copy of the
    // config already on disk, so an existing password rode along into a draft the agent asked to
    // *review*, through a tool annotated read-only.
    expect(JSON.stringify(redactSecrets(full))).not.toContain("correct horse battery staple");
  });

  it("keeps wallet.dir, which is not a secret and is worth quoting back", () => {
    expect((redactSecrets(full).wallet as Record<string, unknown>).dir).toBe("/home/u/.foundry/keystores");
  });

  it("hides the whole block when there is no dir to keep", () => {
    expect(redactSecrets({ wallet: { password: "s3cret" } }).wallet).toBe("… (hidden)");
  });

  it("does not mutate the caller's object — the real values still go to disk", () => {
    const original = JSON.parse(JSON.stringify(full));
    redactSecrets(full);
    expect(full).toEqual(original);
  });

  it("survives a config with neither chains nor wallet", () => {
    expect(() => redactSecrets({})).not.toThrow();
  });

  it("hides an unparseable rpcUrl rather than echoing it", () => {
    const out = redactSecrets({ chains: { "1": { rpcUrl: "not-a-url-but-maybe-a-secret" } } });
    expect((out.chains as Record<string, Record<string, unknown>>)["1"].rpcUrl).toBe("… (hidden)");
  });
});
