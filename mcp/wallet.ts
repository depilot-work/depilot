import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import * as Keystore from "ox/Keystore";
import { generatePrivateKey, nonceManager, privateKeyToAccount } from "viem/accounts";
import { formatEther, getAddress, type Account, type Address, type Hex, type PublicClient } from "viem";
import { here, type McpConfig, type WalletConfig } from "./config.js";

// ---------------------------------------------------------------------------------------------
// Encrypted operator wallets (Web3 Secret Storage / keystore v3).
//
// Why ox/Keystore: it ships INSIDE viem (viem → ox), so keystore support costs zero new dependencies
// and reuses the very same @noble/* primitives viem already loads — no second secp256k1/keccak build.
// viem itself has no keystore API; ox is where it lives.
//
// Two hard constraints, both verified against the official spec test vectors (see keystore.selftest.ts):
//  1. SYNC ONLY. `Keystore.toKeyAsync`/`scryptAsync` in ox 0.14.x ignore the keystore's own r/p and
//     hardcode p=8, r=1 — a geth-standard keystore (r=8, p=1) then fails as "corrupt keystore", i.e.
//     the bug masquerades as a wrong password. The sync path honours r/p correctly.
//  2. ALWAYS pass r=8, p=1 when generating. ox's scrypt defaults are n=262144, p=8, r=1 (copied from
//     the spec's test vector, not from geth): r=1 drops scrypt's memory cost from 256 MB to 32 MB, an
//     8x weaker key at identical CPU time.
//
// scrypt at n=262144 blocks the event loop for ~1.3-2.6 s. That is fine on boot and inside an explicit
// wallet tool call (nothing else is in flight); never call it from a hot path.
// ---------------------------------------------------------------------------------------------

// geth standard. Not configurable: see constraint 2 above.
const SCRYPT_R = 8;
const SCRYPT_P = 1;

// Gas ceiling used to turn a native balance into "how many more ops can I afford". A real Arbitrum
// recenter (remove → swap → re-add) measured 393k, so 400k is one representative worst-case op.
const OPS_GAS_ESTIMATE = 400_000n;

export type WalletSource = { kind: "keystore"; file: string } | { kind: "env" };

export function describeSource(source: WalletSource): string {
  return source.kind === "env" ? "env:OPERATOR_PRIVATE_KEY" : `keystore:${source.file}`;
}

// ---- paths ----

export function walletDir(wallet: WalletConfig): string {
  return isAbsolute(wallet.dir) ? wallet.dir : resolve(here(), wallet.dir);
}

// Lives INSIDE the keystore dir (so two configs pointing at different dirs keep separate state) and is
// deliberately not named *.json — listWallets() would otherwise pick it up as a keystore.
function statePath(wallet: WalletConfig): string {
  return join(walletDir(wallet), "active.state");
}

// ---- password resolution ----

/**
 * Password precedence: env → passwordFile → inline config. Returns the password plus a warning to
 * surface on stderr when a weak source was used.
 *
 * `"password": ""` in the config is a deliberate, supported choice: the keystore is still a valid v3
 * file (and still opens with `cast --password ""`), but an empty passphrase means anyone who can READ
 * the file can extract the key — no better than a plaintext key, just less obvious. File permissions
 * (0600 file / 0700 dir, enforced on write) become the whole defence. An EMPTY env var is treated as
 * "unset" instead, so a stray `OPERATOR_KEYSTORE_PASSWORD=` in a .env cannot silently downgrade a
 * password-protected keystore into an unopenable one.
 */
export function resolvePassword(wallet: WalletConfig): { password: string; warning?: string } {
  const fromEnv = process.env.OPERATOR_KEYSTORE_PASSWORD;
  if (fromEnv) return { password: fromEnv };

  if (wallet.passwordFile) {
    const path = isAbsolute(wallet.passwordFile) ? wallet.passwordFile : resolve(here(), wallet.passwordFile);
    const password = readFileSync(path, "utf8").replace(/\r?\n$/, "");
    if (!password) throw new Error(`wallet.passwordFile ${path} is empty.`);
    return { password };
  }

  if (wallet.password === "") {
    return {
      password: "",
      warning:
        "keystore password is EMPTY by configuration — the key is recoverable by anyone who can read " +
        `${walletDir(wallet)}, so the file mode (0600) is the only protection. Set a password via ` +
        "OPERATOR_KEYSTORE_PASSWORD / wallet.passwordFile to fix that.",
    };
  }

  if (wallet.password) {
    return {
      password: wallet.password,
      warning:
        'using the inline "password" from mcp.config.json — it sits on disk beside the keystore, so file ' +
        "permissions are the only protection left. chmod 600 the config, or move the password to the " +
        "OPERATOR_KEYSTORE_PASSWORD env var / wallet.passwordFile.",
    };
  }

  throw new Error(
    'No keystore password. Set OPERATOR_KEYSTORE_PASSWORD, or wallet.passwordFile, or wallet.password in mcp.config.json ("" is allowed and means no password).',
  );
}

// ---- keystore files ----

// A keystore file as it lands on disk: the v3 object plus the conventional lowercase `address` field.
// ox's encrypt() omits `address`; we write it so `cast wallet` / geth / other wallets can read our
// files, and so list_wallets can show addresses WITHOUT decrypting anything.
type KeystoreFile = Keystore.Keystore & { address?: string };

function readKeystore(path: string): KeystoreFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read keystore ${path}: ${(e as Error).message}`);
  }
  const ks = parsed as KeystoreFile;
  if (!ks || typeof ks !== "object" || ks.version !== 3 || !ks.crypto?.ciphertext) {
    throw new Error(`${path} is not a Web3 Secret Storage v3 keystore (expected {"version":3,"crypto":{...}}).`);
  }
  return ks;
}

export type WalletListEntry = { file: string; address: Address | null; active: boolean };

/** Every keystore in the wallet dir. Addresses come from the file's `address` field — no unlocking. */
export function listWallets(wallet: WalletConfig, activeFile?: string): WalletListEntry[] {
  const dir = walletDir(wallet);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => {
      let address: Address | null = null;
      try {
        const raw = readKeystore(join(dir, file)).address;
        address = raw ? getAddress(raw.startsWith("0x") ? raw : `0x${raw}`) : null;
      } catch {
        address = null; // unreadable/foreign file: listed, but flagged with a null address
      }
      return { file, address, active: file === activeFile };
    });
}

/** Decrypt a keystore into a viem account. The private key never leaves this function's caller chain. */
export function unlockFile(wallet: WalletConfig, file: string, password: string): Account {
  const path = join(walletDir(wallet), file);
  const ks = readKeystore(path);
  let privateKey: Hex;
  try {
    // SYNC only — see constraint 1 at the top of this file.
    privateKey = Keystore.decrypt(ks, Keystore.toKey(ks, { password })) as Hex;
  } catch (e) {
    // ox throws "corrupt keystore" for a bad MAC, which in practice means a wrong password.
    throw new Error(`Cannot unlock ${file}: ${(e as Error).message} (wrong password, or a corrupt file).`);
  }
  const account = privateKeyToAccount(privateKey, { nonceManager });

  const claimed = ks.address ? getAddress(ks.address.startsWith("0x") ? ks.address : `0x${ks.address}`) : undefined;
  if (claimed && claimed !== account.address) {
    throw new Error(`${file} claims address ${claimed} but decrypts to ${account.address} — refusing to use it.`);
  }
  return account;
}

function fileNameFor(address: Address, label?: string): string {
  const slug = label?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
  return `${slug ? `${slug}-` : "op-"}${address.toLowerCase()}.json`;
}

/** Encrypt a private key into the wallet dir under the server's password. Returns the file name. */
function writeKeystore(
  wallet: WalletConfig,
  privateKey: Hex,
  password: string,
  address: Address,
  label?: string,
): string {
  const dir = walletDir(wallet);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const [key, opts] = Keystore.scrypt({ password, n: wallet.scrypt.n, r: SCRYPT_R, p: SCRYPT_P });
  const ks = Keystore.encrypt(privateKey, key, opts);
  // `address` (lowercase, no 0x) is the geth convention; ox does not write it.
  const payload: KeystoreFile = { ...ks, address: address.toLowerCase().slice(2) };

  const file = fileNameFor(address, label);
  const path = join(dir, file);
  if (existsSync(path)) throw new Error(`${file} already exists in ${dir} — that address is already imported.`);
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return file;
}

/** Fresh random operator wallet. The private key is written encrypted and NEVER returned. */
export function generateWallet(wallet: WalletConfig, password: string, label?: string): { address: Address; file: string } {
  const privateKey = generatePrivateKey();
  const address = privateKeyToAccount(privateKey).address;
  return { address, file: writeKeystore(wallet, privateKey, password, address, label) };
}

/**
 * Import a foreign keystore: decrypt once with ITS password, then re-encrypt under the server's own
 * password so every file in the dir opens with one password.
 */
export function importKeystore(
  wallet: WalletConfig,
  serverPassword: string,
  input: { keystoreJson?: string; keystorePath?: string; password?: string; label?: string },
): { address: Address; file: string } {
  let raw: string;
  if (input.keystorePath) {
    const path = isAbsolute(input.keystorePath) ? input.keystorePath : resolve(here(), input.keystorePath);
    raw = readFileSync(path, "utf8");
  } else if (input.keystoreJson) {
    raw = input.keystoreJson;
  } else {
    throw new Error("Provide keystorePath (preferred) or keystoreJson.");
  }

  let ks: KeystoreFile;
  try {
    ks = JSON.parse(raw) as KeystoreFile;
  } catch (e) {
    throw new Error(`keystoreJson is not valid JSON: ${(e as Error).message}`);
  }
  if (ks?.version !== 3 || !ks.crypto?.ciphertext) {
    throw new Error('Not a Web3 Secret Storage v3 keystore (expected {"version":3,"crypto":{...}}).');
  }

  const password = input.password ?? serverPassword;
  let privateKey: Hex;
  try {
    privateKey = Keystore.decrypt(ks, Keystore.toKey(ks, { password })) as Hex;
  } catch (e) {
    throw new Error(
      `Cannot decrypt the supplied keystore: ${(e as Error).message} (wrong password, or a corrupt file). ` +
        "Pass the keystore's own password in `password` if it differs from the server's.",
    );
  }
  const address = privateKeyToAccount(privateKey).address;
  return { address, file: writeKeystore(wallet, privateKey, serverPassword, address, input.label) };
}

/** Import a raw private key (migration path off OPERATOR_PRIVATE_KEY). Never echoed back. */
export function importPrivateKey(
  wallet: WalletConfig,
  password: string,
  privateKey: Hex,
  label?: string,
): { address: Address; file: string } {
  const address = privateKeyToAccount(privateKey).address;
  return { address, file: writeKeystore(wallet, privateKey, password, address, label) };
}

// ---- active-wallet state (survives a restart without rewriting the user's config) ----

type WalletState = { activeKeystore: string; address: Address; updatedAt: string };

export function readState(wallet: WalletConfig): WalletState | undefined {
  const path = statePath(wallet);
  if (!existsSync(path)) return undefined;
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as WalletState;
    return s?.activeKeystore ? s : undefined;
  } catch {
    return undefined; // a corrupt state file must not brick startup — fall through to config/env
  }
}

export function writeState(wallet: WalletConfig, file: string, address: Address): void {
  writeFileSync(
    statePath(wallet),
    `${JSON.stringify({ activeKeystore: file, address, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

/**
 * Which keystore should be active: persisted state → wallet.active → the only file in the dir.
 * Undefined means "no keystore to use" (the caller falls back to OPERATOR_PRIVATE_KEY).
 */
export function pickActiveFile(wallet: WalletConfig): string | undefined {
  const dir = walletDir(wallet);
  const present = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  if (present.length === 0) return undefined;

  const state = readState(wallet);
  if (state && present.includes(state.activeKeystore)) return state.activeKeystore;
  if (wallet.active) {
    if (!present.includes(wallet.active)) {
      throw new Error(`wallet.active "${wallet.active}" is not in ${dir}. Present: ${present.join(", ") || "(none)"}`);
    }
    return wallet.active;
  }
  if (present.length === 1) return present[0];
  throw new Error(
    `${present.length} keystores in ${dir} and no active one selected. Set "active" in the wallet config ` +
      `or call use_wallet. Present: ${present.join(", ")}`,
  );
}

// ---- gas balance ----

export type WalletBalance = {
  wei: bigint;
  eth: string;
  symbol: string;
  gasPrice: bigint;
  /** How many ~400k-gas operations the balance covers at the current gas price (0 ⇒ top up). */
  estimatedOps: number;
};

export async function nativeBalance(
  publicClient: PublicClient,
  address: Address,
  symbol = "ETH",
): Promise<WalletBalance> {
  const [wei, gasPrice] = await Promise.all([
    publicClient.getBalance({ address }),
    publicClient.getGasPrice().catch(() => 0n),
  ]);
  const perOp = gasPrice * OPS_GAS_ESTIMATE;
  return {
    wei,
    eth: formatEther(wei),
    symbol,
    gasPrice,
    estimatedOps: perOp > 0n ? Number(wei / perOp) : 0,
  };
}

/** The wallet config, or a clear error explaining that only the env key is in play. */
export function requireWalletConfig(cfg: McpConfig): WalletConfig {
  if (!cfg.wallet) {
    throw new Error(
      'No "wallet" section in mcp.config.json — this server runs on the legacy OPERATOR_PRIVATE_KEY env key, ' +
        "which cannot be switched at runtime. Add a wallet section (see mcp/README.md) to manage keystores.",
    );
  }
  return cfg.wallet;
}
