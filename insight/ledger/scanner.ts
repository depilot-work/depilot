import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodeEventLog, parseAbiItem, toEventSelector, type Address, type Hex } from "viem";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import { redactUrls } from "../../mcp/json.js";
import { changesFromReceipt, MODIFY_LIQUIDITY, POOL_SWAP, type LiquidityChange, type RawLog } from "@/lib/data/segments";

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
 *   4. the managers' own EtherReceived (not from the PoolManager) and WithdrawnTo.
 * The cursor moves only after the whole chunk was read and saved. A failed call throws and the same
 * chunk is tried again on the next tick — an empty answer from a failing provider is never "no events".
 */

const ENVELOP_DEPLOYMENT = parseAbiItem(
  "event EnvelopV2Deployment(address indexed proxy, address indexed implementation, uint256 envelopOracleType)",
);
const ERC20_TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const ETHER_RECEIVED = parseAbiItem("event EtherReceived(uint256 indexed balance, uint256 indexed txValue, address indexed txSender)");
const WITHDRAWN_TO = parseAbiItem("event WithdrawnTo(address indexed recipient, address indexed stable, uint256 amount)");
const GET_SLOT0 = parseAbiItem(
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
);

const T_DEPLOY = toEventSelector(ENVELOP_DEPLOYMENT);
const T_MODIFY = toEventSelector(MODIFY_LIQUIDITY);
const T_SWAP = toEventSelector(POOL_SWAP);
/** How far back the swap-log price search goes before giving up. */
const LAST_SWAP_MAX_BLOCKS = 1_000_000n;
const T_TRANSFER = toEventSelector(ERC20_TRANSFER);
const T_ETHER = toEventSelector(ETHER_RECEIVED);
const T_WITHDRAWN = toEventSelector(WITHDRAWN_TO);

export const NATIVE = "0x0000000000000000000000000000000000000000";

export type Flow = { block: string; tx: Hex; kind: "deposit" | "withdraw"; currency: string; amount: string; from?: string };
export type StoredChange = Omit<LiquidityChange, "block" | "liquidityDelta" | "sqrtPriceX96"> & {
  block: string;
  liquidityDelta: string;
  sqrtPriceX96: string;
};

export type ChainLedger = {
  version: 1;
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

type Log = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number };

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
    const s = JSON.parse(readFileSync(ledgerFile(dir, chainId), "utf8")) as ChainLedger;
    if (s.version === 1 && s.chainId === chainId) return s;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return { version: 1, chainId, cursor: (startBlock - 1n).toString(), managers: [], changes: {}, flows: {} };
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

  /**
   * sqrtPriceX96 after the pool's last Swap at or before `upTo`, searching back in windows that grow
   * from 200 blocks: a busy pool is found in the first one, and a query over the PoolManager's whole
   * swap traffic is slow on Ethereum (10,000 blocks timed out at 20 s).
   */
  private async lastSwapPrice(poolId: Hex, upTo: bigint): Promise<bigint> {
    let hi = upTo;
    let span = 200n;
    let searched = 0n;
    while (hi > 0n && searched < LAST_SWAP_MAX_BLOCKS) {
      const lo = hi >= span ? hi - span + 1n : 0n;
      const logs = await this.logs({ address: this.poolManager, topics: [T_SWAP, poolId] }, lo, hi);
      const last = logs.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1)).pop();
      if (last) {
        const d = decodeEventLog({ abi: [POOL_SWAP], data: last.data, topics: last.topics as [Hex, ...Hex[]] });
        return d.args.sqrtPriceX96 as bigint;
      }
      searched += hi - lo + 1n;
      hi = lo - 1n;
      if (span < this.o.chunk) span = span * 5n > this.o.chunk ? this.o.chunk : span * 5n;
    }
    throw new Error(`no price for pool ${poolId.slice(0, 10)} before block ${upTo}`);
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
    for (const [hash, block] of [...txs].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))) {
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
            p = await this.lastSwapPrice(poolId, block - 1n);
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

    // 4. native deposits and every withdrawal, from the managers' own events.
    const addrs = s.managers;
    for (let i = 0; i < addrs.length; i += this.o.topicBatch) {
      const address = addrs.slice(i, i + this.o.topicBatch);
      for (const l of await this.logs({ address, topics: [[T_ETHER, T_WITHDRAWN]] }, from, to)) {
        const m = l.address.toLowerCase();
        try {
          if (l.topics[0].toLowerCase() === T_ETHER.toLowerCase()) {
            const d = decodeEventLog({ abi: [ETHER_RECEIVED], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
            const sender = (d.args.txSender as string).toLowerCase();
            if (sender === pm) continue;
            addFlow(s, m, { block: l.blockNumber.toString(), tx: l.transactionHash, kind: "deposit", currency: NATIVE, amount: (d.args.txValue as bigint).toString(), from: sender });
          } else {
            const d = decodeEventLog({ abi: [WITHDRAWN_TO], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
            addFlow(s, m, { block: l.blockNumber.toString(), tx: l.transactionHash, kind: "withdraw", currency: (d.args.stable as string).toLowerCase(), amount: (d.args.amount as bigint).toString() });
          }
        } catch {
          // a log that does not decode as what its topic says — skip
        }
      }
    }
  }
}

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
