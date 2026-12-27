import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import * as Keystore from "ox/Keystore";
import { generatePrivateKey, nonceManager, privateKeyToAccount } from "viem/accounts";
import { formatEther, getAddress, type Account, type Address, type Hex, type PublicClient } from "viem";
import { resolveUserPath, xdgConfigDir, type McpConfig, type WalletConfig } from "./config.js";
import { readSecret } from "./secrets.js";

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

// Every keystore this server creates carries this prefix. The default directory may be Foundry's
// shared `~/.foundry/keystores`, which also holds wallets that have nothing to do with LP operating —
// the prefix is what separates "ours" from "the user's other keys", so we never silently activate one.
const MANAGED_PREFIX = "envelop-mcp-lp-";

export type WalletSource = { kind: "keystore"; file: string } | { kind: "env" };

export function describeSource(source: WalletSource): string {
  return source.kind === "env" ? "env:OPERATOR_PRIVATE_KEY" : `keystore:${source.file}`;
}

// ---- paths ----

/** The wallet config with defaults applied (a missing `wallet` section is fine). */
export function walletConfig(cfg: McpConfig): WalletConfig {
  return cfg.wallet ?? { scrypt: { n: 262_144 } };
}

/**
 * Where keystores live: the configured dir, else Foundry's shared keystore dir when Foundry is
 * installed (so `cast wallet ls` and this server see the same wallets), else our own XDG dir.
 */
export function walletDir(cfg: McpConfig): string {
  const configured = walletConfig(cfg).dir;
  if (configured) return resolveUserPath(cfg, configured);
  return defaultWalletDir();
}

export function defaultWalletDir(): string {
  const foundry = join(homedir(), ".foundry");
  return existsSync(foundry) ? join(foundry, "keystores") : join(xdgConfigDir(), "keystore");
}

// Lives INSIDE the keystore dir (so two configs pointing at different dirs keep separate state) and is
// deliberately not a keystore-shaped file — listWallets() skips anything that doesn't parse as v3.
function statePath(dir: string): string {
  return join(dir, "envelop-mcp-lp.active");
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
export function resolvePassword(cfg: McpConfig): { password: string; warning?: string } {
  const wallet = walletConfig(cfg);
  const fromEnv = process.env.OPERATOR_KEYSTORE_PASSWORD;
  if (fromEnv) return { password: fromEnv };

  if (wallet.passwordStore === "os") {
    const file = pickActiveFile(cfg);
    const stored = file ? readSecret(basename(file), { dir: walletDir(cfg) }) : undefined;
    if (stored !== undefined) return { password: stored };
    if (!wallet.passwordFile) {
      throw new Error(
        `wallet.passwordStore is "os" but no password is stored for ${file ? basename(file) : "the active keystore"} — run \`depilot-operator autopilot password\` to store it.`,
      );
    }
  }

  if (wallet.passwordFile) {
    const path = resolveUserPath(cfg, wallet.passwordFile);
    const password = readFileSync(path, "utf8").replace(/\r?\n$/, "");
    if (!password) throw new Error(`wallet.passwordFile ${path} is empty.`);
    return { password };
  }

  if (wallet.password === "") {
    return {
      password: "",
      warning:
        "keystore password is EMPTY by configuration — the key is recoverable by anyone who can read " +
        `${walletDir(cfg)}, so the file mode (0600) is the only protection. Set a password via ` +
        "OPERATOR_KEYSTORE_PASSWORD / wallet.passwordFile to fix that.",
    };
  }

  if (wallet.password) {
    return {
      password: wallet.password,
      warning:
        'using the inline "password" from the config — it sits on disk beside the keystore, so file ' +
        "permissions are the only protection left. chmod 600 the config, or move the password to the " +
        "OPERATOR_KEYSTORE_PASSWORD env var / wallet.passwordFile.",
    };
  }

  throw new Error(
    'No keystore password. Set OPERATOR_KEYSTORE_PASSWORD, or wallet.passwordFile, or wallet.password in the config ("" is allowed and means no password).',
  );
}

// ---- keystore files ----

// A keystore file as it lands on disk: the v3 object plus the conventional lowercase `address` field.
// ox's encrypt() omits `address`; we write it so `cast wallet` / geth / other wallets can read our
// files, and so list_wallets can show addresses WITHOUT decrypting anything.
type KeystoreFile = Keystore.Keystore & { address?: string };

function parseKeystore(path: string): KeystoreFile | null {
  try {
    if (!statSync(path).isFile()) return null;
    const ks = JSON.parse(readFileSync(path, "utf8")) as KeystoreFile;
    if (!ks || typeof ks !== "object" || ks.version !== 3 || !ks.crypto?.ciphertext) return null;
    return ks;
  } catch {
    return null; // not JSON, not a keystore, unreadable — simply not ours to list
  }
}

function readKeystore(path: string): KeystoreFile {
  const ks = parseKeystore(path);
  if (!ks) {
    throw new Error(`${path} is not a readable Web3 Secret Storage v3 keystore (expected {"version":3,"crypto":{…}}).`);
  }
  return ks;
}

function addressOf(ks: KeystoreFile): Address | null {
  const raw = ks.address;
  if (!raw) return null;
  try {
    return getAddress(raw.startsWith("0x") ? raw : `0x${raw}`);
  } catch {
    return null;
  }
}

export type WalletListEntry = {
  file: string;
  address: Address | null;
  /** Created by this server (name prefix). Foreign keys in a shared dir are listed but never auto-used. */
  managed: boolean;
  active: boolean;
};

/**
 * Every keystore in the wallet dir. Foundry names its files by label with no extension, so files are
 * detected by CONTENT, not by a `.json` suffix. Nothing is decrypted — addresses come from the file's
 * own `address` field.
 */
export function listWallets(cfg: McpConfig, activeFile?: string): WalletListEntry[] {
  const dir = walletDir(cfg);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .map((file) => ({ file, ks: parseKeystore(join(dir, file)) }))
    .filter((e): e is { file: string; ks: KeystoreFile } => e.ks !== null)
    .map(({ file, ks }) => ({
      file,
      address: addressOf(ks),
      managed: file.startsWith(MANAGED_PREFIX),
      active: file === activeFile,
    }));
}

/** Decrypt a keystore into a viem account. The private key never leaves this call chain. */
export function unlockFile(cfg: McpConfig, file: string, password: string): Account {
  const path = join(walletDir(cfg), file);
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

  const claimed = addressOf(ks);
  if (claimed && claimed !== account.address) {
    throw new Error(`${file} claims address ${claimed} but decrypts to ${account.address} — refusing to use it.`);
  }
  return account;
}

function fileNameFor(address: Address, label?: string): string {
  const slug = label?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
  return `${MANAGED_PREFIX}${slug ? `${slug}-` : ""}${address.toLowerCase()}.json`;
}

/** Encrypt a private key into the wallet dir under the server's password. Returns the file name. */
function writeKeystore(cfg: McpConfig, privateKey: Hex, password: string, address: Address, label?: string): string {
  const dir = walletDir(cfg);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const [key, opts] = Keystore.scrypt({ password, n: walletConfig(cfg).scrypt.n, r: SCRYPT_R, p: SCRYPT_P });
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
export function generateWallet(cfg: McpConfig, password: string, label?: string): { address: Address; file: string } {
  const privateKey = generatePrivateKey();
  const address = privateKeyToAccount(privateKey).address;
  return { address, file: writeKeystore(cfg, privateKey, password, address, label) };
}

/**
 * Import a foreign keystore: decrypt once with ITS password, then re-encrypt under the server's own
 * password so every managed file in the dir opens with one password.
 */
export function importKeystore(
  cfg: McpConfig,
  serverPassword: string,
  input: { keystoreJson?: string; keystorePath?: string; password?: string; label?: string },
): { address: Address; file: string } {
  let raw: string;
  if (input.keystorePath) {
    raw = readFileSync(resolveUserPath(cfg, input.keystorePath), "utf8");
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
    throw new Error('Not a Web3 Secret Storage v3 keystore (expected {"version":3,"crypto":{…}}).');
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
  return { address, file: writeKeystore(cfg, privateKey, serverPassword, address, input.label) };
}

/** Import a raw private key (migration path off OPERATOR_PRIVATE_KEY). Never echoed back. */
export function importPrivateKey(
  cfg: McpConfig,
  password: string,
  privateKey: Hex,
  label?: string,
): { address: Address; file: string } {
  const address = privateKeyToAccount(privateKey).address;
  return { address, file: writeKeystore(cfg, privateKey, password, address, label) };
}

// ---- active-wallet state (survives a restart without rewriting the user's config) ----

type WalletState = { activeKeystore: string; address: Address; updatedAt: string };

export function readState(cfg: McpConfig): WalletState | undefined {
  const path = statePath(walletDir(cfg));
  if (!existsSync(path)) return undefined;
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as WalletState;
    return s?.activeKeystore ? s : undefined;
  } catch {
    return undefined; // a corrupt state file must not brick startup — fall through to config/env
  }
}

export function writeState(cfg: McpConfig, file: string, address: Address): void {
  const dir = walletDir(cfg);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    statePath(dir),
    `${JSON.stringify({ activeKeystore: file, address, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

/**
 * Which keystore should be active: persisted state → wallet.active → the only MANAGED keystore in the
 * dir. Undefined means "nothing to use" (the caller falls back to OPERATOR_PRIVATE_KEY). A shared
 * Foundry dir full of unrelated wallets therefore never gets picked up by accident.
 */
export function pickActiveFile(cfg: McpConfig): string | undefined {
  const entries = listWallets(cfg);
  if (entries.length === 0) return undefined;
  const names = entries.map((e) => e.file);

  const state = readState(cfg);
  if (state && names.includes(state.activeKeystore)) return state.activeKeystore;

  const configured = walletConfig(cfg).active;
  if (configured) {
    if (!names.includes(configured)) {
      throw new Error(`wallet.active "${configured}" is not in ${walletDir(cfg)}. Present: ${names.join(", ")}`);
    }
    return configured;
  }

  const managed = entries.filter((e) => e.managed);
  if (managed.length === 1) return managed[0].file;
  if (managed.length > 1) {
    throw new Error(
      `${managed.length} managed keystores in ${walletDir(cfg)} and none selected. Set "wallet.active" or ` +
        `call use_wallet. Present: ${managed.map((e) => e.file).join(", ")}`,
    );
  }
  return undefined; // only foreign keys here — do not touch them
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

/** Absolute path of a keystore file, for messages that tell the user where to look. */
export function keystorePath(cfg: McpConfig, file: string): string {
  const dir = walletDir(cfg);
  return isAbsolute(file) ? file : resolve(dir, file);
}
