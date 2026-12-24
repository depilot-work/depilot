import { decodeEventLog, parseAbi, toEventSelector, type Address, type Hex } from "viem";
import { UniLensAbi } from "@abi/index";
import { POOL_SWAP } from "@/lib/data/segments";
import { poolIdOf } from "@/lib/planner/allocate";
import type { PoolKey } from "@/lib/types";

/**
 * The USD price of a currency at a past block, from logs only (task_300) — the price each deposit and
 * withdrawal of the ledger is valued at, so the manager's result can be told in dollars against what was
 * put in, not only against holding it.
 *
 * Logs, not historical state: Ethereum's primary RPC keeps no archive (`dcdea78`), and a number that some
 * chains have and others do not is worse than none. In this order:
 *   1. Chainlink — the feed one of the chain's managers' oracles has for the currency. Its answer at a
 *      block is the last AnswerUpdated of the feed's aggregators (every phase of the proxy) at or before
 *      it: an aggregator logs every new round, and a proxy only forwards to the aggregator of its phase.
 *   2. A stablecoin of the chain without a feed — $1.
 *   3. Through a pool — a pool of the chain's managers with the currency and a currency priced by 1–2:
 *      that one's price times the pool's, the pool's being its last Swap at or before the block.
 * None of them — undefined, and the caller shows that the price is missing rather than guessing one.
 */

export type FlowPrice = { priceUsd: number; source: "chainlink" | "stable" | "pool" };

export type Log = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number };
/** One eth_getLogs over [from, to]: the scanner's, so the range limit and error handling are the same. */
export type GetLogs = (args: Record<string, unknown>, from: bigint, to: bigint) => Promise<Log[]>;

export const NATIVE = "0x0000000000000000000000000000000000000000";
/** How far back a last-log search goes before it gives up. */
export const LAST_LOG_MAX_BLOCKS = 1_000_000n;

const ANSWER_UPDATED = toEventSelector("event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)");
const T_SWAP = toEventSelector(POOL_SWAP);
const PROXY_ABI = parseAbi([
  "function phaseId() view returns (uint16)",
  "function phaseAggregators(uint16) view returns (address)",
  "function aggregator() view returns (address)",
  "function decimals() view returns (uint8)",
]);
const ERC20_DECIMALS = parseAbi(["function decimals() view returns (uint8)"]);

const before = (a: Log, b: Log) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);

/**
 * The last log matching `args` at or before `upTo`, searching back in windows that grow from 200 blocks
 * up to `chunk`: a busy source is found in the first window, and one wide query over a busy contract is
 * slow (10,000 blocks of the PoolManager's swaps timed out at 20 s on Ethereum).
 */
export async function lastLog(logs: GetLogs, args: Record<string, unknown>, upTo: bigint, chunk: bigint, maxBlocks = LAST_LOG_MAX_BLOCKS): Promise<Log | undefined> {
  let hi = upTo;
  let span = 200n;
  let searched = 0n;
  while (hi >= 0n && searched < maxBlocks) {
    const lo = hi >= span - 1n ? hi - span + 1n : 0n;
    const found = (await logs(args, lo, hi)).sort(before).pop();
    if (found) return found;
    searched += hi - lo + 1n;
    if (lo === 0n) break;
    hi = lo - 1n;
    if (span < chunk) span = span * 5n > chunk ? chunk : span * 5n;
  }
  return undefined;
}

/** sqrtPriceX96 after the pool's last Swap at or before `upTo`. */
export async function lastSwapPrice(logs: GetLogs, poolManager: Address, poolId: Hex, upTo: bigint, chunk: bigint): Promise<bigint | undefined> {
  const l = await lastLog(logs, { address: poolManager, topics: [T_SWAP, poolId] }, upTo, chunk);
  if (!l) return undefined;
  const d = decodeEventLog({ abi: [POOL_SWAP], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
  return d.args.sqrtPriceX96 as bigint;
}

/** int256 from a 32-byte topic. */
const int256 = (t: Hex) => {
  const v = BigInt(t);
  return v >= 1n << 255n ? v - (1n << 256n) : v;
};

/**
 * USD per whole `c` given the pool's sqrtPriceX96 and USD per whole other currency. The pool's raw price
 * is currency1 base units per currency0 base unit.
 */
export function priceThroughPool(sqrtPriceX96: bigint, isCurrency0: boolean, dec0: number, dec1: number, otherUsd: number): number {
  const raw = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  const whole = raw * 10 ** (dec0 - dec1); // whole currency1 per whole currency0
  return isCurrency0 ? whole * otherUsd : whole > 0 ? otherUsd / whole : NaN;
}

export type PriceClient = { readContract(args: unknown): Promise<unknown> };

type Feed = { aggregators: Address[]; decimals: number };

export class HistoricalPrices {
  /** Currency → its Chainlink proxy, from the managers' oracles. */
  private readonly feeds = new Map<string, Address>();
  private readonly feedInfo = new Map<Address, Promise<Feed>>();
  /** Pools of the chain's managers: poolId → its two currencies. */
  private readonly pools = new Map<Hex, [string, string]>();
  private readonly decimals = new Map<string, number>([[NATIVE, 18]]);
  private readonly learnt = new Set<string>();
  private readonly memo = new Map<string, Promise<FlowPrice | undefined>>();
  private readonly stables: Set<string>;

  constructor(
    private readonly o: {
      client: PriceClient;
      logs: GetLogs;
      lens: Address;
      poolManager: Address;
      stables: readonly string[];
      chunk: bigint;
    },
  ) {
    this.stables = new Set(o.stables.map((s) => s.toLowerCase()));
  }

  /**
   * Read the feeds and pools of managers not read yet. Returns whether anything new was learnt — a
   * currency that had no price may have one now. A manager whose config cannot be read is tried again
   * on the next call.
   */
  async learn(managers: readonly string[]): Promise<boolean> {
    let grew = false;
    for (const m of managers) {
      if (this.learnt.has(m)) continue;
      let cfg: { managed: readonly { currency: string; decimals: number }[]; pools: readonly { key: PoolKey }[] };
      try {
        cfg = (await this.o.client.readContract({ address: this.o.lens, abi: UniLensAbi, functionName: "managerConfig", args: [m, []] })) as typeof cfg;
      } catch {
        continue;
      }
      for (const c of cfg.managed) this.decimals.set(c.currency.toLowerCase(), Number(c.decimals));
      for (const p of cfg.pools) {
        const id = poolIdOf(p.key).toLowerCase() as Hex;
        if (!this.pools.has(id)) {
          this.pools.set(id, [p.key.currency0.toLowerCase(), p.key.currency1.toLowerCase()]);
          grew = true;
        }
      }
      try {
        const st = (await this.o.client.readContract({ address: this.o.lens, abi: UniLensAbi, functionName: "oracleStatus", args: [m] })) as {
          feeds: readonly { currency: string; aggregator: string }[];
        };
        for (const f of st.feeds) {
          const c = f.currency.toLowerCase();
          if (f.aggregator.toLowerCase() === NATIVE || this.feeds.has(c)) continue;
          this.feeds.set(c, f.aggregator as Address);
          grew = true;
        }
      } catch {
        // no oracle on this manager (or an older one whose lens call reverts): its currencies may still
        // have a feed on another manager, or a pool
      }
      this.learnt.add(m);
    }
    if (grew) this.memo.clear(); // an earlier "no price" may have one now
    return grew;
  }

  async decimalsOf(currency: string): Promise<number> {
    const c = currency.toLowerCase();
    const known = this.decimals.get(c);
    if (known !== undefined) return known;
    const d = Number(await this.o.client.readContract({ address: c, abi: ERC20_DECIMALS, functionName: "decimals" }));
    this.decimals.set(c, d);
    return d;
  }

  /** USD per whole token of `currency` at `block`, or undefined when no source has it. */
  priceAt(currency: string, block: bigint): Promise<FlowPrice | undefined> {
    const key = `${currency.toLowerCase()}@${block}`;
    let p = this.memo.get(key);
    if (!p) {
      p = this.resolve(currency.toLowerCase(), block, true);
      // a failed call (the RPC) is not "no price": forget it, so the next pass asks again
      p.catch(() => this.memo.delete(key));
      this.memo.set(key, p);
    }
    return p;
  }

  private async resolve(c: string, block: bigint, throughPools: boolean): Promise<FlowPrice | undefined> {
    const proxy = this.feeds.get(c);
    if (proxy) {
      const usd = await this.chainlinkAt(proxy, block);
      if (usd !== undefined) return { priceUsd: usd, source: "chainlink" };
    }
    if (this.stables.has(c)) return { priceUsd: 1, source: "stable" };
    if (!throughPools) return undefined;
    // One step only: a currency priced through a pool does not price the next one — every step is
    // another pool's price, and the error compounds.
    for (const [id, [c0, c1]] of this.pools) {
      if (c0 !== c && c1 !== c) continue;
      const other = c0 === c ? c1 : c0;
      const o = await this.resolve(other, block, false);
      if (!o) continue;
      const sqrt = await lastSwapPrice(this.o.logs, this.o.poolManager, id, block, this.o.chunk);
      if (sqrt === undefined) continue;
      const usd = priceThroughPool(sqrt, c0 === c, await this.decimalsOf(c0), await this.decimalsOf(c1), o.priceUsd);
      if (usd > 0 && Number.isFinite(usd)) return { priceUsd: usd, source: "pool" };
    }
    return undefined;
  }

  private feed(proxy: Address): Promise<Feed> {
    let f = this.feedInfo.get(proxy);
    if (!f) {
      f = (async () => {
        const read = (functionName: string, args: unknown[] = []) => this.o.client.readContract({ address: proxy, abi: PROXY_ABI, functionName, args });
        const decimals = Number(await read("decimals"));
        let aggregators: Address[] = [];
        try {
          const phase = Number(await read("phaseId"));
          for (let i = 1; i <= phase; i++) {
            const a = (await read("phaseAggregators", [i])) as Address;
            if (a.toLowerCase() !== NATIVE) aggregators.push(a);
          }
        } catch {
          aggregators = [];
        }
        if (!aggregators.length) {
          // not a phased proxy: its current aggregator, or the feed itself
          aggregators = [((await read("aggregator").catch(() => proxy)) as Address) ?? proxy];
        }
        return { aggregators, decimals };
      })();
      f.catch(() => this.feedInfo.delete(proxy));
      this.feedInfo.set(proxy, f);
    }
    return f;
  }

  private async chainlinkAt(proxy: Address, block: bigint): Promise<number | undefined> {
    const { aggregators, decimals } = await this.feed(proxy);
    const l = await lastLog(this.o.logs, { address: aggregators, topics: [ANSWER_UPDATED] }, block, this.o.chunk);
    if (!l || !l.topics[1]) return undefined;
    const answer = int256(l.topics[1]);
    return answer > 0n ? Number(answer) / 10 ** decimals : undefined;
  }
}
