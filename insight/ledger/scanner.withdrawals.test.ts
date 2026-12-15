import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAbiItem, toEventSelector } from "viem";
import { describe, expect, it } from "vitest";
import { LedgerScanner, loadChainLedger, NATIVE } from "./scanner";

// task_290: the app's "Withdraw idle" goes out through the owner escape hatch (executeEncodedTxBatch),
// which emits no WithdrawnTo — the ledger must still see it, or "vs holding" shows the withdrawal as a loss.
describe("LedgerScanner withdrawals without WithdrawnTo", () => {
  // Base: USDC and the PoolManager as configured; the manager, owner and treasury are made up.
  const M = "0x00000000000000000000000000000000000000aa";
  const OWNER = "0x00000000000000000000000000000000000000bb";
  const TREASURY = "0x00000000000000000000000000000000000000cc";
  const PM = "0x498581ff718922c3f8e6a244956af099b2652b2b";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const t = (sig: string) => toEventSelector(parseAbiItem(sig) as never);
  const T_TRANSFER = t("event Transfer(address indexed from, address indexed to, uint256 value)");
  const T_WITHDRAWN = t("event WithdrawnTo(address indexed recipient, address indexed stable, uint256 amount)");
  const T_FEE = t("event ProtocolFeeTaken(address indexed currency, uint256 amount)");
  const T_ETHBAL = t("event EtherBalanceChanged(uint256 indexed balanceBefore, uint256 indexed balanceAfter, uint256 indexed txValue, address txSender)");
  const T_ALLOCATED = t("event Allocated(uint256 legs)");
  const word = (v: bigint | string) => (typeof v === "string" ? v.toLowerCase().replace(/^0x/, "") : v.toString(16)).padStart(64, "0");
  const topic = (v: bigint | string) => `0x${word(v)}`;
  let n = 0;
  type L = { address: string; topics: string[]; data: string; blockNumber: string; transactionHash: string; logIndex: string };
  const log = (tx: number, address: string, topics: string[], data: string): L => ({
    address,
    topics,
    data,
    blockNumber: "0x64",
    transactionHash: topic(BigInt(tx)),
    logIndex: `0x${(n++).toString(16)}`,
  });
  const transfer = (tx: number, from: string, to: string, v: bigint) => log(tx, USDC, [T_TRANSFER, topic(from), topic(to)], `0x${word(v)}`);
  const ethBal = (tx: number, before: bigint, after: bigint) => log(tx, M, [T_ETHBAL, topic(before), topic(after), topic(0n)], `0x${word(OWNER)}`);

  type Q = { address?: string | string[]; topics: (string | string[] | null)[] };
  const match = (l: L, q: Q) =>
    (!q.address || [q.address].flat().map((a) => a.toLowerCase()).includes(l.address.toLowerCase())) &&
    q.topics.every((want, i) => want === null || want === undefined || [want].flat().map((w) => w.toLowerCase()).includes(l.topics[i]?.toLowerCase()));

  async function scan(logs: L[]) {
    const client = {
      getBlockNumber: async () => 200n,
      request: async ({ params: [q] }: { params: [Q] }) => logs.filter((l) => match(l, q)),
      getTransactionReceipt: async ({ hash }: { hash: string }) => ({
        logs: logs.filter((l) => l.transactionHash === hash).map((l) => ({ ...l, logIndex: Number(l.logIndex) })),
      }),
      getBlock: async () => ({ timestamp: 1n }),
      readContract: async () => {
        throw new Error("unused");
      },
    };
    const s = new LedgerScanner({ chainId: 8453, client: client as never, dir: mkdtempSync(join(tmpdir(), "ledger-")), chunk: 1000n });
    s.state.managers = [M];
    s.state.cursor = "50";
    await s.tick();
    expect(s.lastError).toBeUndefined();
    const sum = (kind: string, currency: string) =>
      (s.state.flows[M] ?? []).filter((f) => f.kind === kind && f.currency === currency).reduce((a, f) => a + BigInt(f.amount), 0n);
    return sum;
  }

  it("counts the escape-hatch transfer out of the manager as a withdrawal", async () => {
    const sum = await scan([transfer(1, OWNER, M, 1000_000000n), transfer(2, M, OWNER, 400_000000n)]);
    expect(sum("deposit", USDC)).toBe(1000_000000n);
    expect(sum("withdraw", USDC)).toBe(400_000000n);
  });

  it("does not count a settlement to the PoolManager", async () => {
    const sum = await scan([transfer(1, OWNER, M, 1000_000000n), transfer(3, M, PM, 50_000000n)]);
    expect(sum("withdraw", USDC)).toBe(0n);
  });

  it("counts a withdrawTo once, not again for its Transfer", async () => {
    const sum = await scan([log(4, M, [T_WITHDRAWN, topic(OWNER), topic(USDC)], `0x${word(100_000000n)}`), transfer(4, M, OWNER, 100_000000n)]);
    expect(sum("withdraw", USDC)).toBe(100_000000n);
  });

  // task_294: "close to Manager" and "Swap idle" withdraw to the manager itself — the money stays inside.
  it("does not count a withdrawTo to the manager itself", async () => {
    const sum = await scan([transfer(1, OWNER, M, 1000_000000n), log(9, M, [T_WITHDRAWN, topic(M), topic(USDC)], `0x${word(400_000000n)}`)]);
    expect(sum("deposit", USDC)).toBe(1000_000000n);
    expect(sum("withdraw", USDC)).toBe(0n);
  });

  it("counts idle withdrawn after a withdrawTo to the manager itself once", async () => {
    const sum = await scan([
      transfer(1, OWNER, M, 1000_000000n),
      log(9, M, [T_WITHDRAWN, topic(M), topic(USDC)], `0x${word(400_000000n)}`),
      transfer(10, M, OWNER, 400_000000n),
    ]);
    expect(sum("withdraw", USDC)).toBe(400_000000n);
  });

  it("does not count the protocol fee paid to the treasury, but does count the rest of that tx", async () => {
    const sum = await scan([log(5, M, [T_FEE, topic(USDC)], `0x${word(7_000000n)}`), transfer(5, M, TREASURY, 7_000000n), transfer(5, M, OWNER, 30_000000n)]);
    expect(sum("withdraw", USDC)).toBe(30_000000n);
  });

  it("counts a native escape-hatch send from EtherBalanceChanged, but not one inside an allocation", async () => {
    const sum = await scan([ethBal(6, 10n ** 18n, 6n * 10n ** 17n), ethBal(7, 6n * 10n ** 17n, 10n ** 17n), log(7, M, [T_ALLOCATED], `0x${word(1n)}`)]);
    expect(sum("withdraw", NATIVE)).toBe(4n * 10n ** 17n);
  });

  it("does not count a native balance increase", async () => {
    const sum = await scan([ethBal(8, 10n ** 17n, 10n ** 18n)]);
    expect(sum("withdraw", NATIVE)).toBe(0n);
  });
});

describe("LedgerScanner state format", () => {
  // task_294: v1 and v2 files hold false withdrawals (a WithdrawnTo to the manager itself); a re-read only
  // adds, so the flows are dropped and read again — managers and changes are right and stay.
  it("re-reads the history of a version-1 ledger, keeping managers and changes but not flows", () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const flow = { block: "120", tx: `0x${"44".repeat(32)}`, kind: "deposit", currency: NATIVE, amount: "1" };
    writeFileSync(join(dir, "8453.json"), JSON.stringify({ version: 1, chainId: 8453, cursor: "999", managers: ["0xaa"], changes: {}, flows: { "0xaa": [flow] } }));
    const s = loadChainLedger(dir, 8453, 100n);
    expect(s.version).toBe(3);
    expect(s.cursor).toBe("99");
    expect(s.managers).toEqual(["0xaa"]);
    expect(s.flows).toEqual({});
  });

  it("re-reads the history of a version-2 ledger, keeping managers and changes but not flows", () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const flow = { block: "120", tx: `0x${"44".repeat(32)}`, kind: "withdraw", currency: NATIVE, amount: "1" };
    const change = { tx: `0x${"55".repeat(32)}`, order: 0, block: "110", liquidityDelta: "5", sqrtPriceX96: "7" };
    writeFileSync(
      join(dir, "8453.json"),
      JSON.stringify({ version: 2, chainId: 8453, cursor: "999", managers: ["0xaa"], changes: { "0xaa": [change] }, flows: { "0xaa": [flow] } }),
    );
    const s = loadChainLedger(dir, 8453, 100n);
    expect(s.version).toBe(3);
    expect(s.cursor).toBe("99");
    expect(s.managers).toEqual(["0xaa"]);
    expect(s.changes).toEqual({ "0xaa": [change] });
    expect(s.flows).toEqual({});
  });

  it("keeps a version-3 ledger as it is", () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const flow = { block: "120", tx: `0x${"44".repeat(32)}`, kind: "deposit", currency: NATIVE, amount: "1" };
    writeFileSync(join(dir, "8453.json"), JSON.stringify({ version: 3, chainId: 8453, cursor: "999", managers: ["0xaa"], changes: {}, flows: { "0xaa": [flow] } }));
    const s = loadChainLedger(dir, 8453, 100n);
    expect(s.cursor).toBe("999");
    expect(s.flows["0xaa"]).toEqual([flow]);
  });
});
