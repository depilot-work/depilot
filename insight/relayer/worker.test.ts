import { describe, expect, it } from "vitest";
import { keccak256, parseTransaction, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createCall, fakeChain } from "./fixtures.js";
import { signCreate } from "./sign.js";
import { emptyState, type RelayerState } from "./store.js";
import { NonceWorker, type SendOutcome, type WorkerDeps } from "./worker.js";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

function setup(over: Partial<WorkerDeps> = {}, chain = fakeChain()) {
  const state: RelayerState = emptyState();
  const saves: string[] = [];
  const outcomes: SendOutcome[] = [];
  let clock = 0;
  const w = new NonceWorker({
    chainId: 42161,
    address: account.address,
    client: chain,
    state: () => state,
    save: () => saves.push(JSON.stringify(state.inflight)),
    sign: async (tx) => (await signCreate(account, tx, { isImplementation: async () => true })).raw,
    onOutcome: (o) => outcomes.push(o),
    maxFeeCeiling: 2_000_000_000n,
    pollMs: 1,
    replaceAfterMs: 10,
    watchMs: 200,
    nowMs: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: () => undefined,
    ...over,
  });
  return { w, state, chain, saves, outcomes };
}

const call = createCall();
const job = (quoteId = "q1") => ({ quoteId, to: call.factory, data: call.data, gas: 1_000_000n, maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1_000_000n });

describe("nonce worker (task_249)", () => {
  it("takes the pending nonce, writes the signed tx to the state BEFORE broadcasting it, clears it on the receipt", async () => {
    const chain = fakeChain();
    let inflightAtSend: unknown;
    const send = chain.sendRawTransaction.bind(chain);
    const s = setup({}, chain);
    chain.sendRawTransaction = async (a) => {
      inflightAtSend = structuredClone(s.state.inflight["42161"]);
      return send(a);
    };
    const o = await s.w.send(job());
    expect(o.kind).toBe("receipt");
    expect(inflightAtSend).toMatchObject({ quoteId: "q1", nonce: 7, txs: [{ hash: keccak256(chain.sent[0]) }] });
    expect(parseTransaction(chain.sent[0]).nonce).toBe(7);
    expect(s.state.inflight["42161"]).toBeUndefined();
    expect(s.outcomes).toHaveLength(1);
  });

  it("runs jobs one after another with consecutive nonces", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.w.send(job("q1")), s.w.send(job("q2"))]);
    expect(a.kind).toBe("receipt");
    expect(b.kind).toBe("receipt");
    expect(s.chain.sent.map((r) => parseTransaction(r).nonce)).toEqual([7, 8]);
  });

  it("replaces a stuck transaction on the SAME nonce with higher fees, and takes whichever lands", async () => {
    const chain = fakeChain();
    let n = 0;
    chain.onSend = () => (++n < 3 ? "pending" : "mine");
    const s = setup({}, chain);
    const o = await s.w.send(job());
    expect(o.kind).toBe("receipt");
    const txs = chain.sent.map((r) => parseTransaction(r));
    expect(txs.map((t) => t.nonce)).toEqual([7, 7, 7]);
    expect(txs[1].maxFeePerGas! > txs[0].maxFeePerGas!).toBe(true);
    expect(txs[2].maxFeePerGas! > txs[1].maxFeePerGas!).toBe(true);
  });

  it("after a restart, finishes the in-flight transaction first (rebroadcast, receipt) before a new nonce", async () => {
    // the crash: signed and recorded, never confirmed
    const chain = fakeChain();
    chain.onSend = () => "pending";
    const first = setup({ watchMs: 5 }, chain);
    const pending = await first.w.send(job("q-old"));
    expect(pending.kind).toBe("pending");
    const saved = structuredClone(first.state.inflight);
    expect(saved["42161"].nonce).toBe(7);

    // the restart: a new worker over the saved state; the node now mines what it is sent
    chain.onSend = () => "mine";
    const again = setup({}, chain);
    again.state.inflight = saved;
    const rec = await again.w.recover();
    expect(rec).toMatchObject({ kind: "receipt", quoteId: "q-old", nonce: 7 });
    expect(again.state.inflight["42161"]).toBeUndefined();
    expect(again.outcomes.map((o) => o.quoteId)).toEqual(["q-old"]);
    // and the next job gets the next nonce
    const next = await again.w.send(job("q-new"));
    expect(next).toMatchObject({ kind: "receipt", nonce: 8 });
  });

  it("a new job waits for a prior in-flight one; a nonce taken by a foreign tx is an error, not a hang", async () => {
    const chain = fakeChain();
    const s = setup({}, chain);
    s.state.inflight["42161"] = { quoteId: "q-x", nonce: 7, to: call.factory, gas: "1000000", data: call.data, txs: [{ hash: `0x${"11".repeat(32)}` as Hex, raw: "0x02" as Hex, maxFeePerGas: "1", maxPriorityFeePerGas: "1", sentAt: 0 }] };
    chain.latestNonce = 8; // someone else used nonce 7
    chain.pendingNonce = 8;
    chain.sendRawTransaction = async () => {
      throw new Error("nonce too low");
    };
    const r = await s.w.recover();
    expect(r).toMatchObject({ kind: "error", quoteId: "q-x", error: expect.stringMatching(/not ours/) });
    expect(s.state.inflight["42161"]).toBeUndefined();
  });

  it("a broadcast the node refuses frees the nonce and reports it", async () => {
    const chain = fakeChain();
    chain.sendRawTransaction = async () => {
      throw new Error("insufficient funds for gas * price + value. URL: https://x.example/KEY");
    };
    const s = setup({}, chain);
    const o = await s.w.send(job());
    expect(o).toMatchObject({ kind: "error", error: expect.stringMatching(/broadcast refused/) });
    expect((o as { error: string }).error).not.toMatch(/KEY/);
    expect(s.state.inflight["42161"]).toBeUndefined();
  });
});
