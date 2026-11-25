import { keccak256, type Address, type Hex } from "viem";
import { errText, type RelayerClient, type Receipt } from "./price.js";
import type { CreateTx } from "./sign.js";
import type { InFlight, RelayerState } from "./store.js";

/**
 * One sequential sender per chain (task_249, stage 2) — not viem's nonce manager, which keeps its count
 * in memory and forgets it on restart.
 *
 * Jobs run one at a time. A job takes the `pending` transaction count as its nonce, signs, writes the
 * signed transaction to the state file (`inflight[chainId]`), and only then broadcasts it. Then it waits
 * for a receipt of ANY hash sent for that nonce; past `replaceAfterMs` without one it re-signs the same
 * nonce with fees raised by `bumpPct` (capped at the chain's ceiling) and sends that too. After a restart
 * `recover()` comes first: an in-flight record is watched to its end — receipt, or the nonce taken by
 * something else — before any new nonce is used.
 */

export type SendJob = { quoteId: string; to: Address; data: Hex; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };

export type SendOutcome =
  | { kind: "receipt"; quoteId: string; nonce: number; hash: Hex; receipt: Receipt }
  /** Nothing of ours was mined: never broadcast, refused by the signer, or the nonce went to another transaction. */
  | { kind: "error"; quoteId: string; error: string; nonce?: number }
  /** Still unmined at the watch deadline; stays in flight and is watched again by recover(). */
  | { kind: "pending"; quoteId: string; nonce: number; hash: Hex };

export type WorkerDeps = {
  chainId: number;
  address: Address;
  client: RelayerClient;
  state: () => RelayerState;
  save: () => void;
  /** signCreate bound to the key — the only way this worker gets a signature. */
  sign: (tx: CreateTx) => Promise<Hex>;
  /** Called once per broadcast hash, and once with the final outcome. */
  onSent?: (quoteId: string, nonce: number, hash: Hex) => void;
  onOutcome?: (o: SendOutcome) => void;
  maxFeeCeiling: bigint;
  pollMs?: number;
  replaceAfterMs?: number;
  maxReplacements?: number;
  bumpPct?: bigint;
  /** How long one watch lasts before it hands back `pending`. */
  watchMs?: number;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (s: string) => void;
};

const bump = (v: bigint, pct: bigint) => (v * (100n + pct) + 99n) / 100n;

export class NonceWorker {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly d: WorkerDeps) {}

  private get key() {
    return String(this.d.chainId);
  }
  private now() {
    return (this.d.nowMs ?? Date.now)();
  }
  private sleep(ms: number) {
    return (this.d.sleep ?? ((x: number) => new Promise((r) => setTimeout(r, x))))(ms);
  }
  private log(s: string) {
    (this.d.log ?? console.log)(`[relayer ${this.d.chainId}] ${s}`);
  }

  /** Serialize: the next job starts when the previous one has settled, whatever its result. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  get busy(): boolean {
    return !!this.d.state().inflight[this.key];
  }

  send(job: SendJob): Promise<SendOutcome> {
    return this.enqueue(async () => {
      // A transaction from before a restart (or a watch that timed out) owns the nonce until it resolves.
      const prior = this.d.state().inflight[this.key];
      if (prior) {
        const o = await this.watch(prior);
        if (o.kind === "pending") return this.finish({ kind: "error", quoteId: job.quoteId, error: "an earlier transaction is still pending on this chain; try again shortly" });
        this.finish(o); // the earlier operation's own result
      }
      return this.finish(await this.first(job));
    });
  }

  /**
   * Run `fn` in this chain's queue, after whatever is in flight has resolved (task_273): the cloud
   * executor signs with the same key through mcp's Writer, and its nonce must not race a creation's.
   * Refuses while an earlier transaction is still pending rather than guessing a nonce around it.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const prior = this.d.state().inflight[this.key];
      if (prior) {
        const o = await this.watch(prior);
        if (o.kind === "pending") throw new Error("an earlier relayer transaction is still pending on this chain; the executor waits for the next pass");
        this.finish(o);
      }
      return fn();
    });
  }

  /** Watch whatever is in flight on this chain to its end (or to the watch deadline). */
  recover(): Promise<SendOutcome | undefined> {
    return this.enqueue(async () => {
      const inf = this.d.state().inflight[this.key];
      if (!inf) return undefined;
      this.log(`recovering in-flight nonce ${inf.nonce} for ${inf.quoteId} (${inf.txs.length} tx)`);
      // The last raw transaction may never have reached a node before the crash: send it again, harmlessly.
      const last = inf.txs[inf.txs.length - 1];
      if (last) await this.broadcast(last.raw).catch(() => undefined);
      return this.finish(await this.watch(inf));
    });
  }

  private finish(o: SendOutcome): SendOutcome {
    if (o.kind !== "pending") this.d.onOutcome?.(o);
    return o;
  }

  private async broadcast(raw: Hex): Promise<void> {
    try {
      await this.d.client.sendRawTransaction({ serializedTransaction: raw });
    } catch (e) {
      const m = String((e as Error).message ?? e).toLowerCase();
      if (m.includes("already known") || m.includes("known transaction") || m.includes("already imported")) return;
      throw e;
    }
  }

  private async signAndRecord(job: { quoteId: string; to: Address; data: Hex; gas: bigint }, nonce: number, maxFee: bigint, prio: bigint, inf?: InFlight): Promise<{ raw: Hex; hash: Hex; inf: InFlight }> {
    const raw = await this.d.sign({ chainId: this.d.chainId, to: job.to, data: job.data, value: 0n, gas: job.gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: prio, nonce });
    const hash = keccak256(raw);
    const rec: InFlight = inf ?? { quoteId: job.quoteId, nonce, to: job.to, gas: job.gas.toString(), data: job.data, txs: [] };
    rec.txs.push({ hash, raw, maxFeePerGas: maxFee.toString(), maxPriorityFeePerGas: prio.toString(), sentAt: this.now() });
    this.d.state().inflight[this.key] = rec;
    this.d.save(); // durable before it can exist anywhere else
    return { raw, hash, inf: rec };
  }

  private async first(job: SendJob): Promise<SendOutcome> {
    let nonce: number;
    try {
      nonce = await this.d.client.getTransactionCount({ address: this.d.address, blockTag: "pending" });
    } catch (e) {
      return { kind: "error", quoteId: job.quoteId, error: `nonce could not be read: ${errText(e, 160)}` };
    }
    let rec: { raw: Hex; hash: Hex; inf: InFlight };
    try {
      rec = await this.signAndRecord(job, nonce, job.maxFeePerGas, job.maxPriorityFeePerGas);
    } catch (e) {
      return { kind: "error", quoteId: job.quoteId, nonce, error: `not signed: ${errText(e)}` };
    }
    try {
      await this.broadcast(rec.raw);
    } catch (e) {
      // The node refused it outright: nothing of ours holds the nonce.
      delete this.d.state().inflight[this.key];
      this.d.save();
      return { kind: "error", quoteId: job.quoteId, nonce, error: `broadcast refused: ${errText(e)}` };
    }
    this.d.onSent?.(job.quoteId, nonce, rec.hash);
    this.log(`sent ${rec.hash} nonce ${nonce} for ${job.quoteId}`);
    return this.watch(rec.inf);
  }

  private async watch(inf: InFlight): Promise<SendOutcome> {
    const started = this.now();
    const watchMs = this.d.watchMs ?? 10 * 60_000;
    const pollMs = this.d.pollMs ?? 1_000;
    const replaceAfter = this.d.replaceAfterMs ?? 30_000;
    const maxRepl = this.d.maxReplacements ?? 3;
    const pct = this.d.bumpPct ?? 25n;
    for (;;) {
      for (const t of inf.txs) {
        const r = await this.d.client.getTransactionReceipt({ hash: t.hash }).catch(() => null);
        if (r) {
          delete this.d.state().inflight[this.key];
          this.d.save();
          return { kind: "receipt", quoteId: inf.quoteId, nonce: inf.nonce, hash: t.hash, receipt: r };
        }
      }
      // Our nonce mined, but none of our hashes: something else used it (a hand-sent transaction).
      const mined = await this.d.client.getTransactionCount({ address: this.d.address, blockTag: "latest" }).catch(() => undefined);
      if (mined !== undefined && mined > inf.nonce) {
        // One more look: a receipt can land between the two reads.
        for (const t of inf.txs) {
          const r = await this.d.client.getTransactionReceipt({ hash: t.hash }).catch(() => null);
          if (r) {
            delete this.d.state().inflight[this.key];
            this.d.save();
            return { kind: "receipt", quoteId: inf.quoteId, nonce: inf.nonce, hash: t.hash, receipt: r };
          }
        }
        delete this.d.state().inflight[this.key];
        this.d.save();
        return { kind: "error", quoteId: inf.quoteId, nonce: inf.nonce, error: `nonce ${inf.nonce} was used by a transaction that is not ours` };
      }
      const last = inf.txs[inf.txs.length - 1];
      if (inf.txs.length - 1 < maxRepl && this.now() - last.sentAt >= replaceAfter) {
        const fresh = await this.d.client.estimateFeesPerGas().catch(() => undefined);
        let maxFee = bump(BigInt(last.maxFeePerGas), pct);
        if (fresh && fresh.maxFeePerGas > maxFee) maxFee = fresh.maxFeePerGas;
        if (maxFee > this.d.maxFeeCeiling) maxFee = this.d.maxFeeCeiling;
        let prio = bump(BigInt(last.maxPriorityFeePerGas), pct);
        if (prio > maxFee) prio = maxFee;
        if (maxFee > BigInt(last.maxFeePerGas)) {
          try {
            const rec = await this.signAndRecord({ quoteId: inf.quoteId, to: inf.to, data: inf.data, gas: BigInt(inf.gas) }, inf.nonce, maxFee, prio, inf);
            await this.broadcast(rec.raw).catch((e) => this.log(`replacement ${rec.hash} refused: ${errText(e, 120)}`));
            this.d.onSent?.(inf.quoteId, inf.nonce, rec.hash);
            this.log(`replaced nonce ${inf.nonce} with ${rec.hash} at maxFee ${maxFee}`);
          } catch (e) {
            this.log(`replacement not signed: ${errText(e)}`);
            last.sentAt = this.now(); // do not retry every poll
          }
        } else {
          last.sentAt = this.now(); // at the ceiling: keep waiting
        }
      }
      if (this.now() - started >= watchMs) return { kind: "pending", quoteId: inf.quoteId, nonce: inf.nonce, hash: inf.txs[inf.txs.length - 1].hash };
      await this.sleep(pollMs);
    }
  }
}
