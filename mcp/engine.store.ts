import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { FileLock, type LockOptions } from "./engine.lock.js";
import { readJson, readJsonl, writeFileAtomic } from "./engine.fs.js";
import type { SendGuard } from "./write.js";
import { defaultStateDir } from "./engine.fs.js";
import { expandHome, type McpConfig } from "./config.js";

// The engine's memory on disk (task_200), shared by every process that signs with the operator key:
// the MCP server and the `run` executor. Before this, every limit lived in a process — PolicyGuard's
// ops/hour window reset with each timer run, the task_193 bot kept a state file nobody else read, and
// two processes could send at once.
//
//   state.json      budget windows, cooldowns, the circuit breaker, the last nonce, the journal seq
//   journal.jsonl   append-only events, one JSON per line, `seq` strictly increasing — what get_journal
//                   pages through and what a session tails with Monitor; rotated to
//                   journal.<first>-<last>.jsonl past `maxJournalBytes`
//   ticks/<chainId>-<poolId>.jsonl   pool tick samples for the volatility estimate, 8 days kept
//   send.lock       see engine.lock.ts
//
// Every mutation of state.json and the journal happens under the lock, so `seq` cannot repeat and a
// budget cannot be spent twice. Reads take no lock: whole-file writes are atomic renames.

const DAY = 86_400_000;
export const TICKS_KEEP_MS = 8 * DAY;

export type JournalKind =
  /** A candidate the engine decided on (taken, held, or refused at proposal). */
  | "decision"
  /** A transaction went to the node. */
  | "sent"
  /** A send or a proposal failed. */
  | "failed"
  /** A rule handed the decision to a brain (the `judge` signal mode). */
  | "judge"
  /** Something a human should see that is not a send. */
  | "notify"
  /** One pass of the executor finished. */
  | "run";

export type JournalEvent = {
  seq: number;
  t: number;
  kind: JournalKind;
  /** Which process wrote it: the executor (`run`) or the MCP server (`mcp`). */
  source: string;
  chainId?: number;
  manager?: string;
  salt?: string;
  /** The pool a pool-level signal is about (`oracle_stale`). */
  pool?: string;
  action?: string;
  mode?: "propose" | "live";
  reason?: string;
  tx?: string;
  error?: string;
  candidateId?: string;
  data?: Record<string, unknown>;
};

export type ManagerRec = {
  /** Sends on this manager (ms), for the per-manager daily budget. */
  ops: number[];
  failures: number;
  frozen?: { at: number; reason: string };
  movedAt?: number;
  /** Last time a brain looked at this manager (the heartbeat signal). */
  judgedAt?: number;
};

export type PositionRec = {
  outSince?: number;
  recenters: number[];
  reinvestAt?: number;
  allocatedAt?: number;
  movedAt?: number;
};

export type EngineState = {
  version: 1;
  journalSeq: number;
  /** chainId → send times (ms) inside the last hour: PolicyGuard's maxOpsPerHour, across processes. */
  policyOps: Record<string, number[]>;
  /** `${chainId}:${address}` → the last nonce this key used. */
  nonces: Record<string, number>;
  managers: Record<string, ManagerRec>;
  positions: Record<string, PositionRec>;
  /** chainId → USD of gas spent (ms, usd), the per-chain daily budget. */
  gas: Record<string, { t: number; usd: number }[]>;
  /** Last pass of the executor (ms). */
  heartbeat?: number;
  lastSummaryDay?: string;
  /** Note key → when it last went out (repeating notes are throttled). */
  noted: Record<string, number>;
  /** Repeating journal event key → what was last written and when (task_215: the journal keeps changes). */
  journaled: Record<string, { sig: string; t: number; reason: string }>;
};

export const emptyEngineState = (): EngineState => ({
  version: 1,
  journalSeq: 0,
  policyOps: {},
  nonces: {},
  managers: {},
  positions: {},
  gas: {},
  noted: {},
  journaled: {},
});

export const managerKey = (chainId: number, manager: string) => `${chainId}:${manager.toLowerCase()}`;
export const positionKey = (chainId: number, manager: string, salt: string) => `${managerKey(chainId, manager)}:${salt.toLowerCase()}`;

export type StoreOptions = {
  /** Who writes journal events through this store: "run" or "mcp". */
  source: string;
  lock?: LockOptions;
  maxJournalBytes?: number;
  keepArchives?: number;
  now?: () => number;
};

export class EngineStore {
  readonly lock: FileLock;
  readonly source: string;
  private readonly maxJournalBytes: number;
  private readonly keepArchives: number;
  private readonly now: () => number;

  constructor(
    readonly dir: string,
    opts: StoreOptions,
  ) {
    this.source = opts.source;
    this.lock = new FileLock(join(dir, "send.lock"), opts.lock);
    this.maxJournalBytes = opts.maxJournalBytes ?? 1 << 20;
    this.keepArchives = opts.keepArchives ?? 5;
    this.now = opts.now ?? Date.now;
  }

  get statePath() {
    return join(this.dir, "state.json");
  }
  get journalPath() {
    return join(this.dir, "journal.jsonl");
  }

  /** The state as last written. No lock: a snapshot for reading, never for read-modify-write. */
  read(): EngineState {
    const s = readJson<EngineState>(this.statePath);
    if (!s || s.version !== 1) return emptyEngineState();
    return { ...emptyEngineState(), ...s };
  }

  /** Read-modify-write under the lock. `fn` may mutate the state it is given. */
  update<T>(fn: (s: EngineState) => T): Promise<T> {
    return this.lock.run("state", () => this.updateHeld(fn));
  }

  /** Same, for a caller already inside `lock.run`. */
  updateHeld<T>(fn: (s: EngineState) => T): T {
    if (!this.lock.inside) throw new Error("EngineStore.updateHeld outside the lock");
    const s = this.read();
    const out = fn(s);
    writeFileAtomic(this.statePath, JSON.stringify(s, null, 1));
    return out;
  }

  // ---- journal ----

  /** Append events; returns them with their `seq`. */
  append(events: Omit<JournalEvent, "seq" | "t" | "source">[]): Promise<JournalEvent[]> {
    return this.lock.run("journal", () => this.appendHeld(events));
  }

  appendHeld(events: Omit<JournalEvent, "seq" | "t" | "source">[]): JournalEvent[] {
    if (!events.length) return [];
    return this.updateHeld((s) => {
      const t = this.now();
      const out = events.map((e) => ({ seq: ++s.journalSeq, t, source: this.source, ...e }) as JournalEvent);
      this.rotateIfLarge();
      appendFileSync(this.journalPath, out.map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
      return out;
    });
  }

  /** Archived journals, oldest first, with the seq range in their name. */
  private archives(): { file: string; first: number; last: number }[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .map((f) => f.match(/^journal\.(\d+)-(\d+)\.jsonl$/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => ({ file: join(this.dir, m[0]), first: Number(m[1]), last: Number(m[2]) }))
      .sort((a, b) => a.first - b.first);
  }

  private rotateIfLarge() {
    let size = 0;
    try {
      size = statSync(this.journalPath).size;
    } catch {
      return;
    }
    if (size < this.maxJournalBytes) return;
    const lines = readJsonl<JournalEvent>(this.journalPath);
    if (!lines.length) return;
    try {
      renameSync(this.journalPath, join(this.dir, `journal.${lines[0].seq}-${lines[lines.length - 1].seq}.jsonl`));
    } catch {
      return; // Windows: a reader holds it; try again on the next append
    }
    const all = this.archives();
    for (const old of all.slice(0, Math.max(0, all.length - this.keepArchives))) {
      try {
        unlinkSync(old.file);
      } catch {
        /* next time */
      }
    }
  }

  /**
   * Events with `seq > after`, oldest first, at most `limit`. `next` is the cursor for the following
   * page. Events rotated away past `keepArchives` are gone: `gap` says the cursor fell behind them.
   */
  journal(after = 0, limit = 100): { events: JournalEvent[]; next: number; gap: boolean } {
    const files = [...this.archives().filter((a) => a.last > after).map((a) => a.file), this.journalPath];
    const events: JournalEvent[] = [];
    for (const f of files) {
      for (const e of readJsonl<JournalEvent>(f)) {
        if (e.seq > after) events.push(e);
      }
      if (events.length >= limit) break;
    }
    events.sort((a, b) => a.seq - b.seq);
    const page = events.slice(0, limit);
    const gap = after > 0 && page.length > 0 && page[0].seq > after + 1;
    return { events: page, next: page.length ? page[page.length - 1].seq : after, gap };
  }

  // ---- policy window (PolicyGuard) ----

  /**
   * PolicyGuard's ops/hour window for one chain, kept in state.json. Called by the Writer under the
   * send lock, so the check and the record that follows it see the same list.
   */
  opWindow(chainId: number) {
    const key = String(chainId);
    return {
      count: (since: number) => (this.read().policyOps[key] ?? []).filter((t) => t >= since).length,
      record: (t: number) => {
        const write = () =>
          this.updateHeld((s) => {
            s.policyOps[key] = [...(s.policyOps[key] ?? []).filter((x) => t - x < 3_600_000), t];
          });
        if (this.lock.inside) write();
        else void this.lock.run("policy", write);
      },
    };
  }

  // ---- nonce ----

  /** The nonce to sign with: past both the node's pending count and anything this key sent before. */
  nextNonce(chainId: number, address: string, pending: number): number {
    const last = this.read().nonces[`${chainId}:${address.toLowerCase()}`];
    return last === undefined ? pending : Math.max(pending, last + 1);
  }

  recordNonce(chainId: number, address: string, nonce: number) {
    this.updateHeld((s) => {
      const k = `${chainId}:${address.toLowerCase()}`;
      s.nonces[k] = Math.max(s.nonces[k] ?? -1, nonce);
    });
  }

  /** The Writer's side of this store: the send lock, the nonce, and a `sent` journal event. */
  sendGuard(): SendGuard {
    return {
      run: (purpose, fn) => this.lock.run(purpose, fn),
      verify: () => this.lock.verify(),
      nextNonce: (chainId, address, pending) => this.nextNonce(chainId, address, pending),
      sent: ({ chainId, address, nonce, manager, op, hash }) => {
        this.recordNonce(chainId, address, nonce);
        this.appendHeld([{ kind: "sent", chainId, manager, action: op, tx: hash }]);
      },
    };
  }

  // ---- tick samples ----

  private ticksPath(chainId: number, poolId: string) {
    return join(this.dir, "ticks", `${chainId}-${poolId.toLowerCase()}.jsonl`);
  }

  /** Append one sample; drop samples older than eight days once the oldest one is. */
  recordTick(chainId: number, poolId: string, tick: number, t = this.now()) {
    const path = this.ticksPath(chainId, poolId);
    const all = readJsonl<{ t: number; tick: number }>(path);
    if (all.length && t - all[0].t > TICKS_KEEP_MS) {
      const kept = [...all.filter((s) => t - s.t <= TICKS_KEEP_MS), { t, tick }];
      writeFileAtomic(path, kept.map((s) => JSON.stringify(s)).join("\n") + "\n");
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify({ t, tick }) + "\n", { mode: 0o600 });
  }

  ticks(chainId: number, poolId: string, since = 0): { t: number; tick: number }[] {
    return readJsonl<{ t: number; tick: number }>(this.ticksPath(chainId, poolId)).filter((s) => s.t >= since);
  }
}

/** The store a process should use for this config, or none when the config turns the engine off. */
export function openEngineStore(cfg: Pick<McpConfig, "engine">, source: string): EngineStore | undefined {
  if (cfg.engine && !cfg.engine.enabled) return undefined;
  return new EngineStore(expandHome(cfg.engine?.stateDir ?? defaultStateDir()), { source });
}
