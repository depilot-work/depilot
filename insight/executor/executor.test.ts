import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeFunctionData, getAddress, keccak256, parseTransaction, verifyTypedData, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { StableLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { MANDATE_TYPES, REVOKE_TYPES, executorDomain } from "@/lib/executor";
import { SignRefused } from "../relayer/sign.js";
import { fakeGate, paymentHeader } from "../relayer/fixtures.js";
import { chargeOf, guardedAccount, MIN_OP_USDC, OPERATOR_SELECTORS, reserveFor, type GuardCtx } from "./guard.js";
import { parseMandate } from "./mandate.js";
import { Executor, type ExecClient, type ExecutorDeps } from "./service.js";
import { creditOf, emptyExecutorState, execKey, spentToday, type ExecutorState, type MandateRec } from "./store.js";

const CHAIN = 42161;
const MANAGER = getAddress("0x3d536d021f75a96f46f2f07a5ef6f59014d6dbde");
const OTHER = getAddress("0x1111111111111111111111111111111111111111");
const KEY = execKey(CHAIN, MANAGER);
const NOW = 1_800_000_000;
const BUNDLED = join(__dirname, "..", "..", "mcp", "strategies");

const owner = privateKeyToAccount(generatePrivateKey());
const relayerKey = privateKeyToAccount(generatePrivateKey());

const proxyCode = (impl: Address) => `0x363d3d373d3d3d363d73${impl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3` as Hex;

function mandate(over: Partial<MandateRec> = {}): MandateRec {
  return {
    chainId: CHAIN,
    manager: MANAGER,
    owner: owner.address.toLowerCase() as Address,
    type: "stable",
    strategy: "envelop/compound",
    strategySha256: `0x${"00".repeat(32)}`,
    maxOpsPerDay: 4,
    maxUsdcPerDay: "2000000",
    expiresAt: NOW + 86_400,
    issuedAt: NOW - 10,
    createdAt: NOW - 10,
    ...over,
  };
}

function ctx(state: ExecutorState, over: Partial<GuardCtx> = {}): GuardCtx {
  let i = 0;
  return { state, save: () => {}, nowSec: () => NOW, ethUsd: async () => 3000, markup: 1.5, newId: () => `r_${i++}`, ...over };
}

const claimData = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "claimFees", args: [`0x${"ab".repeat(32)}`] });
const tx = (over: Record<string, unknown> = {}) =>
  ({ chainId: CHAIN, to: MANAGER, data: claimData, value: 0n, gas: 300_000n, maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1n, nonce: 1, type: "eip1559", ...over }) as never;

describe("guard: what the relayer key signs for the executor", () => {
  it("knows the operator selectors and nothing else", () => {
    const names = new Set(OPERATOR_SELECTORS.values());
    expect([...names].sort()).toEqual(["allocate", "allocateFrom", "claimFees", "moveLiquidity", "recenter", "reinvest"]);
    const withdraw = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "setOperator", args: [OTHER, true] });
    expect(OPERATOR_SELECTORS.has(withdraw.slice(0, 10) as Hex)).toBe(false);
  });

  it("charges at least the chain's minimum", () => {
    expect(chargeOf(1n, 3000, 1.5, 8453)).toBe(MIN_OP_USDC[8453]);
    // 0.001 ETH × $3000 × 1.5 = $4.5
    expect(chargeOf(10n ** 15n, 3000, 1.5, 1)).toBe(4_500_000n);
  });

  it("reserves from credit and books a pending entry", async () => {
    const s = emptyExecutorState();
    s.mandates[KEY] = mandate();
    s.credit[KEY] = "1000000";
    const p = await reserveFor(tx(), ctx(s));
    // 300k gas × 0.02 gwei = 6e12 wei × $3000 × 1.5 = $0.027
    expect(BigInt(p.reserved)).toBe(27_000n);
    expect(creditOf(s, KEY)).toBe(1_000_000n - 27_000n);
    expect(s.pending[p.id]).toBeDefined();
  });

  it.each([
    ["a non-operator call", { data: encodeFunctionData({ abi: StableLPManagerAbi, functionName: "setOperator", args: [OTHER, true] }) }, /not an operator call/],
    ["value attached", { value: 1n }, /value must be 0/],
    ["a gas limit above the ceiling", { gas: 50_000_000n }, /above the ceiling/],
    ["a fee above the ceiling", { maxFeePerGas: 10n ** 12n }, /max fee/],
    ["a manager without a mandate", { to: OTHER }, /no mandate/],
    ["a chain the executor does not run on", { chainId: 10 }, /not an executor chain/],
  ])("refuses %s", async (_n, over, msg) => {
    const s = emptyExecutorState();
    s.mandates[KEY] = mandate();
    s.credit[KEY] = "1000000";
    await expect(reserveFor(tx(over), ctx(s))).rejects.toThrow(msg as RegExp);
    expect(creditOf(s, KEY)).toBe(1_000_000n);
  });

  it("refuses without credit, over the daily limits, and for a revoked or expired mandate", async () => {
    const s = emptyExecutorState();
    s.mandates[KEY] = mandate();
    await expect(reserveFor(tx(), ctx(s))).rejects.toThrow(/top up/);
    s.credit[KEY] = "100000000";
    s.mandates[KEY] = mandate({ maxOpsPerDay: 1 });
    await reserveFor(tx(), ctx(s));
    await expect(reserveFor(tx(), ctx(s))).rejects.toThrow(/operations a day/);
    s.pending = {};
    s.mandates[KEY] = mandate({ maxUsdcPerDay: "10000" });
    await expect(reserveFor(tx(), ctx(s))).rejects.toThrow(/daily limit/);
    s.mandates[KEY] = mandate({ revokedAt: NOW - 1 });
    await expect(reserveFor(tx(), ctx(s))).rejects.toThrow(/revoked/);
    s.mandates[KEY] = mandate({ expiresAt: NOW });
    await expect(reserveFor(tx(), ctx(s))).rejects.toThrow(/expired/);
  });

  it("the guarded account signs an allowed transaction and nothing else", async () => {
    const s = emptyExecutorState();
    s.mandates[KEY] = mandate();
    s.credit[KEY] = "1000000";
    const seen: string[] = [];
    const acc = guardedAccount(relayerKey, ctx(s), (p) => seen.push(p.id));
    const raw = await acc.signTransaction(tx());
    expect(parseTransaction(raw).to?.toLowerCase()).toBe(MANAGER.toLowerCase());
    expect(seen).toHaveLength(1);
    await expect(acc.signMessage({ message: "hi" })).rejects.toBeInstanceOf(SignRefused);
    await expect(acc.signTransaction(tx({ to: OTHER }))).rejects.toBeInstanceOf(SignRefused);
  });

  // task_276: the reserve knows its transaction from the moment of signing, before anything is sent.
  it("ties the reserve to keccak256(raw) at signing and saves it before the raw transaction leaves", async () => {
    const s = emptyExecutorState();
    s.mandates[KEY] = mandate();
    s.credit[KEY] = "1000000";
    const saved: (string | undefined)[] = [];
    const acc = guardedAccount(relayerKey, ctx(s, { save: () => saved.push(Object.values(s.pending)[0]?.hash) }));
    const raw = await acc.signTransaction(tx());
    const [p] = Object.values(s.pending);
    expect(p.hash).toBe(keccak256(raw));
    expect(saved.at(-1)).toBe(keccak256(raw));
  });
});

// ─────────────────────────── the service ───────────────────────────

type Fake = ExecClient & { operator: boolean; ownerAddr: Address; receipts: Map<Hex, unknown>; mempool: (hash: Hex) => Promise<unknown> };

function fakeClient(): Fake {
  const impl = deploymentAddresses(CHAIN).impl!;
  const c: Fake = {
    operator: true,
    ownerAddr: owner.address,
    receipts: new Map(),
    mempool: async (hash) => ({ hash }),
    getTransaction: ({ hash }) => c.mempool(hash),
    async getCode({ address }) {
      return address.toLowerCase() === MANAGER.toLowerCase() ? proxyCode(impl) : undefined;
    },
    async readContract(args: unknown) {
      const fn = (args as { functionName: string }).functionName;
      if (fn === "ownerOf") return c.ownerAddr;
      if (fn === "operators") return c.operator;
      if (fn === "decimals") return 8;
      if (fn === "latestRoundData") return [1n, 3000n * 10n ** 8n, 0n, BigInt(NOW), 1n] as const;
      throw new Error(`unexpected read ${fn}`);
    },
    verifyTypedData: (a: unknown) => verifyTypedData(a as never),
    async estimateGas() {
      return 0n;
    },
    async estimateFeesPerGas() {
      return { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    },
    async l1Fee() {
      return 0n;
    },
    async getBalance() {
      return 0n;
    },
    async getTransactionCount() {
      return 0;
    },
    async sendRawTransaction() {
      return "0x" as Hex;
    },
    async getTransactionReceipt({ hash }) {
      return (c.receipts.get(hash) as never) ?? null;
    },
  };
  return c;
}

describe("Executor", () => {
  let dir: string;
  let state: ExecutorState;
  let client: Fake;
  let gate: ReturnType<typeof fakeGate>;
  let now = NOW;

  const make = (over: Partial<ExecutorDeps> = {}) =>
    new Executor({
      account: relayerKey,
      clients: new Map([[CHAIN, client]]),
      rpcUrls: new Map([[CHAIN, { url: "http://127.0.0.1:1" }]]),
      workers: new Map(),
      state,
      save: () => {},
      gate,
      payTo: "0x9999999999999999999999999999999999999999",
      paymentNetworks: ["eip155:8453"],
      publicBase: "https://unisafe.envelop.is",
      dataDir: dir,
      insightOrigin: "http://insight",
      packageVersion: "1.9.0",
      bundledStrategiesDir: BUNDLED,
      now: () => now,
      log: () => {},
      ...over,
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "exec-"));
    state = emptyExecutorState();
    client = fakeClient();
    gate = fakeGate();
    now = NOW;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function signedMandate(ex: Executor, strategy = "envelop/compound") {
    const p = await ex.prepare({ chainId: CHAIN, manager: MANAGER, strategy });
    const message = p.typedData.message;
    const signature = await owner.signTypedData({ domain: executorDomain(CHAIN), types: MANDATE_TYPES, primaryType: "Mandate", message: parseMandate(message, now) });
    return { message, signature, prepared: p };
  }

  it("prepares a mandate for the manager's type and strategy", async () => {
    const ex = make();
    const p = await ex.prepare({ chainId: CHAIN, manager: MANAGER, strategy: "envelop/compound" });
    expect(p.managerType).toBe("stable");
    expect(p.typedData.primaryType).toBe("Mandate");
    expect(p.typedData.message.strategySha256).toMatch(/^0x[0-9a-f]{64}$/);
    expect(p.operator).toEqual({ address: relayerKey.address, authorized: true });
    await expect(ex.prepare({ chainId: CHAIN, manager: MANAGER, strategy: "envelop/follow-price" })).rejects.toThrow(/volatile|managerTypes|stable/i);
    await expect(ex.prepare({ chainId: CHAIN, manager: OTHER, strategy: "envelop/compound" })).rejects.toThrow(/not an unisafe manager/);
  });

  it("subscribes on the owner's fresh signature only", async () => {
    const ex = make();
    const { message, signature } = await signedMandate(ex);
    const r = await ex.subscribe(CHAIN, message, signature);
    expect(r.status).toBe(200);
    expect(state.mandates[KEY]).toMatchObject({ owner: owner.address.toLowerCase(), type: "stable", strategy: "envelop/compound" });
    expect((await ex.subscribe(CHAIN, message, signature)).status).toBe(400); // replay

    const stranger = privateKeyToAccount(generatePrivateKey());
    now += 1;
    const m2 = { ...message, issuedAt: String(now) };
    const bad = await stranger.signTypedData({ domain: executorDomain(CHAIN), types: MANDATE_TYPES, primaryType: "Mandate", message: parseMandate(m2, now) });
    expect((await ex.subscribe(CHAIN, m2, bad)).status).toBe(403);
  });

  it("refuses a mandate while the executor is not the operator, or for another strategy hash", async () => {
    const ex = make();
    client.operator = false;
    const a = await signedMandate(ex);
    expect((await ex.subscribe(CHAIN, a.message, a.signature)).body).toMatchObject({ error: expect.stringMatching(/not an operator/) });
    client.operator = true;
    now += 1;
    const m = { ...a.message, issuedAt: String(now), strategySha256: `0x${"11".repeat(32)}` };
    const sig = await owner.signTypedData({ domain: executorDomain(CHAIN), types: MANDATE_TYPES, primaryType: "Mandate", message: parseMandate(m, now) });
    expect((await ex.subscribe(CHAIN, m, sig)).status).toBe(409);
  });

  it("cancels on a Revoke", async () => {
    const ex = make();
    const a = await signedMandate(ex);
    await ex.subscribe(CHAIN, a.message, a.signature);
    now += 1;
    const rv = ex.revokeTypedData(CHAIN, MANAGER);
    const sig = await owner.signTypedData({ domain: executorDomain(CHAIN), types: REVOKE_TYPES, primaryType: "Revoke", message: { manager: MANAGER, issuedAt: BigInt(rv.message.issuedAt) } });
    expect((await ex.cancel(CHAIN, rv.message, sig)).status).toBe(200);
    expect(state.mandates[KEY].revokedAt).toBe(now);
    expect(ex.statusOf(CHAIN, MANAGER)).toMatchObject({ running: false, why: "revoked by the owner" });
  });

  it("tops up with x402: 402 first, credit after, one authorization once", async () => {
    const ex = make();
    // No mandate yet: an unpaid probe still gets the 402 (catalogs list a route only then, task_302), but a signed
    // payment is refused before charge() — nothing is settled for a manager the executor does not run.
    expect((await ex.topup(CHAIN, MANAGER, 5)).status).toBe(402);
    const early = paymentHeader(OTHER, `0x${"02".repeat(32)}`, "5000000");
    expect((await ex.topup(CHAIN, MANAGER, 5, early)).status).toBe(404);
    expect(gate.charges).toHaveLength(0);
    expect(creditOf(state, KEY)).toBe(0n);
    // No amount named: the smallest top-up is asked for.
    expect((await ex.topup(CHAIN, MANAGER, undefined)).status).toBe(402);
    expect(gate.demands.at(-1)?.amount).toBe("2000000");
    expect(gate.demandResources.at(-1)).toBe(`https://unisafe.envelop.is/v2/agent/executor/${CHAIN}/${MANAGER.toLowerCase()}/topup?amount=2`);
    state.mandates[KEY] = mandate();
    expect((await ex.topup(CHAIN, MANAGER, 1)).status).toBe(400);
    expect((await ex.topup(CHAIN, MANAGER, 5)).status).toBe(402);
    const h = paymentHeader(OTHER, `0x${"01".repeat(32)}`, "5000000");
    const r = await ex.topup(CHAIN, MANAGER, 5, h);
    expect(r.status).toBe(200);
    expect(creditOf(state, KEY)).toBe(5_000_000n);
    expect(state.ledger.at(-1)).toMatchObject({ kind: "topup", usdc: "5000000", payer: OTHER });
    expect((await ex.topup(CHAIN, MANAGER, 5, h)).status).toBe(409);
    expect(creditOf(state, KEY)).toBe(5_000_000n);
  });

  it("settles a mined reserve against its receipt and gives back one never sent", async () => {
    const ex = make();
    state.mandates[KEY] = mandate();
    state.credit[KEY] = "900000";
    const hash = keccak256("0x01");
    state.pending.a = { id: "a", key: KEY, chainId: CHAIN, reserved: "100000", t: NOW - 60, hash };
    state.pending.b = { id: "b", key: KEY, chainId: CHAIN, reserved: "50000", t: NOW - 3600 };
    // 400k gas × 0.01 gwei = 4e12 wei × $3000 × 1.5 = $0.018 → the 0.02 minimum
    client.receipts.set(hash, { status: "success", gasUsed: 400_000n, effectiveGasPrice: 10_000_000n, l1Fee: null });
    await ex.settle();
    expect(state.pending).toEqual({});
    expect(creditOf(state, KEY)).toBe(900_000n + 100_000n - MIN_OP_USDC[CHAIN] + 50_000n);
    expect(state.ledger.find((e) => e.kind === "charge")).toMatchObject({ usdc: (-MIN_OP_USDC[CHAIN]).toString(), hash });
  });

  // task_276 ─ the reserve ↔ transaction link.
  const notFound = () => Object.assign(new Error("Transaction not found"), { name: "TransactionNotFoundError" });
  async function signOne() {
    state.mandates[KEY] = mandate();
    state.credit[KEY] = "1000000";
    const raw = await guardedAccount(relayerKey, ctx(state)).signTransaction(tx());
    return { raw, hash: keccak256(raw), id: Object.keys(state.pending)[0] };
  }

  it("keeps a reserve whose send answer was lost past releaseAfterSec, and charges it once the receipt comes", async () => {
    const ex = make();
    // Signed and handed to the node; the Writer never reported `sent` (lost answer or restart).
    const { hash, id } = await signOne();
    now = NOW + 901;
    await ex.settle();
    expect(state.pending[id]).toBeDefined();
    expect(state.ledger.filter((e) => e.kind === "release")).toHaveLength(0);
    client.receipts.set(hash, { status: "success", gasUsed: 400_000n, effectiveGasPrice: 10_000_000n, l1Fee: null });
    await ex.settle();
    expect(state.pending).toEqual({});
    expect(state.ledger.find((e) => e.kind === "charge")).toMatchObject({ hash });
  });

  it("gives back a reserve whose transaction the node does not know after releaseAfterSec, as dropped", async () => {
    const ex = make();
    const { hash, id } = await signOne();
    const reserved = BigInt(state.pending[id].reserved);
    client.mempool = async () => {
      throw notFound();
    };
    expect(spentToday(state, KEY, NOW).ops).toBe(1);
    now = NOW + 900;
    await ex.settle();
    expect(state.pending[id]).toBeDefined(); // not yet: exactly releaseAfterSec is still the window
    now = NOW + 901;
    await ex.settle();
    expect(state.pending[id]).toBeUndefined();
    expect(creditOf(state, KEY)).toBe(1_000_000n);
    expect(state.ledger.at(-1)).toMatchObject({ kind: "release", note: "dropped" });
    expect(spentToday(state, KEY, now).ops).toBe(0);
    expect(reserved).toBeGreaterThan(0n);
    expect(JSON.stringify(ex.statusOf(CHAIN, MANAGER))).toContain(hash);
  });

  it("keeps a hashed reserve while the node cannot say whether it knows the transaction", async () => {
    const ex = make();
    const { id } = await signOne();
    client.mempool = async () => {
      throw new Error("HTTP 503");
    };
    now = NOW + 10_000;
    await ex.settle();
    expect(state.pending[id]).toBeDefined();
    client.mempool = async (h) => ({ hash: h }); // in a mempool: still waiting
    await ex.settle();
    expect(state.pending[id]).toBeDefined();
  });

  it("runs the engine live with credit, observing without, and stops a mandate the chain no longer allows", async () => {
    const calls: { mode: string; managers: unknown[]; userDir?: string }[] = [];
    const runPassFn = vi.fn(async (d: { settings: { mode: string; managers: unknown[] }; strategies?: { userDir?: string } }) => {
      calls.push({ mode: d.settings.mode, managers: d.settings.managers, userDir: d.strategies?.userDir });
      return { managers: [], sent: 0 };
    });
    const ex = make({ runPassFn: runPassFn as never });
    const a = await signedMandate(ex);
    await ex.subscribe(CHAIN, a.message, a.signature);
    await ex.pass();
    expect(calls.at(-1)?.mode).toBe("propose");
    state.credit[KEY] = "5000000";
    await ex.pass();
    expect(calls.at(-1)?.mode).toBe("live");
    expect(calls.at(-1)?.managers[0]).toMatchObject({ chainId: CHAIN, address: MANAGER, strategy: "envelop/compound" });
    // The pass reads Think Tank strategies where subscribe installed them, not ~/.envelop-mcp-lp (live run).
    expect(calls.at(-1)?.userDir).toBe(join(dir, "strategies"));

    client.operator = false;
    await ex.pass();
    expect(state.mandates[KEY].stopped?.reason).toMatch(/revoked the executor/);
    expect(runPassFn).toHaveBeenCalledTimes(2);
  });

  it("publishes terms with the operator address and conditions", () => {
    const t = make().terms();
    expect(t.operator).toBe(relayerKey.address);
    expect(t.chains).toEqual([CHAIN]);
    expect(t.conditions.join(" ")).toMatch(/not refunded/);
  });
});

// ─────────────────────────── the judge (Claude first, llm.env's provider after) ───────────────────────────

describe("executor judge", () => {
  const input = {
    manager: { chainId: CHAIN, manager: MANAGER, type: "volatile", positions: [], idle: [], now: NOW * 1000 },
    strategy: { id: "envelop/follow-price", version: "1", objective: { text: "x" }, guidance: "g" },
    candidates: [{ id: "cand-1", spec: { action: "claim", salt: "0x00" }, reason: "r" }],
    asked: ["churn"],
  } as never;

  it("is off without keys, Claude alone, Kimi alone, or Claude then Kimi", async () => {
    const { executorJudge } = await import("./judge.js");
    expect(executorJudge({ env: {}, maxCallsPerDay: 2 })).toBeNull();
    expect(executorJudge({ env: { ANTHROPIC_API_KEY: "a" }, maxCallsPerDay: 2 })?.name).toBe("claude-haiku-5-5");
    expect(executorJudge({ env: { LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }, maxCallsPerDay: 2 })?.name).toBe("kimi kimi-k3.1-pro");
    expect(executorJudge({ env: { ANTHROPIC_API_KEY: "a", LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }, maxCallsPerDay: 2 })?.name).toBe("claude-haiku-5-5 → kimi kimi-k3.1-pro");
  });

  it("falls back to Kimi when Claude does not answer, and never sends the Anthropic key there", async () => {
    const { executorJudge } = await import("./judge.js");
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      if (url.includes("anthropic")) return new Response("overloaded", { status: 529 });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision: "c1", reason: "pays" }) } }] }), { status: 200 });
    }) as typeof fetch;
    const j = executorJudge({ env: { ANTHROPIC_API_KEY: "sk-ant", LLM_PROVIDER: "kimi", LLM_API_KEY: "sk-kimi" }, fetchFn, maxCallsPerDay: 2 })!;
    expect(await j.brain.decide(input)).toEqual({ choice: "cand-1", why: "pays" });
    expect(seen.map((x) => new URL(x.url).host)).toEqual(["api.anthropic.com", "api.moonshot.ai"]);
    expect(JSON.stringify(seen[1].headers)).not.toContain("sk-ant");
    expect(seen[1].headers.authorization).toBe("Bearer sk-kimi");
  });

  it("holds on a label it was not offered, and caps its calls", async () => {
    const { executorJudge } = await import("./judge.js");
    const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision: "c9", reason: "?" }) } }] }), { status: 200 })) as typeof fetch;
    const j = executorJudge({ env: { LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }, fetchFn, maxCallsPerDay: 1 })!;
    expect((await j.brain.decide(input))?.choice).toBe("hold");
    expect((await j.brain.decide(input))?.why).toMatch(/daily cap/);
  });
});

// ─────────────────────────── Telegram (task_273, through lp-monitor's Watcher bot) ───────────────────────────

describe("executor Telegram", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "exec-tg-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("hands the link only to the signer, binds the chat, queues notes and forgets them on /stop", async () => {
    const state = emptyExecutorState();
    const client = fakeClient();
    let now = NOW;
    const fetchFn = (async (url: string) => {
      if (url.endsWith("/v2/watch/terms")) return new Response(JSON.stringify({ telegramBot: "unisafe_watch_bot" }));
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const ex = new Executor({
      account: relayerKey,
      clients: new Map([[CHAIN, client]]),
      rpcUrls: new Map(),
      workers: new Map(),
      state,
      save: () => {},
      paymentNetworks: [],
      publicBase: "https://unisafe.envelop.is",
      dataDir: dir,
      insightOrigin: "http://insight",
      packageVersion: "1.9.0",
      bundledStrategiesDir: BUNDLED,
      monitorUrl: "http://monitor:8788",
      fetchFn,
      now: () => now,
      log: () => {},
    });
    const p = await ex.prepare({ chainId: CHAIN, manager: MANAGER, strategy: "envelop/compound" });
    const signature = await owner.signTypedData({ domain: executorDomain(CHAIN), types: MANDATE_TYPES, primaryType: "Mandate", message: parseMandate(p.typedData.message, now) });
    const r = await ex.subscribe(CHAIN, p.typedData.message, signature);
    const link = (r.body as { telegram: string }).telegram;
    expect(link).toMatch(/^https:\/\/t\.me\/unisafe_watch_bot\?start=x_[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(ex.statusOf(CHAIN, MANAGER))).not.toContain(link.split("x_")[1]);

    expect(ex.bindTelegram("nope-nope-nope-nope", 42)).toBeNull();
    expect(ex.bindTelegram(link.split("x_")[1], 42)).toMatchObject({ manager: MANAGER, chainId: CHAIN });
    expect(ex.statusOf(CHAIN, MANAGER).telegramConnected).toBe(true);

    // A stop is a note that goes out; the low-credit note goes out once a day, not every pass.
    client.operator = false;
    await ex.pass();
    expect(ex.outbox().map((o) => o.text).join("\n")).toMatch(/stopped: the owner revoked/);
    const ids = ex.outbox().map((o) => o.id);
    expect(ex.ack(ids)).toBe(ids.length);
    expect(ex.outbox()).toEqual([]);

    expect(ex.unbindTelegram(42)).toBe(1);
    expect(ex.statusOf(CHAIN, MANAGER).telegramConnected).toBe(false);
    now += 1;
  });

  it("the monitor delivers the queue and acks only what went out", async () => {
    const { deliverExecutorNotes } = await import("../watch/executorLink.js");
    const acked: string[][] = [];
    const link = {
      bind: async () => null,
      unbind: async () => 0,
      outbox: async () => [
        { id: "a", chat: 1, text: "one" },
        { id: "b", chat: 2, text: "two" },
      ],
      ack: async (ids: string[]) => void acked.push(ids),
    };
    const sent: [number, string][] = [];
    const n = await deliverExecutorNotes(link, async (chat, html) => {
      sent.push([chat, html]);
      return chat === 1;
    });
    expect(n).toBe(1);
    expect(sent[0][1]).toMatch(/^🤖 Cloud executor · one$/);
    expect(acked).toEqual([["a"]]);
  });
});

describe("the relayer's RPC client", () => {
  it("can verify an owner's typed-data signature (the mandate check depends on it)", async () => {
    const { makeRelayerClient } = await import("../relayer/client.js");
    const c = makeRelayerClient(42161, "http://127.0.0.1:1");
    expect(typeof c.verifyTypedData).toBe("function");
  });
});
