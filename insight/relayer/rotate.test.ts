import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { keccak256, parseTransaction, type Address, type Hex } from "viem";
import { loadOrCreateKey, readKey } from "./key.js";
import { prepareSweep, rotate, type RotateDeps } from "./rotate.js";

const GWEI = 1_000_000_000n;
const BALANCE = 10n ** 15n; // 0.001 ETH

function fakeClient(o: { gas: bigint; l1?: bigint; balance?: bigint; estimateFails?: boolean }) {
  return {
    estimateGas: vi.fn(async () => {
      if (o.estimateFails) throw new Error("estimateGas: upstream unavailable");
      return o.gas;
    }),
    estimateFeesPerGas: vi.fn(async () => ({ maxFeePerGas: GWEI / 100n, maxPriorityFeePerGas: GWEI / 1000n })),
    l1Fee: vi.fn(async () => 0n),
    estimateTransferL1Fee: vi.fn(async () => o.l1 ?? 0n),
    getBalance: vi.fn(async () => o.balance ?? BALANCE),
    getCode: vi.fn(async () => undefined),
    readContract: vi.fn(async () => undefined),
    getTransactionCount: vi.fn(async () => 7),
    sendRawTransaction: vi.fn(async ({ serializedTransaction }: { serializedTransaction: Hex }) => keccak256(serializedTransaction)),
    getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) => ({ status: "success" as const, transactionHash: hash, blockNumber: 1n, gasUsed: 21_000n, effectiveGasPrice: 1n, logs: [] })),
  };
}

function setup(clients: [number, ReturnType<typeof fakeClient>][]) {
  const dir = mkdtempSync(join(tmpdir(), "relayer-rotate-"));
  const keyFile = join(dir, "keys", "relayer.key");
  const old = loadOrCreateKey(keyFile).account;
  const deps: RotateDeps = {
    keyFile,
    stateFile: join(dir, "state.json"),
    lockFile: join(dir, "rotating"),
    clients: new Map(clients),
    log: () => {},
    sleep: async () => {},
    graceSec: 0,
  };
  return { dir, keyFile, old, deps };
}

describe("relayer key rotation sweep (task_270)", () => {
  it("signs the transfer with the estimated gas (Arbitrum: above 21 000) and keeps exactly its fee", async () => {
    const { old } = setup([]);
    const to = "0x000000000000000000000000000000000000dEaD" as Address;
    const arb = fakeClient({ gas: 21_512n });
    const p = await prepareSweep(old, to, 42161, arb);
    expect(p).toBeDefined();
    const tx = parseTransaction(p!.raw);
    expect(tx.gas! >= 21_512n).toBe(true);
    expect(tx.to?.toLowerCase()).toBe(to.toLowerCase());
    expect(tx.chainId).toBe(42161);
    const maxFee = (GWEI / 100n) * 2n;
    expect(tx.maxFeePerGas).toBe(maxFee);
    expect(tx.value).toBe(BALANCE - tx.gas! * maxFee);
    expect(tx.value! > 0n).toBe(true);
    expect(arb.estimateGas).toHaveBeenCalledTimes(1);
    expect(arb.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("reserves the OP-stack L1 fee on top of the estimated gas", async () => {
    const { old } = setup([]);
    const to = "0x000000000000000000000000000000000000dEaD" as Address;
    const l1 = 3n * 10n ** 9n;
    const p = await prepareSweep(old, to, 8453, fakeClient({ gas: 21_000n, l1 }));
    const tx = parseTransaction(p!.raw);
    expect(tx.gas).toBe(25_200n);
    expect(tx.value).toBe(BALANCE - tx.gas! * tx.maxFeePerGas! - l1 * 2n);
  });

  it("moves nothing on any chain when one chain cannot be prepared", async () => {
    const base = fakeClient({ gas: 21_000n });
    const arb = fakeClient({ gas: 21_512n, estimateFails: true });
    const uni = fakeClient({ gas: 21_000n });
    const { deps, keyFile, old, dir } = setup([
      [8453, base],
      [42161, arb],
      [130, uni],
    ]);
    const before = readFileSync(keyFile, "utf8");
    await expect(rotate(deps)).rejects.toThrow(/nothing moved/);
    for (const c of [base, arb, uni]) expect(c.sendRawTransaction).not.toHaveBeenCalled();
    expect(existsSync(deps.lockFile)).toBe(false);
    // the key was not promoted: same key file, nothing retired
    expect(readFileSync(keyFile, "utf8")).toBe(before);
    expect(readKey(keyFile).address).toBe(old.address);
    expect(readdirSync(join(dir, "keys")).some((f) => f.startsWith("retired-"))).toBe(false);
  });

  it("sweeps every chain and promotes the next key when all are prepared", async () => {
    const base = fakeClient({ gas: 21_000n, l1: 10n ** 9n });
    const arb = fakeClient({ gas: 21_512n });
    const uni = fakeClient({ gas: 21_000n, balance: 0n });
    const { deps, keyFile, old } = setup([
      [8453, base],
      [42161, arb],
      [130, uni],
    ]);
    const r = await rotate(deps);
    expect(base.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(arb.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(uni.sendRawTransaction).not.toHaveBeenCalled();
    expect(r.txs[130]).toBeNull();
    expect(r.from).toBe(old.address);
    expect(readKey(keyFile).address).toBe(r.to);
    expect(r.to).not.toBe(old.address);
    expect(existsSync(deps.lockFile)).toBe(false);
  });
});
