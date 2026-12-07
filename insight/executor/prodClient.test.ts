import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeFunctionData, getAddress, keccak256, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { StableLPManagerAbi } from "@abi/index";
import { fakeGate } from "../relayer/fixtures.js";
import { makeRelayerClient } from "../relayer/client.js";
import { guardedAccount } from "./guard.js";
import { Executor } from "./service.js";
import { creditOf, emptyExecutorState, execKey, spentToday, type ExecutorState } from "./store.js";

// task_283: the dropped-reserve check (task_276) must work on the client the relayer really builds,
// not only on the test fake that implements getTransaction itself.

const CHAIN = 42161;
const MANAGER = getAddress("0x3d536d021f75a96f46f2f07a5ef6f59014d6dbde");
const KEY = execKey(CHAIN, MANAGER);
const NOW = 1_800_000_000;
const RPC = "http://127.0.0.1:1";
const relayerKey = privateKeyToAccount(generatePrivateKey());
const owner = privateKeyToAccount(generatePrivateKey());

const claimData = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "claimFees", args: [`0x${"ab".repeat(32)}`] });
const tx = { chainId: CHAIN, to: MANAGER, data: claimData, value: 0n, gas: 300_000n, maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1n, nonce: 1, type: "eip1559" } as never;

type Rpc = { id: number; method: string };
function stubNode(answer: (method: string) => { result: unknown } | { error: { code: number; message: string } }) {
  const seen: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as Rpc | Rpc[];
      const one = (r: Rpc) => {
        seen.push(r.method);
        return { jsonrpc: "2.0", id: r.id, ...answer(r.method) };
      };
      const out = Array.isArray(body) ? body.map(one) : one(body);
      return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return seen;
}

describe("Executor on the relayer's real RPC client (task_283)", () => {
  let dir: string;
  let state: ExecutorState;
  let now = NOW;

  const make = () =>
    new Executor({
      account: relayerKey,
      clients: new Map([[CHAIN, makeRelayerClient(CHAIN, RPC)]]),
      rpcUrls: new Map([[CHAIN, { url: RPC }]]),
      workers: new Map(),
      state,
      save: () => {},
      gate: fakeGate(),
      payTo: "0x9999999999999999999999999999999999999999",
      paymentNetworks: ["eip155:8453"],
      publicBase: "https://unisafe.envelop.is",
      dataDir: dir,
      insightOrigin: "http://insight",
      packageVersion: "1.9.0",
      bundledStrategiesDir: join(__dirname, "..", "..", "mcp", "strategies"),
      now: () => now,
      log: () => {},
    });

  async function signOne() {
    state.mandates[KEY] = {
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
    };
    state.credit[KEY] = "1000000";
    let i = 0;
    const raw = await guardedAccount(relayerKey, { state, save: () => {}, nowSec: () => NOW, ethUsd: async () => 3000, markup: 1.5, newId: () => `r_${i++}` }).signTransaction(tx);
    return { hash: keccak256(raw), id: Object.keys(state.pending)[0] };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "exec-prod-"));
    state = emptyExecutorState();
    now = NOW;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives back the reserve as dropped when the node knows neither a receipt nor the transaction", async () => {
    const seen = stubNode(() => ({ result: null }));
    const ex = make();
    const { hash, id } = await signOne();
    expect(state.pending[id].hash).toBe(hash);
    expect(spentToday(state, KEY, NOW).ops).toBe(1);
    now = NOW + 901;
    await ex.settle();
    expect(seen).toContain("eth_getTransactionReceipt");
    expect(seen).toContain("eth_getTransactionByHash");
    expect(state.pending[id]).toBeUndefined();
    expect(state.ledger.at(-1)).toMatchObject({ kind: "release", note: "dropped" });
    expect(creditOf(state, KEY)).toBe(1_000_000n);
    expect(spentToday(state, KEY, now).ops).toBe(0);
  });

  it("keeps the reserve when the node answers eth_getTransactionByHash with an RPC error", async () => {
    const seen = stubNode((m) => (m === "eth_getTransactionByHash" ? { error: { code: -32000, message: "header not found" } } : { result: null }));
    const ex = make();
    const { id } = await signOne();
    now = NOW + 901;
    await ex.settle();
    expect(seen).toContain("eth_getTransactionByHash");
    expect(state.pending[id]).toBeDefined();
    expect(spentToday(state, KEY, now).ops).toBe(1);
  });
});
