import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodeEventLog, parseAbiItem, toEventSelector, type Address, type Hex } from "viem";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import { redactUrls } from "../../mcp/json.js";
import { changesFromReceipt, MODIFY_LIQUIDITY, POOL_SWAP, type LiquidityChange, type RawLog } from "@/lib/data/segments";
import { stablecoinsFor } from "@config/stablecoins";
import { HistoricalPrices, lastSwapPrice, NATIVE, type FlowPrice, type Log } from "./prices.js";

/**
 * The manager ledger (task_289): every liquidity change of every unisafe manager on a chain, and every
 * deposit and withdrawal, read once from the logs and kept on disk.
 *
 * One scanner per chain, not one scan per manager per click: the RPCs cap eth_getLogs at 10,000 blocks
 * on Base, Arbitrum and Unichain, so a scan per manager costs ~35 calls per day of its age on Arbitrum
 * every time somebody asks. Here every chunk is read once for ALL managers (topic OR-lists), from the
 * factory's deployment onwards, and then only the tail. Mined logs never change, so nothing is re-read.
 *
 * Per chunk, in this order (a manager can be created and used inside one chunk):
 *   1. the factory's EnvelopV2Deployment — the managers;
 *   2. PoolManager ModifyLiquidity with sender ∈ managers — then each such transaction's receipt, for
 *      the Swap that priced it, and StateView.getSlot0 at block − 1 when there was none;
 *   3. ERC-20 Transfer with to ∈ managers, not from the PoolManager — the token deposits;
 *   4. the managers' own EtherReceived (not from the PoolManager) and WithdrawnTo to anyone but the
 *      manager itself (task_294: "close to Manager" and "Swap idle" withdraw to the manager — the money
 *      stays inside, so it is not a withdrawal);
 *   5. withdrawals without WithdrawnTo — the owner escape hatch (task_290): ERC-20 Transfer from a
 *      manager not to the PoolManager, and the managers' EtherBalanceChanged; see outflowsFromReceipt.
 * The cursor moves only after the whole chunk was read and saved. A failed call throws and the same
 * chunk is tried again on the next tick — an empty answer from a failing provider is never "no events".
 */

const ENVELOP_DEPLOYMENT = parseAbiItem(
  "event EnvelopV2Deployment(address indexed proxy, address indexed implementation, uint256 envelopOracleType)",
);
const ERC20_TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const ETHER_RECEIVED = parseAbiItem("event EtherReceived(uint256 indexed balance, uint256 indexed txValue, address indexed txSender)");
const WITHDRAWN_TO = parseAbiItem("event WithdrawnTo(address indexed recipient, address indexed stable, uint256 amount)");
const ETHER_BALANCE_CHANGED = parseAbiItem(
  "event EtherBalanceChanged(uint256 indexed balanceBefore, uint256 indexed balanceAfter, uint256 indexed txValue, address txSender)",
);
const PROTOCOL_FEE_TAKEN = parseAbiItem("event ProtocolFeeTaken(address indexed currency, uint256 amount)");
const ALLOCATED = parseAbiItem("event Allocated(uint256 legs)");
const REINVESTED = parseAbiItem("event Reinvested(bytes32 indexed salt, uint128 addedLiquidity)");
const GET_SLOT0 = parseAbiItem(
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
);

const T_DEPLOY = toEventSelector(ENVELOP_DEPLOYMENT);
const T_MODIFY = toEventSelector(MODIFY_LIQUIDITY);
const T_SWAP = toEventSelector(POOL_SWAP);
const T_TRANSFER = toEventSelector(ERC20_TRANSFER);
const T_ETHER = toEventSelector(ETHER_RECEIVED);
const T_WITHDRAWN = toEventSelector(WITHDRAWN_TO);
const T_ETHER_BALANCE = toEventSelector(ETHER_BALANCE_CHANGED);
const T_FEE = toEventSelector(PROTOCOL_FEE_TAKEN);
const T_ALLOCATED = toEventSelector(ALLOCATED);
const T_REINVESTED = toEventSelector(REINVESTED);

/**
 * State format. 2 (task_290): withdrawals through the owner escape hatch are read too. 3 (task_294): a
 * WithdrawnTo to the manager itself is not a withdrawal — v1 and v2 files hold such false withdrawals,
 * so their flows are dropped and the history is re-read from the start (managers and changes stay).
 */
const LEDGER_VERSION = 3;

export { NATIVE };

export type Flow = {
  block: string;
  tx: Hex;
  kind: "deposit" | "withdraw";
  currency: string;
  amount: string;
  from?: string;
  /** USD per whole token at `block` (task_300) — set by the pricing pass, absent until it ran. */
  priceUsd?: number;
  /** `amount` at `priceUsd`. */
  valueUsd?: number;
  priceSource?: FlowPrice["source"];
};
export type StoredChange = Omit<LiquidityChange, "block" | "liquidityDelta" | "sqrtPriceX96"> & {
  block: string;
  liquidityDelta: string;
  sqrtPriceX96: string;
};

export type ChainLedger = {
  version: typeof LEDGER_VERSION;
  chainId: number;
  /** Last block read completely. */
  cursor: string;
  managers: string[];
  changes: Record<string, StoredChange[]>;
  flows: Record<string, Flow[]>;
};

export type LedgerClient = {
  getBlockNumber(): Promise<bigint>;
  /** Raw JSON-RPC: viem's getLogs takes decoded `args`, not the topic OR-lists this scanner needs. */
  request(args: { method: "eth_getLogs"; params: [Record<string, unknown>] }): Promise<unknown>;
  getTransactionReceipt(args: { hash: Hex }): Promise<unknown>;
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
  readContract(args: unknown): Promise<unknown>;
};


export type ScannerOptions = {
  chainId: number;
  client: LedgerClient;
  dir: string;
  /** Blocks per getLogs. 10,000 is what the range-limited RPCs accept. */
  chunk?: bigint;
  /** Blocks behind the head left unread, so a reorg cannot rewrite what was saved. */
  confirmations?: bigint;
  /** Chunks per tick, so a backfill does not hold the RPC for minutes at a stretch. */
  chunksPerTick?: number;
  /** Managers per topic OR-list; longer lists are split into several queries. */
  topicBatch?: number;
  log?: (s: string) => void;
};

const pad = (a: string) => `0x${a.toLowerCase().replace(/^0x/, "").padStart(64, "0")}` as Hex;
const unpad = (t: Hex) => `0x${t.slice(-40)}`.toLowerCase();

export function ledgerFile(dir: string, chainId: number) {
  return join(dir, `${chainId}.json`);
}

export function loadChainLedger(dir: string, chainId: number, startBlock: bigint): ChainLedger {
  try {
    const s = JSON.parse(readFileSync(ledgerFile(dir, chainId), "utf8")) as Omit<ChainLedger, "version"> & { version: number };
    if (s.version === LEDGER_VERSION && s.chainId === chainId) return s as ChainLedger;
    // v1 never read the escape-hatch withdrawals (task_290); v1 and v2 counted a WithdrawnTo to the manager
    // itself as a withdrawal (task_294): read the whole history again, the same way as the first backfill.
    // The flows go — a re-read only adds, it would never remove the false ones. Managers and changes are
    // right and stay (a recorded change is not re-priced). Until the re-read catches up the answer is "scanning".
    if ((s.version === 1 || s.version === 2) && s.chainId === chainId)
      return { ...s, version: LEDGER_VERSION, cursor: (startBlock - 1n).toString(), flows: {} };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return { version: LEDGER_VERSION, chainId, cursor: (startBlock - 1n).toString(), managers: [], changes: {}, flows: {} };
}

function save(dir: string, s: ChainLedger) {
  const file = ledgerFile(dir, s.chainId);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, "w", 0o644);
  try {
    writeSync(fd, JSON.stringify(s));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export class LedgerScanner {
  readonly chainId: number;
  state: ChainLedger;
  private readonly o: Required<Omit<ScannerOptions, "log">> & { log: (s: string) => void };
  private readonly factory?: Address;
  private readonly poolManager?: Address;
  private readonly stateView?: Address;
  private running = false;
  /** Last error, for the health line; cleared by a successful tick. */
  lastError?: string;
  /** Prices of deposits and withdrawals at their block (task_300); absent without a lens. */
  private readonly prices?: HistoricalPrices;
  /** Flows no source could price, in this process — asked again once a manager brings new feeds or pools. */
  private readonly unpriceable = new Set<string>();
  /** Last pricing error, for the health line — apart from the scan's: a missing price never holds the cursor. */
  lastPriceError?: string;

  constructor(opts: ScannerOptions) {
    const d = deploymentAddresses(opts.chainId) as { factory?: Address; poolManager?: Address; stateView?: Address };
    this.factory = d.factory;
    this.poolManager = d.poolManager;
    this.stateView = d.stateView;
    this.chainId = opts.chainId;
    this.o = {
      chunk: 10_000n,
      confirmations: 5n,
      chunksPerTick: 50,
      topicBatch: 100,
      log: () => {},
      ...opts,
    } as ScannerOptions & Required<Omit<ScannerOptions, "log">> & { log: (s: string) => void };
    const start = BigInt((deploymentFromBlock(opts.chainId) ?? 0) as number);
    this.state = loadChainLedger(opts.dir, opts.chainId, start);
    const lens = (d as { lens?: Address }).lens;
    if (lens && this.poolManager) {
      this.prices = new HistoricalPrices({
        client: this.o.client,
        logs: (args, from, to) => this.logs(args, from, to),
        lens,
        poolManager: this.poolManager,
        stables: (stablecoinsFor(opts.chainId) ?? []) as readonly string[],
        chunk: this.o.chunk,
      });
    }
  }

  /** A flow the pricing pass tried and no source could price (not one it has not reached yet). */
  isUnpriceable(f: Flow): boolean {
    return f.priceUsd === undefined && this.unpriceable.has(flowKey(f));
  }

  /**
   * Price up to `limit` flows that have no price yet, at their own block, and save. Separate from the
   * scan: it never moves or holds the cursor, and a flow it cannot price now is tried again later.
   */
  async priceFlows(limit = 50): Promise<number> {
    if (!this.prices || this.running) return 0;
    this.running = true;
    let priced = 0;
    try {
      if (await this.prices.learn(this.state.managers)) this.unpriceable.clear();
      outer: for (const list of Object.values(this.state.flows)) {
        for (const f of list) {
          if (f.priceUsd !== undefined) continue;
          const key = flowKey(f);
          if (this.unpriceable.has(key)) continue;
          if (priced >= limit) break outer;
          const p = await this.prices.priceAt(f.currency, BigInt(f.block));
          if (!p) {
            this.unpriceable.add(key);
            continue;
          }
          const dec = await this.prices.decimalsOf(f.currency);
          f.priceUsd = p.priceUsd;
          f.priceSource = p.source;
          f.valueUsd = (Number(BigInt(f.amount)) / 10 ** dec) * p.priceUsd;
          priced++;
        }
      }
      this.lastPriceError = undefined;
    } catch (e) {
      const err = e as { shortMessage?: string; message?: string };
      this.lastPriceError = redactUrls(String(err.shortMessage ?? err.message ?? "error")).slice(0, 160);
      this.o.log(`[ledger ${this.chainId} prices] ${this.lastPriceError}`);
    } finally {
      // what was priced before an error is kept
      if (priced) save(this.o.dir, this.state);
      this.running = false;
    }
    return priced;
  }

  get usable() {
    return !!this.factory && !!this.poolManager && !!this.stateView;
  }

  /** Read up to `chunksPerTick` chunks. Returns whether the head was reached. */
  async tick(): Promise<boolean> {
    if (!this.usable || this.running) return false;
    this.running = true;
    try {
      const head = (await this.o.client.getBlockNumber()) - this.o.confirmations;
      for (let i = 0; i < this.o.chunksPerTick; i++) {
        const from = BigInt(this.state.cursor) + 1n;
        if (from > head) {
          this.lastError = undefined;
          return true;
        }
        const to = from + this.o.chunk - 1n > head ? head : from + this.o.chunk - 1n;
        await this.readChunk(from, to);
        this.state.cursor = to.toString();
        save(this.o.dir, this.state);
      }
      this.lastError = undefined;
      return false;
    } catch (e) {
      // viem joins `URL: …` into the message, and the RPC URL carries the provider key: keep the short
      // message only, with any URL cut to its host. This text is served on /v2/ledger/status.
      const err = e as { shortMessage?: string; message?: string };
      this.lastError = redactUrls(String(err.shortMessage ?? err.message ?? "error")).slice(0, 160);
      this.o.log(`[ledger ${this.chainId}] ${this.lastError}`);
      return false;
    } finally {
      this.running = false;
    }
  }

  private async logs(args: Record<string, unknown>, from: bigint, to: bigint): Promise<Log[]> {
    const raw = (await this.o.client.request({
      method: "eth_getLogs",
      params: [{ ...args, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }],
    })) as { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex; logIndex: Hex }[];
    if (!Array.isArray(raw)) throw new Error("eth_getLogs: not a list");
    return raw.map((l) => ({ ...l, blockNumber: BigInt(l.blockNumber), logIndex: Number(l.logIndex) }));
  }

  private batches(): Hex[][] {
    const all = this.state.managers.map(pad);
    const out: Hex[][] = [];
    for (let i = 0; i < all.length; i += this.o.topicBatch) out.push(all.slice(i, i + this.o.topicBatch));
    return out;
  }

  private async readChunk(from: bigint, to: bigint) {
    const s = this.state;
    const known = new Set(s.managers);
    for (const l of await this.logs({ address: this.factory, topics: [T_DEPLOY] }, from, to)) {
      const m = unpad(l.topics[1]);
      if (!known.has(m)) {
        known.add(m);
        s.managers.push(m);
      }
    }
    if (!s.managers.length) return;
    const pm = this.poolManager!.toLowerCase();

    // 2. liquidity changes → receipts
    const txs = new Map<Hex, bigint>();
    for (const batch of this.batches()) {
      for (const l of await this.logs({ address: this.poolManager, topics: [T_MODIFY, null, batch] }, from, to)) {
        txs.set(l.transactionHash, l.blockNumber);
      }
    }
    // A re-read of the history (a format upgrade) does not fetch and price again what is already recorded:
    // one receipt's changes are all saved together.
    const recorded = new Set(Object.values(s.changes).flatMap((l) => l.map((c) => c.tx)));
    for (const [hash, block] of [...txs].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))) {
      if (recorded.has(hash)) continue;
      const r = (await this.o.client.getTransactionReceipt({ hash })) as {
        blockNumber: bigint;
        transactionIndex: number;
        transactionHash: Hex;
        logs: RawLog[];
      };
      const time = Number((await this.o.client.getBlock({ blockNumber: block })).timestamp);
      const prices = new Map<string, bigint>();
      const priceBefore = async (poolId: Hex) => {
        let p = prices.get(poolId);
        if (p === undefined) {
          try {
            const slot0 = (await this.o.client.readContract({
              address: this.stateView,
              abi: [GET_SLOT0],
              functionName: "getSlot0",
              args: [poolId],
              blockNumber: block - 1n,
            })) as readonly [bigint, number, number, number];
            p = slot0[0];
          } catch {
            // No archive state on this RPC (Ethereum's primary keeps only recent state). The price at the
            // end of block − 1 is the last Swap of the pool up to it — only swaps move a pool's price.
            const last = await lastSwapPrice((args, f, t) => this.logs(args, f, t), this.poolManager!, poolId, block - 1n, this.o.chunk);
            if (last === undefined) throw new Error(`no price for pool ${poolId.slice(0, 10)} before block ${block - 1n}`);
            p = last;
          }
          prices.set(poolId, p);
        }
        return p;
      };
      // One receipt can hold several managers' changes (an operator batching); keep each under its own.
      for (const m of new Set(
        r.logs
          .filter((l) => l.address.toLowerCase() === pm && l.topics[0]?.toLowerCase() === T_MODIFY.toLowerCase())
          .map((l) => unpad(l.topics[2])),
      )) {
        if (!known.has(m)) continue;
        const changes = await changesFromReceipt(r, m as Address, this.poolManager!, priceBefore, time);
        const list = (s.changes[m] ??= []);
        for (const c of changes) {
          if (list.some((x) => x.tx === c.tx && x.order === c.order)) continue;
          list.push({ ...c, block: c.block.toString(), liquidityDelta: c.liquidityDelta.toString(), sqrtPriceX96: c.sqrtPriceX96.toString() });
        }
      }
    }

    // 3. token deposits: ERC-20 transfers to a manager, except the PoolManager settling a take.
    for (const batch of this.batches()) {
      for (const l of await this.logs({ topics: [T_TRANSFER, null, batch] }, from, to)) {
        if (l.topics.length !== 3) continue; // ERC-721 Transfer (the manager NFT itself) has a third indexed topic
        const fromAddr = unpad(l.topics[1]);
        const m = unpad(l.topics[2]);
        if (fromAddr === pm || !known.has(m)) continue;
        addFlow(s, m, { block: l.blockNumber.toString(), tx: l.transactionHash, kind: "deposit", currency: l.address.toLowerCase(), amount: BigInt(l.data).toString(), from: fromAddr });
      }
    }

    // 4. native deposits and withdrawTo, from the managers' own events.
    // Transactions that may hold a withdrawal without WithdrawnTo (the owner escape hatch, step 5).
    const outTxs = new Map<Hex, bigint>();
    const addrs = s.managers;
    for (let i = 0; i < addrs.length; i += this.o.topicBatch) {
      const address = addrs.slice(i, i + this.o.topicBatch);
      for (const l of await this.logs({ address, topics: [[T_ETHER, T_WITHDRAWN, T_ETHER_BALANCE]] }, from, to)) {
        const m = l.address.toLowerCase();
        try {
          if (l.topics[0].toLowerCase() === T_ETHER_BALANCE.toLowerCase()) {
            if (known.has(m)) outTxs.set(l.transactionHash, l.blockNumber);
          } else if (l.topics[0].toLowerCase() === T_ETHER.toLowerCase()) {
            const d = decodeEventLog({ abi: [ETHER_RECEIVED], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
            const sender = (d.args.txSender as string).toLowerCase();
            if (sender === pm) continue;
            addFlow(s, m, { block: l.blockNumber.toString(), tx: l.transactionHash, kind: "deposit", currency: NATIVE, amount: (d.args.txValue as bigint).toString(), from: sender });
          } else {
            const d = decodeEventLog({ abi: [WITHDRAWN_TO], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
            // To the manager itself ("close to Manager", "Swap idle") the money stays inside: not a
            // withdrawal (task_294). To another manager it is one — and a deposit there (step 3).
            if ((d.args.recipient as string).toLowerCase() === m) continue;
            addFlow(s, m, { block: l.blockNumber.toString(), tx: l.transactionHash, kind: "withdraw", currency: (d.args.stable as string).toLowerCase(), amount: (d.args.amount as bigint).toString() });
          }
        } catch {
          // a log that does not decode as what its topic says — skip
        }
      }
    }

    // 5. withdrawals that carry no WithdrawnTo: the owner escape hatch (executeEncodedTxBatch), which the
    // app's "Withdraw idle" uses — a raw ERC-20 transfer, or native value under EtherBalanceChanged. The
    // candidates are the manager's ERC-20 transfers out to anyone but the PoolManager, and its native
    // balance changes; each candidate transaction's receipt decides (they are few).
    for (const batch of this.batches()) {
      for (const l of await this.logs({ topics: [T_TRANSFER, batch] }, from, to)) {
        if (l.topics.length !== 3) continue; // the manager NFT's own ERC-721 Transfer
        if (unpad(l.topics[2]) === pm || !known.has(unpad(l.topics[1]))) continue;
        outTxs.set(l.transactionHash, l.blockNumber);
      }
    }
    for (const [hash, block] of outTxs) {
      const r = (await this.o.client.getTransactionReceipt({ hash })) as { logs: RawLog[] };
      for (const [m, f] of outflowsFromReceipt(r.logs, known, pm)) {
        addFlow(s, m, { block: block.toString(), tx: hash, kind: "withdraw", currency: f.currency, amount: f.amount.toString() });
      }
    }
  }
}

const isTopic = (l: RawLog, t: Hex) => l.topics[0]?.toLowerCase() === t.toLowerCase();
/** A one-word uint, or undefined for a log that does not hold one (a non-standard token) — skipped, never thrown. */
const uint = (h: Hex | undefined) => (h && /^0x[0-9a-fA-F]{1,64}$/.test(h) ? BigInt(h) : undefined);

/**
 * Withdrawals in one transaction that carry no WithdrawnTo (task_290), per manager:
 *  - an ERC-20 Transfer from the manager to anyone but the PoolManager (that is a swap's or a
 *    liquidity add's settlement), except one that pays a ProtocolFeeTaken of the same currency and
 *    amount (the protocol's share is a real cost and stays in "vs holding"), and none at all in a
 *    transaction with the manager's WithdrawnTo (withdrawTo transfers too — counted once, by step 4);
 *  - the drop of the native balance an EtherBalanceChanged reports (before + txValue − after), less the
 *    native protocol fee, in a transaction without the manager's Allocated, Reinvested or WithdrawnTo
 *    and without its own ModifyLiquidity or Swap on the PoolManager — the ones that move native for
 *    liquidity, not to the owner.
 */
export function outflowsFromReceipt(logs: readonly RawLog[], managers: ReadonlySet<string>, poolManager: string) {
  const pm = poolManager.toLowerCase();
  const out: [string, { currency: string; amount: bigint }][] = [];
  const own = (m: string) => logs.filter((l) => l.address.toLowerCase() === m);
  const involved = new Set<string>();
  for (const l of logs) {
    if (isTopic(l, T_TRANSFER) && l.topics.length === 3 && managers.has(unpad(l.topics[1]))) involved.add(unpad(l.topics[1]));
    else if (isTopic(l, T_ETHER_BALANCE) && managers.has(l.address.toLowerCase())) involved.add(l.address.toLowerCase());
  }
  for (const m of involved) {
    const mine = own(m);
    if (mine.some((l) => isTopic(l, T_WITHDRAWN))) continue;
    // protocol fees of this transaction, per currency: amounts not yet matched to a transfer
    const fees = new Map<string, bigint[]>();
    for (const l of mine) {
      if (!isTopic(l, T_FEE) || l.topics.length < 2) continue;
      const c = unpad(l.topics[1]);
      const a = uint(l.data);
      if (a !== undefined) (fees.get(c) ?? fees.set(c, []).get(c)!).push(a);
    }
    const takeFee = (c: string, amount: bigint) => {
      const list = fees.get(c);
      const i = list?.indexOf(amount) ?? -1;
      if (i < 0) return false;
      list!.splice(i, 1);
      return true;
    };

    for (const l of logs) {
      if (!isTopic(l, T_TRANSFER) || l.topics.length !== 3 || unpad(l.topics[1]) !== m || unpad(l.topics[2]) === pm) continue;
      const currency = l.address.toLowerCase();
      const amount = uint(l.data);
      if (!amount || takeFee(currency, amount)) continue;
      out.push([m, { currency, amount }]);
    }

    const touchesPool = logs.some(
      (l) => l.address.toLowerCase() === pm && (isTopic(l, T_MODIFY) || isTopic(l, T_SWAP)) && l.topics.length >= 3 && unpad(l.topics[2]) === m,
    );
    if (touchesPool || mine.some((l) => isTopic(l, T_ALLOCATED) || isTopic(l, T_REINVESTED))) continue;
    let drop = 0n;
    for (const l of mine) {
      if (!isTopic(l, T_ETHER_BALANCE) || l.topics.length !== 4) continue;
      const [before, after, value] = [uint(l.topics[1]), uint(l.topics[2]), uint(l.topics[3])];
      if (before === undefined || after === undefined || value === undefined) continue;
      const d = before + value - after;
      if (d > 0n) drop += d;
    }
    for (const f of fees.get(NATIVE) ?? []) drop -= f;
    if (drop > 0n) out.push([m, { currency: NATIVE, amount: drop }]);
  }
  return out;
}

const flowKey = (f: Flow) => `${f.tx}:${f.kind}:${f.currency}:${f.amount}`;

function addFlow(s: ChainLedger, m: string, f: Flow) {
  const list = (s.flows[m] ??= []);
  if (list.some((x) => x.tx === f.tx && x.kind === f.kind && x.currency === f.currency && x.amount === f.amount)) return;
  list.push(f);
}

function deploymentFromBlock(chainId: number): number | undefined {
  try {
    const b = factoryFromBlock(chainId);
    return b === undefined ? undefined : Number(b);
  } catch {
    return undefined;
  }
}

export function parseChange(c: StoredChange): LiquidityChange {
  return { ...c, block: BigInt(c.block), liquidityDelta: BigInt(c.liquidityDelta), sqrtPriceX96: BigInt(c.sqrtPriceX96) };
}
