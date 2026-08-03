import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Keystore from "ox/Keystore";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { generateWallet, listWallets, unlockFile } from "./wallet.js";
import type { McpConfig } from "./config.js";

// Minimal McpConfig standing in for a real one: the wallet layer only reads `wallet` + `configPath`
// (relative paths resolve against the config's directory, and here the dir is absolute anyway).
const cfgFor = (dir: string, n: number): McpConfig =>
  ({
    configPath: join(dir, "config.json"),
    wallet: { dir, scrypt: { n } },
    policy: {
      maxOpsPerHour: 20,
      maxLegsPerCall: 8,
      defaultSlippageBps: 50,
      maxAmountPerTx: {},
      requireSimulate: true,
    },
    intentTtlBlocks: 200,
    oracle: { baseUrl: "https://api.envelop.is", enabled: true },
    chains: {},
  }) satisfies McpConfig;

// Standalone check for the keystore layer — `npx tsx keystore.selftest.ts`, and part of `npm run
// selftest`, which CI does run. It stays OUT of the vitest suite (`npm test`) deliberately: the scrypt
// vectors below burn ~2 s of CPU each by design, which is the point of them and the wrong thing to pay
// on every watch-mode save.
//
// It pins the two things that would silently produce a WRONG (or unopenable) operator wallet:
//  1. the official Web3 Secret Storage test vectors still decrypt to the documented private key with
//     ox's SYNC api (the async one is broken in ox 0.14.x — that's why we only use the sync path);
//  2. a wallet we generate can be re-unlocked, and lands on disk with the geth-style `address` field
//     so `cast wallet address --keystore <file>` agrees.

const EXPECTED = "0x7a28b5ba57c53603b0b07b56bba752f7784bf506fa95edc395f5cf6c7514fe9d";

// https://ethereum.org/en/developers/docs/data-structures-and-encoding/web3-secret-storage/
const PBKDF2_VECTOR = {
  version: 3,
  id: "3198bc9c-6672-5ab3-d995-4942343ae5b6",
  crypto: {
    ciphertext: "5318b4d5bcd28de64ee5559e671353e16f075ecae9f99c7a79a38af5f869aa46",
    cipherparams: { iv: "6087dab2f9fdbbfaddc31a909735c1e6" },
    cipher: "aes-128-ctr",
    kdf: "pbkdf2",
    kdfparams: {
      c: 262144,
      dklen: 32,
      prf: "hmac-sha256",
      salt: "ae3cd4e7013836a3df6bd7241b12db061dbe2c6785853cce422d148a624ce0bd",
    },
    mac: "517ead924a9d0dc3124507e3393d175ce3ff7c1e96529c6c555ce9e51205e9b2",
  },
} as const satisfies Keystore.Keystore;

const SCRYPT_VECTOR = {
  version: 3,
  id: "3198bc9c-6672-5ab3-d995-4942343ae5b6",
  crypto: {
    ciphertext: "d172bf743a674da9cdad04534d56926ef8358534d458fffccd4e6ad2fbde479c",
    cipherparams: { iv: "83dbcc02d8ccb40e466191a123791e0e" },
    cipher: "aes-128-ctr",
    kdf: "scrypt",
    kdfparams: {
      dklen: 32,
      n: 262144,
      p: 8,
      r: 1,
      salt: "ab0c7876052600dd703518d6fc3fe8984592145b591fc8fb5c6d43190334ba19",
    },
    mac: "2103ac29920d71da29f15d75b4a16dbe95cfd7ff8faea1056c33131d846e3097",
  },
} as const satisfies Keystore.Keystore;

let failures = 0;
function check(name: string, fn: () => void) {
  const started = process.hrtime.bigint();
  try {
    fn();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(`  ok   ${name} (${ms.toFixed(0)} ms)`);
  } catch (e) {
    failures += 1;
    console.log(`  FAIL ${name}: ${(e as Error).message}`);
  }
}

function assertEq(actual: unknown, expected: unknown, what: string) {
  if (actual !== expected) throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}

console.log("keystore selftest (ox/Keystore, sync api only)");

check("official pbkdf2 vector decrypts to the documented key", () => {
  const key = Keystore.toKey(PBKDF2_VECTOR, { password: "testpassword" });
  assertEq(Keystore.decrypt(PBKDF2_VECTOR, key), EXPECTED, "private key");
});

check("official scrypt vector decrypts to the documented key", () => {
  const key = Keystore.toKey(SCRYPT_VECTOR, { password: "testpassword" });
  assertEq(Keystore.decrypt(SCRYPT_VECTOR, key), EXPECTED, "private key");
});

check("wrong password fails loudly instead of yielding garbage", () => {
  let threw = false;
  try {
    Keystore.decrypt(PBKDF2_VECTOR, Keystore.toKey(PBKDF2_VECTOR, { password: "not-the-password" }));
  } catch {
    threw = true;
  }
  if (!threw) throw new Error("a wrong password was accepted");
});

check("generate → list → unlock round-trips (cheap n, geth r=8 p=1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-operator-keystore-"));
  try {
    const wallet = cfgFor(dir, 8192);
    const { address, file } = generateWallet(wallet, "hunter2", "selftest");

    const listed = listWallets(wallet, file);
    assertEq(listed.length, 1, "wallets in dir");
    assertEq(listed[0]?.address, address, "address read from the file (no decryption)");
    assertEq(listed[0]?.active, true, "active flag");

    assertEq(unlockFile(wallet, file, "hunter2").address, address, "unlocked address");

    const params = JSON.parse(readFileSync(join(dir, file), "utf8")) as Keystore.Keystore & { address: string };
    if (params.crypto.kdf !== "scrypt") throw new Error(`kdf: expected scrypt, got ${params.crypto.kdf}`);
    const kdfparams = params.crypto.kdfparams as { r: number; p: number };
    assertEq(kdfparams.r, 8, "scrypt r (geth standard)");
    assertEq(kdfparams.p, 1, "scrypt p (geth standard)");
    assertEq(`0x${params.address}`, address.toLowerCase(), "address field written for cast/geth");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('empty password ("" — no passphrase) round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-operator-keystore-"));
  try {
    const wallet = cfgFor(dir, 8192);
    const { address, file } = generateWallet(wallet, "", "nopass");
    assertEq(unlockFile(wallet, file, "").address, address, "unlocked address");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check("a generated key is a valid secp256k1 private key", () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-operator-keystore-"));
  try {
    const wallet = cfgFor(dir, 8192);
    const { address, file } = generateWallet(wallet, "hunter2");
    const account = unlockFile(wallet, file, "hunter2");
    // Re-derive from the decrypted key the same way viem would for signing.
    const ks = JSON.parse(readFileSync(join(dir, file), "utf8")) as Keystore.Keystore;
    const pk = Keystore.decrypt(ks, Keystore.toKey(ks, { password: "hunter2" })) as Hex;
    assertEq(privateKeyToAccount(pk).address, account.address, "re-derived address");
    assertEq(account.address, address, "reported address");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
