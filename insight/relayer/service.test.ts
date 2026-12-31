import { describe, expect, it } from "vitest";
import { getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fakeChain, fakeGate, OWNER, paymentHeader, pools, type FakeChain } from "./fixtures.js";
import { managerFromReceipt, Relayer, SAMPLE_QUOTE_ID, type Limits } from "./service.js";
import { emptyState, type RelayerState } from "./store.js";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const PAYER = getAddress("0x4444444444444444444444444444444444444444");
const NOW = 1_800_000_000;
const nonce = (i: number) => keccak256(toHex(`auth-${i}`));

function setup(o: { chain?: FakeChain; limits?: Partial<Limits>; gate?: ReturnType<typeof fakeGate> | null } = {}) {
  const chain = o.chain ?? fakeChain();
  chain.feed.updatedAt = NOW - 10;
  const gate = o.gate === null ? undefined : (o.gate ?? fakeGate());
  const state: RelayerState = emptyState();
  let now = NOW;
  const r = new Relayer({
    account,
    clients: new Map([[42161, chain]]),
    gate,
    payTo: "0x9999999999999999999999999999999999999999",
    paymentNetworks: ["eip155:8453", "eip155:42161"],
    state,
    save: () => undefined,
    publicBase: "https://unisafe.envelop.is",
    limits: o.limits,
    waitMs: 2_000,
    worker: { pollMs: 1, replaceAfterMs: 50, watchMs: 500, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) },
    now: () => now,
    log: () => undefined,
  });
  return { r, chain, gate: gate as ReturnType<typeof fakeGate>, state, tick: (s: number) => (now += s) };
}

const input = (over: Record<string, unknown> = {}) => ({ chainId: 42161, owner: OWNER, product: "stable" as const, pools: pools(2).map((p) => ({ ...p.key, tickLower: p.tickLower, tickUpper: p.tickUpper })), ...over });

async function quoted(s: ReturnType<typeof setup>) {
  const q = await s.r.quote(input());
  expect(q.status).toBe(200);
  return q.body as { quoteId: string; amount: string; priceUsdc: number; expiresAt: number; relayer: { capacity: number; address: Address }; cost: { costWei: string } };
}

describe("relayer quote (task_249)", () => {
  it("prices gas × 1.2 × fee + L1, × 1.5, at least $0.10, valid 120 s, with the relayer's balance and capacity", async () => {
    const s = setup();
    s.chain.l1 = 1_000n;
    const q = await quoted(s);
    // 830k gas × 1.2 × 0.02 gwei = 0.00001992 ETH ≈ $0.06 × 1.5 = $0.09 → the $0.10 minimum
    expect(q.cost.costWei).toBe(((830_000n * 12n * 20_000_000n) / 10n + 1_000n).toString());
    expect(q.amount).toBe("100000");
    expect(q.priceUsdc).toBe(0.1);
    expect(q.expiresAt).toBe(NOW + 120);
    expect(q.relayer.address).toBe(account.address);
    // 0.01 ETH / 0.00001992 ≈ 502, minus one creation of reserve
    expect(q.relayer.capacity).toBe(501);
    expect(q).toMatchObject({ owner: getAddress(OWNER), product: "stable", pools: 2, chainId: 42161 });
  });

  it("charges above the minimum when the gas is dear", async () => {
    const s = setup();
    s.chain.fees = { maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000n }; // 1 gwei
    s.chain.balance = 10n ** 18n;
    const q = await quoted(s);
    // 830k × 1.2 × 1 gwei = 0.000996 ETH × $3000 × 1.5 = $4.482 → $4.49
    expect(q.amount).toBe("4490000");
  });

  it("refuses, with nothing to pay, when the balance covers fewer than 1 + reserve creations", async () => {
    const s = setup();
    s.chain.balance = 2n * 19_920_000_000_000n - 1n; // just under two creations at this cost
    const q = await s.r.quote(input());
    expect(q.status).toBe(503);
    expect(q.body).toMatchObject({ error: expect.stringMatching(/out of gas/), capacity: 0 });
    expect(JSON.stringify(q.body)).not.toMatch(/accepts|PAYMENT/);
  });

  it("refuses a creation that would revert, mainnet, and the relayer as owner", async () => {
    const s = setup();
    s.chain.revert = new Error("execution reverted");
    expect((await s.r.quote(input())).status).toBe(422);
    s.chain.revert = undefined;
    expect(await s.r.quote(input({ chainId: 1 }))).toMatchObject({ status: 400, body: { error: expect.stringMatching(/Base.*Arbitrum.*Unichain/) } });
    expect((await s.r.quote(input({ owner: account.address }))).status).toBe(400);
  });
});

describe("relayer create (task_249)", () => {
  it("no payment → 402 for the quoted amount; paid → signed, sent, manager from the event; again → the same operation", async () => {
    const s = setup();
    const q = await quoted(s);
    const first = await s.r.create(q.quoteId);
    expect(first.status).toBe(402);
    expect(s.gate.demands).toEqual([{ amount: "100000", error: undefined }]);
    expect(s.chain.sent).toHaveLength(0);

    const paid = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)));
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: "done", manager: s.chain.proxy, owner: getAddress(OWNER), payment: { amountUsdc: 0.1 } });
    expect(paid.headers).toMatchObject({ "PAYMENT-RESPONSE": "settled" });
    expect(s.chain.sent).toHaveLength(1);

    const again = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(2)));
    expect(again).toMatchObject({ status: 200, body: { status: "done", manager: s.chain.proxy } });
    expect(s.gate.charges).toHaveLength(1);
    expect(s.chain.sent).toHaveLength(1);
    expect(s.r.op(q.quoteId).body).toMatchObject({ status: "done" });
  });

  it("settle fails → nothing is signed or sent", async () => {
    const s = setup();
    s.gate.settle = () => ({ ok: false, status: 402, body: { error: "payment not settled: insufficient_funds" } });
    const q = await quoted(s);
    const r = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)));
    expect(r.status).toBe(402);
    expect(s.chain.sent).toHaveLength(0);
    expect(s.state.ops[q.quoteId]).toBeUndefined();
    expect(Object.keys(s.state.inflight)).toHaveLength(0);
  });

  it("gas went up since the quote → a new 402 at the new price, nothing settled", async () => {
    const s = setup();
    const q = await quoted(s);
    s.chain.fees = { maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000n };
    s.chain.balance = 10n ** 18n;
    const r = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)));
    expect(r.status).toBe(402);
    expect(s.gate.charges).toHaveLength(0);
    expect(s.gate.demands[0]).toMatchObject({ amount: "4490000", error: expect.stringMatching(/gas went up/) });
    expect(s.state.quotes[q.quoteId].amount).toBe("4490000");
    expect(s.chain.sent).toHaveLength(0);
    // paying the old price still buys nothing
    expect((await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(402);
    expect(s.chain.sent).toHaveLength(0);
    // the new price, paid, goes through
    expect((await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(2), "4490000"))).status).toBe(201);
  });

  it("one authorization buys one creation: the same one on another quote → 409 before settle", async () => {
    const s = setup();
    const a = await quoted(s);
    const b = await quoted(s);
    expect((await s.r.create(a.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(201);
    const r = await s.r.create(b.quoteId, paymentHeader(PAYER, nonce(1)));
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/already used/) } });
    expect(s.gate.charges).toHaveLength(1);
  });

  it("an expired quote, an unknown quote, a chain that ran dry since the quote: refused, nothing charged", async () => {
    const s = setup();
    const q = await quoted(s);
    s.tick(121);
    expect((await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(410);
    expect((await s.r.create("q_000000000000000000000001")).status).toBe(404);
    const s2 = setup();
    const q2 = await quoted(s2);
    s2.chain.balance = 0n;
    expect((await s2.r.create(q2.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(503);
    expect(s.gate.charges.length + s2.gate.charges.length).toBe(0);
  });

  it("without payments configured quotes still work and creations are refused", async () => {
    const s = setup({ gate: null });
    const q = await quoted(s);
    expect(await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)))).toMatchObject({ status: 503 });
  });

  it("limits: per owner per day, per payer per day, per chain per hour, daily gas budget", async () => {
    const s = setup({ limits: { perOwnerPerDay: 1, perPayerPerDay: 5 } });
    const a = await quoted(s);
    expect((await s.r.create(a.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(201);
    expect((await s.r.quote(input())).status).toBe(429);

    const p = setup({ limits: { perPayerPerDay: 1 } });
    const p1 = await quoted(p);
    const p2 = (await p.r.quote(input({ owner: "0x5555555555555555555555555555555555555555" }))).body as { quoteId: string };
    expect((await p.r.create(p1.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(201);
    expect(await p.r.create(p2.quoteId, paymentHeader(PAYER, nonce(2)))).toMatchObject({ status: 429, body: { error: expect.stringMatching(/already paid/) } });

    const h = setup({ limits: { perHourPerChain: 1 } });
    const h1 = await quoted(h);
    expect((await h.r.create(h1.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(201);
    expect((await h.r.quote(input({ owner: "0x5555555555555555555555555555555555555555" }))).status).toBe(429);

    const g = setup({ limits: { dailyGasWei: 1n } });
    expect((await g.r.quote(input())).status).toBe(429);
  });

  it("circuit breaker: three reverts in a row pause the chain", async () => {
    const s = setup();
    s.chain.onSend = () => "revert";
    for (let i = 0; i < 3; i++) {
      const q = (await s.r.quote(input({ owner: `0x55555555555555555555555555555555555555${50 + i}` }))).body as { quoteId: string };
      const r = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(i)));
      expect(r).toMatchObject({ status: 502, body: { status: "failed", error: "reverted on chain", refund: expect.any(String) } });
    }
    expect(s.state.breaker[42161]).toMatchObject({ reverts: 3, reason: expect.stringMatching(/reverted/) });
    expect(await s.r.quote(input())).toMatchObject({ status: 503, body: { error: expect.stringMatching(/paused/) } });
    const st = await s.r.refreshStatus();
    expect(st.chains.find((c) => c.chainId === 42161)?.status).toBe("paused");
    s.r.unpause(42161);
    expect((await s.r.quote(input())).status).toBe(200);
  });

  it("an implementation revoked on chain is not signed for: paid op fails, refund by hand", async () => {
    const s = setup();
    s.chain.implementationAllowed = false;
    const q = await quoted(s);
    const r = await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)));
    expect(r).toMatchObject({ status: 502, body: { status: "failed", error: expect.stringMatching(/isImplementation/) } });
    expect(s.chain.sent).toHaveLength(0);
  });
});

describe("relayer status (task_249)", () => {
  it("one snapshot per chain in the published shape; chains without RPC are unavailable", async () => {
    const s = setup();
    const st = await s.r.refreshStatus();
    expect(st.address).toBe(account.address);
    expect(st.updatedAt).toBe(NOW);
    expect(st.chains.map((c) => c.chainId)).toEqual([8453, 42161, 130]);
    const arb = st.chains.find((c) => c.chainId === 42161)!;
    expect(arb).toEqual({ chainId: 42161, name: "Arbitrum One", balanceWei: "10000000000000000", balance: "0.01", symbol: "ETH", costWei: "19920000000000", costUsd: 0.0598, capacity: 501, status: "ok" });
    expect(st.chains.find((c) => c.chainId === 8453)).toMatchObject({ status: "unavailable", capacity: 0 });
    s.chain.balance = 19_920_000_000_000n * 4n;
    expect((await s.r.refreshStatus()).chains.find((c) => c.chainId === 42161)).toMatchObject({ capacity: 3, status: "low" });
    s.chain.balance = 0n;
    expect((await s.r.refreshStatus()).chains.find((c) => c.chainId === 42161)).toMatchObject({ capacity: 0, status: "empty" });
  });

  it("the manager comes from the factory's event only", () => {
    const s = setup();
    const factory = getAddress("0x8A56c6be755aC385395E96234b553DB1B9B06bEa");
    expect(managerFromReceipt({ logs: [] }, factory)).toBeUndefined();
    const log = { address: "0x000000000000000000000000000000000000dEaD" as Address, topics: [] as Hex[], data: "0x" as Hex };
    expect(managerFromReceipt({ logs: [log] }, factory)).toBeUndefined();
    void s;
  });
});

describe("relayer create while the chain is busy (task_269)", () => {
  const busy = { status: 503, body: { error: expect.stringMatching(/still finishing an earlier creation.*nothing was charged/) } };

  it("a transaction still in flight on the chain → 503 before any charge, no 402 either", async () => {
    const s = setup();
    const q = await quoted(s);
    s.state.inflight["42161"] = { quoteId: "earlier", nonce: 7, to: account.address, gas: "1", data: "0x", txs: [] };
    expect(await s.r.create(q.quoteId, paymentHeader(PAYER, nonce(1)))).toMatchObject(busy);
    expect(await s.r.create(q.quoteId)).toMatchObject(busy);
    expect(s.gate.charges).toHaveLength(0);
    expect(s.gate.demands).toHaveLength(0);
    expect(s.state.ops[q.quoteId]).toBeUndefined();
  });

  it("two creations on one chain at once with a slow settle → one charge, the other 503 with nothing charged", async () => {
    const s = setup();
    const a = await quoted(s);
    const b = await quoted(s);
    const charge = s.gate.charge.bind(s.gate);
    s.gate.charge = async (headers: Record<string, string | string[] | undefined>, resource: string, opts?: Parameters<typeof charge>[2]) => {
      await new Promise((r) => setTimeout(r, 30));
      return charge(headers, resource, opts);
    };
    const [ra, rb] = await Promise.all([s.r.create(a.quoteId, paymentHeader(PAYER, nonce(1))), s.r.create(b.quoteId, paymentHeader(PAYER, nonce(2)))]);
    expect(s.gate.charges).toHaveLength(1);
    expect([ra.status, rb.status].sort()).toEqual([201, 503]);
    expect([ra, rb].find((x) => x.status === 503)).toMatchObject(busy);
    expect(s.chain.sent).toHaveLength(1);
    // the chain is free again once the first creation is done
    const loser = ra.status === 503 ? a : b;
    expect((await s.r.create(loser.quoteId, paymentHeader(PAYER, nonce(3)))).status).toBe(201);
  });

  it("a settle that fails or throws frees the chain for the next creation", async () => {
    const s = setup();
    const a = await quoted(s);
    const b = await quoted(s);
    const settle = s.gate.settle;
    s.gate.settle = () => ({ ok: false, status: 402, body: { error: "payment not settled: insufficient_funds" } });
    expect((await s.r.create(a.quoteId, paymentHeader(PAYER, nonce(1)))).status).toBe(402);
    s.gate.settle = () => {
      throw new Error("facilitator down");
    };
    await expect(s.r.create(a.quoteId, paymentHeader(PAYER, nonce(1)))).rejects.toThrow(/facilitator down/);
    s.gate.settle = settle;
    expect((await s.r.create(b.quoteId, paymentHeader(PAYER, nonce(2)))).status).toBe(201);
    expect(s.chain.sent).toHaveLength(1);
  });
});

describe("sample quote for directory checks (task_333)", () => {
  it("without payment → the real 402 at the minimum; with a payment → the 402 again with the refusal, nothing charged or sent; op says sample", async () => {
    const s = setup();
    const first = await s.r.create(SAMPLE_QUOTE_ID);
    expect(first.status).toBe(402);
    expect(s.gate.demands).toEqual([{ amount: "100000", error: undefined }]);

    const paid = await s.r.create(SAMPLE_QUOTE_ID, paymentHeader(PAYER, nonce(77)));
    expect(paid.status).toBe(402);
    expect(s.gate.demands[1]).toMatchObject({ amount: "100000", error: expect.stringMatching(/sample quote.*nothing was charged/) });
    expect(s.gate.charges).toHaveLength(0);
    expect(s.chain.sent).toHaveLength(0);
    expect(s.r.op(SAMPLE_QUOTE_ID).body).toMatchObject({ status: "sample" });
  });
});
