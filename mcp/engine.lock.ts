import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

// One operator key, two processes that may sign with it at the same time: the MCP server (a session
// calling execute_*) and the `run` executor started by a timer (task_200). Inside one process the
// Writer already serializes sends per chain; across processes nothing did, and two sends at once means
// two transactions on one nonce and a shared daily budget spent twice.
//
// This is a lock file created with O_CREAT|O_EXCL ('wx'), atomic on every filesystem we target,
// Windows included. The holder writes who it is (a random token, pid, host) and touches the file every
// few seconds. Another process may take the lock over when the holder is provably gone — same host and
// its pid no longer exists — or when the file has not been touched for `staleMs` (a frozen or remote
// holder). A holder re-reads the file for its own token right before it signs (`verify`), so a
// takeover it slept through stops the send instead of racing it.
//
// stack-advisor 2026-10-25: rejected proper-lockfile (unmaintained since 2021, mtime only, throws on a
// "compromised" lock — which a synchronous scrypt unlock inside the holder would trigger) and a mkdir
// lock (no atomic place for the owner's details). Unlock the keystore BEFORE taking this lock.

export class LockBusy extends Error {
  constructor(
    readonly holder: LockInfo | undefined,
    waitedMs: number,
  ) {
    super(
      `Another process is sending with this operator key${holder ? ` (pid ${holder.pid} on ${holder.host}, ${holder.purpose}, since ${new Date(holder.at).toISOString()})` : ""}; waited ${Math.round(waitedMs / 1000)} s. Try again shortly.`,
    );
    this.name = "LockBusy";
  }
}

export type LockInfo = { token: string; pid: number; host: string; purpose: string; at: number };

export type LockOptions = {
  /** Total time to wait for a busy lock before LockBusy. */
  waitMs?: number;
  /** A lock file untouched this long is abandoned, whoever holds it. */
  staleMs?: number;
  heartbeatMs?: number;
  /** Injected for tests: is this pid alive on this host? */
  alive?: (pid: number) => boolean;
};

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists, it is just not ours to signal.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class FileLock {
  private readonly als = new AsyncLocalStorage<FileLock>();
  /** In-process queue: concurrent tool calls in one server wait here, not on the file. */
  private queue: Promise<unknown> = Promise.resolve();
  private held?: { info: LockInfo; timer: ReturnType<typeof setInterval> };
  private readonly waitMs: number;
  private readonly staleMs: number;
  private readonly heartbeatMs: number;
  private readonly alive: (pid: number) => boolean;

  constructor(
    readonly path: string,
    opts: LockOptions = {},
  ) {
    this.waitMs = opts.waitMs ?? 30_000;
    this.staleMs = opts.staleMs ?? 60_000;
    this.heartbeatMs = opts.heartbeatMs ?? 5_000;
    this.alive = opts.alive ?? pidAlive;
  }

  /** Who holds the lock file now, if anyone. */
  holder(): LockInfo | undefined {
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as LockInfo;
    } catch {
      return undefined;
    }
  }

  /** True inside `run` of this lock (re-entrant calls run straight through). */
  get inside(): boolean {
    return this.als.getStore() === this;
  }

  /**
   * Run `fn` holding the lock. Re-entrant within the same async call chain; other callers in this
   * process queue; other processes wait up to `waitMs`, then LockBusy.
   */
  run<T>(purpose: string, fn: () => Promise<T> | T): Promise<T> {
    if (this.inside) return Promise.resolve().then(fn);
    const task = async () => {
      await this.acquire(purpose);
      try {
        return await this.als.run(this, async () => fn());
      } finally {
        this.release();
      }
    };
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Throws unless this process still holds the lock — called right before a transaction is signed. */
  verify() {
    const now = this.holder();
    if (!this.held || now?.token !== this.held.info.token) {
      throw new Error("The send lock was taken over by another process while this one held it; nothing was sent.");
    }
  }

  private tryCreate(info: LockInfo): boolean {
    mkdirSync(dirname(this.path), { recursive: true });
    let fd: number;
    try {
      fd = openSync(this.path, "wx", 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
    try {
      writeSync(fd, JSON.stringify(info));
    } finally {
      closeSync(fd);
    }
    return true;
  }

  /** Remove the lock file if its holder is gone. Rename first, so two processes cannot both break it. */
  private breakIfStale(): boolean {
    let mtime: number;
    try {
      mtime = statSync(this.path).mtimeMs;
    } catch {
      return true; // gone already
    }
    const h = this.holder();
    const dead = h !== undefined && h.host === hostname() && h.pid !== process.pid && !this.alive(h.pid);
    // A file we cannot parse is a holder that died mid-write: judge it by age only.
    const old = Date.now() - mtime > this.staleMs;
    if (!dead && !old) return false;
    const aside = `${this.path}.stale-${process.pid}-${Date.now()}`;
    try {
      renameSync(this.path, aside);
      unlinkSync(aside);
    } catch {
      /* someone else broke it first */
    }
    return true;
  }

  private async acquire(purpose: string) {
    const info: LockInfo = { token: randomUUID(), pid: process.pid, host: hostname(), purpose, at: Date.now() };
    const start = Date.now();
    for (let attempt = 0; ; attempt++) {
      if (this.tryCreate(info)) break;
      if (this.breakIfStale()) continue;
      const waited = Date.now() - start;
      if (waited >= this.waitMs) throw new LockBusy(this.holder(), waited);
      await new Promise((r) => setTimeout(r, Math.min(1_000, 50 * 2 ** Math.min(attempt, 5)) + Math.random() * 50));
    }
    const timer = setInterval(() => {
      try {
        const t = new Date();
        utimesSync(this.path, t, t);
      } catch {
        /* verify() will notice */
      }
    }, this.heartbeatMs);
    timer.unref();
    this.held = { info, timer };
  }

  private release() {
    if (!this.held) return;
    clearInterval(this.held.timer);
    const mine = this.holder()?.token === this.held.info.token;
    this.held = undefined;
    if (mine) {
      try {
        unlinkSync(this.path);
      } catch {
        /* already gone */
      }
    }
  }
}
