import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toEventSelector, type Address, type Hex } from "viem";
import { poolIdOf } from "@/lib/planner/allocate";
import { HistoricalPrices, lastLog, priceThroughPool, type GetLogs, type Log } from "./prices";
import { flowsUsd } from "./answer";
import { LedgerScanner } from "./scanner";

const ANSWER_UPDATED = toEventSelector("event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)");
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const NATIVE = "0x0000000000000000000000000000000000000000";
const UNI = "0xfa7f8980b0f1e64a2062791cc3b0871572f1f7f0";
const ETHFI = "0x7189fb5b6504bbff6a852b13b7b82a3c118fdc27";
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const LENS = "0x15e2f43954e7c32044363b19ea64bb290f85bdbe" as Address;
const PM = "0x360e68faccca8ca495c1b759fd9eee466db9fb32" as Address;
const PROXY = "0x639fe6ab55c921f74e7fac1ee960c0b6293ba612" as Address;
const AGG1 = "0x00000000000000000000000000000000000000a1" as Address;
const AGG2 = "0xd827123d014578c965f6c9d87a641ec05faa5501" as Address;
// The real manager of task_300 and its one deposit: 0.99 ETH at block 522398052 of Arbitrum.
const MANAGER = "0x5bade790684b189febcdb4f097139cc3a1d78918";
const DEPOSIT_BLOCK = 522398052n;

const word = (v: bigint) => `0x${(v < 0n ? (1n << 256n) + v : v).toString(16).padStart(64, "0")}` as Hex;
const answerLog = (address: Address, answer: bigint, block: bigint, logIndex = 0): Log => ({
  address,
  topics: [ANSWER_UPDATED, word(answer), word(1n)],
  data: word(0n),
  blockNumber: block,
  transactionHash: `0x${"aa".repeat(32)}`,
  logIndex,
});

const ETH_UNI_KEY = { currency0: NATIVE, currency1: UNI, fee: 3000, tickSpacing: 60, hooks: NATIVE } as never;
const ETHFI_ETH_KEY = { currency0: NATIVE, currency1: ETHFI, fee: 3000, tickSpacing: 60, hooks: NATIVE } as never;

/** A chain with the ETH/USD feed's two phases, and logs served from a list. */
function chain(opts: { logs?: Log[]; feeds?: { currency: string; aggregator: string }[]; pools?: unknown[]; failLogs?: boolean }) {
  const calls: { args: Record<string, unknown>; from: bigint; to: bigint }[] = [];
  const logs: GetLogs = async (args, from, to) => {
    calls.push({ args, from, to });
    if (opts.failLogs) throw new Error("rate limited");
    const addrs = [args.address].flat().map((a) => String(a).toLowerCase());
    const topics = args.topics as (string | null)[];
    return (opts.logs ?? []).filter(
      (l) => addrs.includes(l.address.toLowerCase()) && l.topics[0] === topics[0] && (topics[1] == null || l.topics[1] === topics[1]) && l.blockNumber >= from && l.blockNumber <= to,
    );
  };
  const client = {
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }) => {
      if (functionName === "managerConfig")
        return { managed: [{ currency: NATIVE, decimals: 18 }, { currency: UNI, decimals: 18 }], pools: opts.pools ?? [{ key: ETH_UNI_KEY }] };
      if (functionName === "oracleStatus") return { feeds: opts.feeds ?? [{ currency: NATIVE, aggregator: PROXY }] };
      if (address.toLowerCase() === PROXY && functionName === "decimals") return 8;
      if (functionName === "phaseId") return 2;
      if (functionName === "phaseAggregators") return (args as number[])[0] === 1 ? AGG1 : AGG2;
      if (functionName === "decimals") return address.toLowerCase() === USDC ? 6 : 18;
      throw new Error(`unexpected ${functionName}`);
    },
  };
  const prices = new HistoricalPrices({ client, logs, lens: LENS, poolManager: PM, stables: [USDC], chunk: 10_000n });
  return { prices, calls, client, logs };
}

describe("lastLog", () => {
  it("widens the window 200 → 1,000 → 5,000 → 10,000 blocks and returns the latest match at or before the block", async () => {
    const { logs, calls } = chain({ logs: [answerLog(AGG2, 1n, 990_000n), answerLog(AGG2, 2n, 993_000n, 1), answerLog(AGG2, 3n, 993_000n, 4)] });
    const l = await lastLog(logs, { address: [AGG2], topics: [ANSWER_UPDATED] }, 1_000_000n, 10_000n);
    expect(BigInt(l!.topics[1])).toBe(3n); // same block: the later log index wins
    expect(calls.map((c) => c.to - c.from + 1n)).toEqual([200n, 1_000n, 5_000n, 10_000n]);
    expect(calls[0].to).toBe(1_000_000n);
  });

  it("gives up after the search limit instead of reading the chain back to genesis", async () => {
    const { logs, calls } = chain({});
    expect(await lastLog(logs, { address: [AGG2], topics: [ANSWER_UPDATED] }, 5_000_000n, 10_000n, 50_000n)).toBeUndefined();
    expect(calls.reduce((a, c) => a + (c.to - c.from + 1n), 0n)).toBeLessThan(60_000n);
  });

  it("stops at block 0", async () => {
    const { logs, calls } = chain({});
    expect(await lastLog(logs, { address: [AGG2], topics: [ANSWER_UPDATED] }, 500n, 10_000n)).toBeUndefined();
    expect(calls.at(-1)!.from).toBe(0n);
  });
});

describe("HistoricalPrices", () => {
  it("prices native ETH by the feed's last AnswerUpdated before the deposit, over every phase of the proxy", async () => {
    // Chainlink ETH/USD on Arbitrum, the round before the deposit of task_300: 2238.83892072.
    const { prices, calls } = chain({
      logs: [answerLog(AGG2, 223683892072n, DEPOSIT_BLOCK - 5_000n), answerLog(AGG2, 223883892072n, DEPOSIT_BLOCK - 487n), answerLog(AGG2, 224000000000n, DEPOSIT_BLOCK + 1n)],
    });
    await prices.learn([MANAGER]);
    expect(await prices.priceAt(NATIVE, DEPOSIT_BLOCK)).toEqual({ priceUsd: 2238.83892072, source: "chainlink" });
    expect((calls[0].args.address as string[]).map((a) => a.toLowerCase())).toEqual([AGG1, AGG2]);
  });

  it("finds a round of an earlier phase of the proxy", async () => {
    const { prices } = chain({ logs: [answerLog(AGG1, 150000000000n, 900n)] });
    await prices.learn([MANAGER]);
    expect((await prices.priceAt(NATIVE, 1_000n))?.priceUsd).toBe(1500);
  });

  it("takes a stablecoin without a feed at $1", async () => {
    const { prices } = chain({});
    await prices.learn([MANAGER]);
    expect(await prices.priceAt(USDC, DEPOSIT_BLOCK)).toEqual({ priceUsd: 1, source: "stable" });
  });

  it("prices a currency without a feed through the manager's pool with one that has one", async () => {
    // ETH/UNI, sqrtPriceX96 of the deposit's moment (≈ 319.4 UNI per ETH) at ETH $2,238.84 → UNI ≈ $7.01.
    const sqrt = 1416020168827434816988089645211n;
    const swap: Log = {
      address: PM,
      topics: [SWAP, poolIdOf(ETH_UNI_KEY), word(1n)],
      data: `0x${[1n, -1n, sqrt, 1n, 57000n, 3000n].map((v) => word(v).slice(2)).join("")}`,
      blockNumber: DEPOSIT_BLOCK - 10n,
      transactionHash: `0x${"bb".repeat(32)}`,
      logIndex: 0,
    };
    const { prices } = chain({ logs: [answerLog(AGG2, 223883892072n, DEPOSIT_BLOCK - 487n), swap] });
    await prices.learn([MANAGER]);
    const uni = await prices.priceAt(UNI, DEPOSIT_BLOCK);
    expect(uni?.source).toBe("pool");
    expect(uni!.priceUsd).toBeCloseTo(2238.83892072 / ((Number(sqrt) / 2 ** 96) ** 2), 6);
    expect(uni!.priceUsd).toBeGreaterThan(6.9);
    expect(uni!.priceUsd).toBeLessThan(7.1);
  });

  it("prices only one step through pools — a currency priced through a pool does not price the next", async () => {
    // ETHFI's only pool is with ETH, and ETH here has no feed: no price, not a guess.
    const { prices } = chain({ feeds: [], pools: [{ key: ETHFI_ETH_KEY }, { key: ETH_UNI_KEY }] });
    await prices.learn([MANAGER]);
    expect(await prices.priceAt(ETHFI, DEPOSIT_BLOCK)).toBeUndefined();
  });

  it("asks again after a failed RPC call instead of remembering it as no price", async () => {
    const c = chain({ failLogs: true });
    await c.prices.learn([MANAGER]);
    await expect(c.prices.priceAt(NATIVE, DEPOSIT_BLOCK)).rejects.toThrow("rate limited");
    await new Promise((r) => setTimeout(r, 0));
    await expect(c.prices.priceAt(NATIVE, DEPOSIT_BLOCK)).rejects.toThrow("rate limited");
    expect(c.calls.length).toBe(2);
  });

  it("learns a manager once, and again only after its config could not be read", async () => {
    let reads = 0;
    const { prices, client } = chain({});
    const read = client.readContract;
    let fail = true;
    client.readContract = async (a) => {
      if (a.functionName === "managerConfig") {
        reads++;
        if (fail) throw new Error("rpc down");
      }
      return read(a);
    };
    expect(await prices.learn([MANAGER])).toBe(false);
    fail = false;
    expect(await prices.learn([MANAGER])).toBe(true);
    expect(await prices.learn([MANAGER])).toBe(false);
    expect(reads).toBe(2);
  });
});

describe("priceThroughPool", () => {
  it("reads the pool price both ways and scales by the decimal gap", () => {
    // 1 whole currency0 (18 dec) = 2,000 whole currency1 (6 dec): raw = 2000·1e6/1e18.
    const sqrt = BigInt(Math.round(Math.sqrt(2000 * 1e6 / 1e18) * 2 ** 96));
    expect(priceThroughPool(sqrt, true, 18, 6, 1)).toBeCloseTo(2000, 6);
    expect(priceThroughPool(sqrt, false, 18, 6, 2000)).toBeCloseTo(1, 9);
  });
});

describe("flowsUsd", () => {
  const f = (kind: "deposit" | "withdraw", currency: string, valueUsd?: number) => ({ block: "1", tx: "0x01" as Hex, kind, currency, amount: "1", valueUsd });

  it("sums deposits and withdrawals at their own time", () => {
    expect(flowsUsd([f("deposit", NATIVE, 2216.45), f("deposit", USDC, 100), f("withdraw", USDC, 40)])).toEqual({ flowsUsd: { deposited: 2316.45, withdrawn: 40 }, unpriced: [] });
  });

  it("gives no total with a hole in it — it names what has no price instead", () => {
    expect(flowsUsd([f("deposit", NATIVE, 2216.45), f("deposit", UNI), f("withdraw", UNI)])).toEqual({ unpriced: [UNI] });
  });

  it("is zero for a manager nobody deposited to", () => {
    expect(flowsUsd([])).toEqual({ flowsUsd: { deposited: 0, withdrawn: 0 }, unpriced: [] });
  });
});

describe("LedgerScanner.priceFlows", () => {
  it("prices the recorded deposit at its block and keeps the price on disk", async () => {
    const c = chain({ logs: [answerLog(AGG2, 223883892072n, DEPOSIT_BLOCK - 487n)] });
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const s = new LedgerScanner({ chainId: 42161, client: { ...c.client, request: async ({ params: [q] }: { params: [Record<string, string>] }) => c.logs(q, BigInt(q.fromBlock), BigInt(q.toBlock)) } as never, dir });
    s.state.managers = [MANAGER];
    s.state.flows[MANAGER] = [{ block: DEPOSIT_BLOCK.toString(), tx: `0x${"cc".repeat(32)}`, kind: "deposit", currency: NATIVE, amount: "990000000000000000" }];
    expect(await s.priceFlows()).toBe(1);
    const flow = s.state.flows[MANAGER][0];
    expect(flow).toMatchObject({ priceUsd: 2238.83892072, priceSource: "chainlink" });
    expect(flow.valueUsd).toBeCloseTo(2216.45, 2);
    // priced once: the next pass does not ask again
    const before = c.calls.length;
    expect(await s.priceFlows()).toBe(0);
    expect(c.calls.length).toBe(before);
    const again = new LedgerScanner({ chainId: 42161, client: c.client as never, dir });
    expect(again.state.flows[MANAGER][0].valueUsd).toBeCloseTo(2216.45, 2);
  });

  it("keeps the scan's error apart: a failed price never shows as a scan error", async () => {
    const c = chain({ failLogs: true });
    const s = new LedgerScanner({ chainId: 42161, client: { ...c.client, request: async () => { throw new Error("HTTP 429 https://arb.example/secretkey/"); } } as never, dir: mkdtempSync(join(tmpdir(), "ledger-")) });
    s.state.managers = [MANAGER];
    s.state.flows[MANAGER] = [{ block: "100", tx: "0x01", kind: "deposit", currency: NATIVE, amount: "1" }];
    expect(await s.priceFlows()).toBe(0);
    expect(s.lastPriceError).toBeDefined();
    expect(s.lastPriceError).not.toContain("secretkey");
    expect(s.lastError).toBeUndefined();
    expect(s.state.flows[MANAGER][0].priceUsd).toBeUndefined();
  });
});
