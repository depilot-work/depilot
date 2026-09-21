import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logHealthLine } from "./healthLog";

// The last good answer per key, kept where a deploy cannot erase it.
//
// /api/pools kept its "last non-empty snapshot" in a module-level Map, and said so: "per-process
// and lost on restart: a cushion, not a guarantee". On 2026-09-08 the deploy of #306 recreated the
// container at 14:03:55, The Graph's gateway was down at the time, and from 14:05:26 for 35 minutes
// /api/pools/8453 answered 200 with an empty list — the one moment the cushion existed for was the
// one moment it was empty (task_115). The same Map protected /api/prices since task_078.
//
// So the cushion is two-tier: memory first, and under it a JSON file per key in SNAPSHOT_DIR, the
// same bind-mounted directory the durable NDJSON sinks live in (task_063). A process that starts
// cold reads the file on its first miss. Writes are atomic (tmp + rename) and fire-and-forget: the
// contract of every sink in logs/ — diagnostics must not fail the request they are protecting.
// Without SNAPSHOT_DIR the cushion is what it was before: memory only.

const DIR = process.env.SNAPSHOT_DIR;

/** Whether snapshots outlive the process. `/api/health` reports it. */
export const cushionDurable = !!DIR;

const fileFor = (dir: string, key: string) => join(dir, `${key.replace(/[^A-Za-z0-9_-]+/g, "-")}.json`);

/** The write stamp both payloads carry; a value without one is written every time, as before. */
const stampOf = (value: object): number | undefined => {
  const t = (value as { updatedAt?: unknown }).updatedAt;
  return typeof t === "number" ? t : undefined;
};

export class Cushion<T extends object> {
  private readonly mem = new Map<string, T>();
  // The disk read per key, kept as a PROMISE and not as a "done" flag. The first version kept a
  // Set and added the key before awaiting readFile, so the second of two concurrent cold reads saw
  // "already loaded" and answered undefined — the very deploy-time moment task_115 protects, in its
  // last millisecond: the health probe and the synthetic checker arrive on the same key together,
  // both fall through the same upstream timeouts, and the second one got `source: "empty"` with a
  // 60 s max-age while the snapshot file lay right there (task_123). Everyone who arrives while the
  // read is in flight now awaits the same promise.
  private readonly reads = new Map<string, Promise<T | undefined>>();
  // The `updatedAt` of the value last handed to disk, so a cache HIT does not rewrite an identical
  // snapshot. Before this every request wrote mkdir + writeFile + rename — 48 times per 4 h per
  // chain from the synthetic checker alone — and every writer of one key shared `${file}.${pid}.tmp`.
  private readonly written = new Map<string, number>();

  constructor(private readonly dir: string | undefined = DIR) {}

  /** The last good value for `key`, from memory or — once per process per key — from disk. */
  get(key: string): Promise<T | undefined> {
    const hit = this.mem.get(key);
    if (hit) return Promise.resolve(hit);
    if (!this.dir) return Promise.resolve(undefined);
    let read = this.reads.get(key);
    if (!read) {
      read = this.restore(this.dir, key);
      this.reads.set(key, read);
    }
    return read;
  }

  private async restore(dir: string, key: string): Promise<T | undefined> {
    try {
      const raw = await readFile(fileFor(dir, key), "utf8");
      const value = JSON.parse(raw) as T;
      // Memory may have been set while the file was being read; what `set` put there is newer.
      if (!this.mem.has(key)) this.mem.set(key, value);
      // Visible in the durable log, so a snapshot served across a deploy can be told from one
      // rebuilt after it — the check task_115 asks for.
      logHealthLine(JSON.stringify({ evt: "cushion.restored", t: Date.now(), key, version: process.env.APP_COMMIT || "dev" }));
      return this.mem.get(key);
    } catch {
      return undefined; // no file yet, or unreadable: the cushion is simply empty
    }
  }

  /** Remember a good value. Memory now, disk when it gets there — and only when it is new. */
  set(key: string, value: T): void {
    this.mem.set(key, value);
    this.reads.set(key, Promise.resolve(value)); // whatever the file says, memory is newer
    if (!this.dir) return;
    const stamp = stampOf(value);
    if (stamp !== undefined && this.written.get(key) === stamp) return;
    if (stamp !== undefined) this.written.set(key, stamp);
    const dir = this.dir;
    const file = fileFor(dir, key);
    // Unique per write, not per process: two writers of one key in one process must not truncate
    // each other's half-written tmp between its writeFile and its rename.
    const tmp = `${file}.${randomUUID()}.tmp`;
    mkdir(dir, { recursive: true })
      .then(() => writeFile(tmp, JSON.stringify(value)))
      .then(() => rename(tmp, file))
      .catch(() => {});
  }
}
