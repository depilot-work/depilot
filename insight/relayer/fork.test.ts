import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAddress, keccak256, toHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { makeRelayerClient, type FullRelayerClient } from "./client.js";
import { fakeGate, OWNER, paymentHeader, pools } from "./fixtures.js";
import { Relayer } from "./service.js";
import { emptyState } from "./store.js";

/**
 * task_249, stage 2: a relayed creation end to end on an anvil fork of Arbitrum — the real factory, the
 * real v2.2 implementation, the relayer's own signing and nonce worker; only the facilitator is a fake.
 * The manager's address comes from the EnvelopV2Deployment event and its NFT is the owner's.
 *
 * Env-gated: RELAYER_FORK_RPC (or ARBITRUM_RPC_URL) and `anvil` on PATH; skipped otherwise.
 */

const RPC = process.env.RELAYER_FORK_RPC || process.env.ARBITRUM_RPC_URL;
const hasAnvil = spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0;
const PORT = 18545 + Math.floor(Math.random() * 1000);
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

describe.skipIf(!RPC || !hasAnvil)("relayer on an Arbitrum fork (task_249)", () => {
  let anvil: ChildProcess;
  let client: FullRelayerClient;

  beforeAll(async () => {
    // `--hardfork shanghai`: anvil 1.8 forking Arbitrum answers every eth_call with "Excess blob gas not
    // set" under its default (Cancun+) rules. Gas prices on the fork are anvil's, not Arbitrum's, so the
    // price here is dearer than production's — the flow, not the number, is what this test checks.
    anvil = spawn("anvil", ["--fork-url", RPC!, "--port", String(PORT), "--chain-id", "42161", "--hardfork", "shanghai", "--silent"], { stdio: "ignore" });
    client = makeRelayerClient(42161, `http://127.0.0.1:${PORT}`);
    for (let i = 0; i < 100; i++) {
      try {
        await client.raw.getBlockNumber();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    await client.raw.request({ method: "anvil_setBalance" as never, params: [account.address, "0xde0b6b3a7640000"] as never });
  }, 60_000);

  afterAll(() => {
    anvil?.kill();
  });

  it("quote → paid create → manager from the event, ownerOf(1) == owner", async () => {
    const gate = fakeGate();
    const r = new Relayer({
      account,
      clients: new Map([[42161, client]]),
      gate,
      payTo: "0x9999999999999999999999999999999999999999",
      paymentNetworks: ["eip155:8453"],
      state: emptyState(),
      save: () => undefined,
      publicBase: "https://unisafe.envelop.is",
      waitMs: 30_000,
      worker: { pollMs: 200 },
      log: () => undefined,
    });
    const q = await r.quote({ chainId: 42161, owner: OWNER, product: "stable", pools: pools(4).map((p) => ({ ...p.key, tickLower: p.tickLower, tickUpper: p.tickUpper })) });
    expect(q, JSON.stringify(q.body)).toMatchObject({ status: 200 });
    const quote = q.body as { quoteId: string; amount: string; cost: { gas: string } };
    const c = await r.create(quote.quoteId, paymentHeader("0x4444444444444444444444444444444444444444", keccak256(toHex("fork")), quote.amount));
    expect(c.status).toBe(201);
    const op = c.body as { status: string; manager: Address; gasUsed: string };
    expect(op.status).toBe("done");
    const owner = await client.readContract({ address: op.manager, abi: [{ type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] }], functionName: "ownerOf", args: [1n] });
    expect(getAddress(owner as Address)).toBe(getAddress(OWNER));
    expect(BigInt(op.gasUsed)).toBeLessThanOrEqual(BigInt(quote.cost.gas));
    console.log(`fork: manager ${op.manager}, gasUsed ${op.gasUsed} (estimate ${quote.cost.gas}), price ${quote.amount}`);
  }, 120_000);
});
