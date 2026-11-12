import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { loadOrCreateKey, nextKey, promoteNextKey, readKey, writeKeyExclusive } from "./key.js";

const dir = () => mkdtempSync(join(tmpdir(), "relayer-key-"));

describe("relayer key (task_249)", () => {
  it("is generated once, 0600, in a 0700 directory, and only its address is exposed", () => {
    const d = join(dir(), "keys");
    const file = join(d, "relayer.key");
    const k = loadOrCreateKey(file);
    expect(k.created).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(d).mode & 0o777).toBe(0o700);
    expect(readFileSync(file, "utf8").trim()).toMatch(/^0x[0-9a-f]{64}$/);
    // no temporary file left behind
    expect(readdirSync(d)).toEqual(["relayer.key"]);
    expect(k.account.address).toBe(privateKeyToAccount(readFileSync(file, "utf8").trim() as `0x${string}`).address);
  });

  it("never overwrites an existing key", () => {
    const file = join(dir(), "relayer.key");
    const first = loadOrCreateKey(file);
    const gen = vi.fn(generatePrivateKey);
    const second = loadOrCreateKey(file, gen);
    expect(second.created).toBe(false);
    expect(gen).not.toHaveBeenCalled();
    expect(second.account.address).toBe(first.account.address);
    // the exclusive write itself refuses a taken name, and leaves the old bytes alone
    const before = readFileSync(file, "utf8");
    expect(writeKeyExclusive(file, generatePrivateKey())).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("refuses a key file other users can read, and a file that is not a key", () => {
    const d = dir();
    const loose = join(d, "loose.key");
    writeFileSync(loose, generatePrivateKey());
    chmodSync(loose, 0o644);
    expect(() => readKey(loose)).toThrow(/must be 0600/);
    const junk = join(d, "junk.key");
    writeFileSync(junk, "hello", { mode: 0o600 });
    expect(() => readKey(junk)).toThrow(/not a private key/);
  });

  it("rotation: the next key is reused if a rotation is re-run, the old one is retired, not deleted", () => {
    const d = dir();
    const file = join(d, "relayer.key");
    const old = loadOrCreateKey(file).account;
    const n1 = nextKey(file);
    const n2 = nextKey(file);
    expect(n2.address).toBe(n1.address);
    const { retired, account } = promoteNextKey(file, Date.UTC(2026, 10, 12));
    expect(account.address).toBe(n1.address);
    expect(readKey(file).address).toBe(n1.address);
    expect(readKey(retired).address).toBe(old.address);
    expect(retired).toMatch(new RegExp(`retired-2026-11-12T00-00-00-000Z-${old.address}\\.key$`));
    expect(existsSync(join(d, "relayer.next.key"))).toBe(false);
  });
});
