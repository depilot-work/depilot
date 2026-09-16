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

export class Cushion<T extends object> {
  private readonly mem = new Map<string, T>();
  private readonly loaded = new Set<string>();

  constructor(private readonly dir: string | undefined = DIR) {}

  /** The last good value for `key`, from memory or — once per process per key — from disk. */
  async get(key: string): Promise<T | undefined> {
    const hit = this.mem.get(key);
    if (hit) return hit;
    if (!this.dir || this.loaded.has(key)) return undefined;
    this.loaded.add(key);
    try {
      const raw = await readFile(fileFor(this.dir, key), "utf8");
      const value = JSON.parse(raw) as T;
      this.mem.set(key, value);
      // Visible in the durable log, so a snapshot served across a deploy can be told from one
      // rebuilt after it — the check task_115 asks for.
      logHealthLine(JSON.stringify({ evt: "cushion.restored", t: Date.now(), key, version: process.env.APP_COMMIT || "dev" }));
      return value;
    } catch {
      return undefined; // no file yet, or unreadable: the cushion is simply empty
    }
  }

  /** Remember a good value. Memory now, disk when it gets there. */
  set(key: string, value: T): void {
    this.mem.set(key, value);
    this.loaded.add(key); // whatever the file says, memory is newer
    if (!this.dir) return;
    const dir = this.dir;
    const file = fileFor(dir, key);
    const tmp = `${file}.${process.pid}.tmp`;
    mkdir(dir, { recursive: true })
      .then(() => writeFile(tmp, JSON.stringify(value)))
      .then(() => rename(tmp, file))
      .catch(() => {});
  }
}
