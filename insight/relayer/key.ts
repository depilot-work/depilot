import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync, constants } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Hex } from "viem";

/**
 * The relayer's hot key (task_249, stage 2). Generated on this host at first start and never anywhere
 * else: not in env, not in the image, not in CI, not in a log (only its address is printed).
 *
 * Written once and never overwritten: a fresh key goes to a temporary file opened O_EXCL with mode 0600,
 * is fsynced, then hard-linked to its name — link(2) fails with EEXIST when the name is taken, so two
 * processes starting at once cannot both create one, and a crash leaves either no key or a whole one.
 * The directory is fsynced after the link so the name itself survives a power cut.
 *
 * No encryption (a passphrase on the same host protects nothing) and no backup: losing the volume loses
 * the balance AND changes the address the site publishes — hence the warning in docker-compose.yaml and
 * DEPLOY.md against `down -v` / `volume prune`.
 */

const KEY_RE = /^0x[0-9a-fA-F]{64}$/;

export type LoadedKey = { account: PrivateKeyAccount; created: boolean; file: string };

function fsyncDir(dir: string) {
  try {
    const fd = openSync(dir, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some filesystems refuse a directory fsync; the link is already durable on the common ones.
  }
}

/** Write `pk` to `file` only if `file` does not exist yet. False when it already did (nothing written). */
export function writeKeyExclusive(file: string, pk: Hex): boolean {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeSync(fd, `${pk}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    unlinkSync(tmp);
    fsyncDir(dir);
  }
}

export function readKey(file: string): PrivateKeyAccount {
  const st = statSync(file);
  if ((st.mode & 0o077) !== 0) throw new Error(`${file}: mode ${(st.mode & 0o777).toString(8)} — the key must be 0600, refusing to use it`);
  const pk = readFileSync(file, "utf8").trim();
  if (!KEY_RE.test(pk)) throw new Error(`${file}: not a private key`);
  return privateKeyToAccount(pk as Hex);
}

/** The key at `file`, created on first start. An existing file is never replaced. */
export function loadOrCreateKey(file: string, gen: () => Hex = generatePrivateKey): LoadedKey {
  if (existsSync(file)) return { account: readKey(file), created: false, file };
  const created = writeKeyExclusive(file, gen());
  return { account: readKey(file), created, file };
}

/**
 * Rotation, step 1: the next key, next to the current one. Re-running a rotation that stopped half way
 * reuses the same next key — funds may already have gone to it.
 */
export function nextKey(file: string, gen: () => Hex = generatePrivateKey): PrivateKeyAccount {
  const next = join(dirname(file), "relayer.next.key");
  if (!existsSync(next)) writeKeyExclusive(next, gen());
  return readKey(next);
}

/**
 * Rotation, last step: the current key becomes `retired-<time>-<address>.key` (kept, in case something is
 * found on it later), the next key takes the name. Both are renames inside one directory.
 */
export function promoteNextKey(file: string, now = Date.now()): { retired: string; account: PrivateKeyAccount } {
  const dir = dirname(file);
  const next = join(dir, "relayer.next.key");
  const old = readKey(file);
  const retired = join(dir, `retired-${new Date(now).toISOString().replace(/[:.]/g, "-")}-${old.address}.key`);
  renameSync(file, retired);
  renameSync(next, file);
  fsyncDir(dir);
  return { retired, account: readKey(file) };
}
