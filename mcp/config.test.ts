import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChainConfig } from "./config.js";
import { findConfigPath, findManager, loadConfig, resolveRpcFallback, resolveRpcUrl, validateConfigDraft } from "./config.js";

// The config is the trust boundary made concrete: it names the managers this server will touch, whether
// it may broadcast at all, and where the operator key lives. A config that loads when it should not is
// the same class of problem as a policy that permits when it should not.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b";

const minimal = {
  chains: { "42161": { rpcUrl: "https://rpc.example.com/k", managers: [{ address: MANAGER, type: "volatile" }] } },
};

const envBackup = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in envBackup)) delete process.env[k];
  Object.assign(process.env, envBackup);
});

const tmpConfig = (body: unknown): string => {
  const dir = mkdtempSync(join(tmpdir(), "mcpcfg-"));
  const path = join(dir, "envelop-mcp-lp.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};

describe("validateConfigDraft", () => {
  // This is what stands between setup_write_config and an unloadable config overwriting a working one.
  it("accepts a minimal valid config", () => {
    expect(validateConfigDraft(minimal)).toEqual({ ok: true });
  });

  it("applies schema defaults rather than demanding every field", () => {
    expect(validateConfigDraft({ chains: { "1": {} } }).ok).toBe(true);
  });

  it("rejects a bad manager address, with a message naming the problem", () => {
    const r = validateConfigDraft({ chains: { "1": { managers: [{ address: "0xnope", type: "stable" }] } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/address/i);
  });

  it("rejects an unknown manager type — a typo must not silently pick a product", () => {
    // stable vs volatile decides which ABI the calldata is built against.
    expect(validateConfigDraft({ chains: { "1": { managers: [{ address: MANAGER, type: "stabel" }] } } }).ok).toBe(false);
  });

  it("rejects a non-URL rpcUrl and a nonsense policy value", () => {
    expect(validateConfigDraft({ chains: { "1": { rpcUrl: "rpc.example.com" } } }).ok).toBe(false);
    expect(validateConfigDraft({ policy: { maxOpsPerHour: -1 }, chains: { "1": {} } }).ok).toBe(false);
  });


  it("rejects a non-object outright instead of throwing", () => {
    expect(validateConfigDraft("nonsense").ok).toBe(false);
    expect(validateConfigDraft(null).ok).toBe(false);
  });
});

describe("loadConfig", () => {
  it("returns null when nothing exists — a fresh install boots into setup mode, not a crash", () => {
    process.env.MCP_CONFIG = join(mkdtempSync(join(tmpdir(), "mcpcfg-")), "absent.json");
    expect(loadConfig([])).toBeNull();
  });

  it("throws on a file that exists but is broken, so a typo is loud", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpcfg-"));
    const path = join(dir, "envelop-mcp-lp.json");
    writeFileSync(path, "{ not json");
    process.env.MCP_CONFIG = path;
    expect(() => loadConfig([])).toThrow(/Cannot parse config/);
  });


  it("leaves execute off unless the config says otherwise", () => {
    process.env.MCP_CONFIG = tmpConfig(minimal);
    expect(loadConfig([])!.chains[42161].execute).toBe(false);
  });

  it("refuses a config with no chains rather than serving a server that can do nothing", () => {
    process.env.MCP_CONFIG = tmpConfig({ chains: {} });
    expect(() => loadConfig([])).toThrow(/No chains configured/);
  });

  // U11: one block count is ~50 s on Arbitrum and ~40 min on Ethereum, so a chain can size its own.
  it("lets a chain override the global intent TTL and leaves the others on it", () => {
    process.env.MCP_CONFIG = tmpConfig({
      intentTtlBlocks: 150,
      chains: { "1": { managers: [], intentTtlBlocks: 10 }, "42161": { managers: [] } },
    });
    const cfg = loadConfig([])!;
    expect(cfg.chains[1].intentTtlBlocks).toBe(10);
    expect(cfg.chains[42161].intentTtlBlocks).toBe(150);
    expect(cfg.intentTtlBlocks).toBe(150);
  });

  it("refuses a non-positive per-chain TTL", () => {
    expect(validateConfigDraft({ chains: { "1": { intentTtlBlocks: 0 } } }).ok).toBe(false);
  });

  it("accepts the legacy single-chain shape", () => {
    process.env.MCP_CONFIG = tmpConfig({ chainId: 42161, rpcUrl: "https://rpc.example.com/k", managers: [] });
    expect(loadConfig([])!.chains[42161].chainId).toBe(42161);
  });
});

describe("findConfigPath", () => {
  it("prefers MCP_CONFIG, then --config, and reports everything it looked at", () => {
    process.env.MCP_CONFIG = "/tmp/from-env.json";
    const r = findConfigPath(["--config", "/tmp/from-flag.json"]);
    expect(r.searched[0]).toBe("/tmp/from-env.json");
    expect(r.searched).toContain("/tmp/from-flag.json");
    // searched is what setup_write_config confines writes to, so it must list real candidates.
    expect(r.searched.length).toBeGreaterThanOrEqual(3);
  });

  it("accepts --config=<path> as well as a separate argument", () => {
    delete process.env.MCP_CONFIG;
    expect(findConfigPath(["--config=/tmp/eq.json"]).searched).toContain("/tmp/eq.json");
  });

  it("reports exists=true and the path when a candidate is really there", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpcfg-"));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "envelop-mcp-lp.json");
    writeFileSync(path, JSON.stringify(minimal));
    process.env.MCP_CONFIG = path;
    const r = findConfigPath([]);
    expect(r.exists).toBe(true);
    expect(r.path).toBe(path);
  });
});

describe("resolveRpcUrl", () => {
  const chain = (over: Partial<ChainConfig>): ChainConfig => ({
    chainId: 42161,
    execute: false,
    managers: [],
    policy: { maxOpsPerHour: 20, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true },
    intentTtlBlocks: 200,
    ...over,
  });

  it("prefers the explicit URL, then the named env var, then the conventional one", () => {
    process.env.CUSTOM_RPC = "https://named.example.com";
    process.env.ARBITRUM_RPC_URL = "https://conventional.example.com";
    expect(resolveRpcUrl(chain({ rpcUrl: "https://explicit.example.com" }))).toBe("https://explicit.example.com");
    expect(resolveRpcUrl(chain({ rpcUrlEnv: "CUSTOM_RPC" }))).toBe("https://named.example.com");
    expect(resolveRpcUrl(chain({}))).toBe("https://conventional.example.com");
  });

  it("throws an actionable message naming the env var when nothing resolves", () => {
    delete process.env.ARBITRUM_RPC_URL;
    expect(() => resolveRpcUrl(chain({}))).toThrow(/ARBITRUM_RPC_URL/);
  });
  it("finds the reserve the same way, from <VAR>_FALLBACK last, and never returns the primary itself", () => {
    process.env.CUSTOM_RESERVE = "https://named-reserve.example.com";
    process.env.ARBITRUM_RPC_URL_FALLBACK = "https://conventional-reserve.example.com";
    expect(resolveRpcFallback(chain({ rpcFallbackUrl: "https://explicit-reserve.example.com" }))).toBe("https://explicit-reserve.example.com");
    expect(resolveRpcFallback(chain({ rpcFallbackUrlEnv: "CUSTOM_RESERVE" }))).toBe("https://named-reserve.example.com");
    expect(resolveRpcFallback(chain({}))).toBe("https://conventional-reserve.example.com");
    expect(resolveRpcFallback(chain({}), "https://conventional-reserve.example.com")).toBeUndefined();
    delete process.env.ARBITRUM_RPC_URL_FALLBACK;
    delete process.env.CUSTOM_RESERVE;
    expect(resolveRpcFallback(chain({}))).toBeUndefined();
  });
});

describe("findManager", () => {
  it("matches case-insensitively and misses anything not listed", () => {
    const c = { managers: [{ address: MANAGER, type: "volatile" as const }] } as unknown as ChainConfig;
    expect(findManager(c, MANAGER.toUpperCase())?.type).toBe("volatile");
    expect(findManager(c, "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef")).toBeUndefined();
  });
});
