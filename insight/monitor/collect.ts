import { parseEventLogs, type Address, type Hex } from "viem";
import { UniLensAbi } from "@abi/index";
import { AggregatorV3Abi } from "@/lib/abi/aggregatorV3";
import { deploymentAddresses, knownImpls } from "@/lib/contracts";
import { ENVELOP_DEPLOYMENT_EVENT } from "@/lib/data/managers";
import { scanLogRange } from "@/lib/data/logScan";
import { oracleReferenceFromStatus, type FeedRound, type OracleFeed, type OracleStatusView } from "@/lib/oracleReference";
import { poolIdOf } from "@/lib/planner/allocate";
import { productFromOracleType } from "@/lib/product";
import { stablecoinsFor } from "@config/stablecoins";
import type { ManagerConfig, PositionView } from "@/lib/types";
import { fromBlockFor } from "../config.js";
import type { ManagerSnap, TokenInfo } from "./checks.js";

/**
 * Everything the monitor reads from a chain, in one pass per cycle.
 *
 * The reads are the dApp's own — `UniLens.positions`, `managerConfig`, `oracleStatus` and the feeds
 * those name — so a monitor verdict and what the manager page shows are the same numbers. What is
 * added here is only what a page never needs: every manager on the chain, and memory between runs.
 */

export type MonitorClient = {
  getBlockNumber(): Promise<bigint>;
  getBlock(): Promise<{ timestamp: bigint }>;
  getLogs(args: unknown): Promise<unknown[]>;
  readContract(args: unknown): Promise<unknown>;
};

export type Discovery = { scannedTo: string; managers: Address[] };

/**
 * Re-scanning the factory from its deploy block every five minutes costs minutes on Arbitrum (a 2026-10
 * census: 142 s for 21 managers). So the scan is incremental: the managers found so far and the block
 * the scan is known complete up to are kept in the state file, and each cycle reads only the tail.
 *
 * `scannedTo` advances only on a scan that read every span. A truncated scan (a span that failed twice)
 * keeps the old mark, so a manager deployed inside the hole is found on the next cycle instead of never.
 * The mark also stays REORG_MARGIN behind the head; re-reading those blocks costs one query, and a
 * manager seen twice is deduplicated.
 */
const REORG_MARGIN = 200n;

export async function discover(client: MonitorClient, chainId: number, prev: Discovery | undefined): Promise<Discovery> {
  const factory = deploymentAddresses(chainId).factory;
  if (!factory) return { scannedTo: "0", managers: [] };
  const latest = await client.getBlockNumber();
  const from = prev ? BigInt(prev.scannedTo) + 1n : fromBlockFor(chainId);
  const { stable, volatile } = knownImpls(chainId);
  const allow = new Set([...stable, ...volatile].map((a) => a.toLowerCase()));

  const { logs, truncated } = await scanLogRange(
    (fromBlock, toBlock) => client.getLogs({ address: factory, event: ENVELOP_DEPLOYMENT_EVENT, fromBlock, toBlock }),
    { from, latest },
  );
  const found = parseEventLogs({ abi: [ENVELOP_DEPLOYMENT_EVENT], logs: logs as never })
    // Anyone can clone through the factory; only clones of our own implementations are our managers.
    .filter((l) => !allow.size || allow.has(l.args.implementation.toLowerCase()))
    .map((l) => l.args.proxy);

  const managers = [...(prev?.managers ?? [])];
  const have = new Set(managers.map((m) => m.toLowerCase()));
  for (const m of found) {
    if (have.has(m.toLowerCase())) continue;
    have.add(m.toLowerCase());
    managers.push(m);
  }

  const safe = latest > REORG_MARGIN ? latest - REORG_MARGIN : 0n;
  const scannedTo = truncated ? (prev?.scannedTo ?? (from - 1n).toString()) : (safe > from ? safe : from - 1n).toString();
  return { scannedTo, managers };
}

type LensOracleStatus = {
  oracle: Address;
  maxDeviationBps: number;
  maxSpotDeviationBps: number;
  maxMidOffsetBps: number;
  sequencerUptimeFeed: Address;
  sequencerGracePeriod: number;
  feeds: readonly OracleFeed[];
};

const ZERO = "0x0000000000000000000000000000000000000000";

export type ChainRead = {
  snaps: ManagerSnap[];
  tokens: Map<string, TokenInfo>;
  /** Managers whose reads failed this cycle, with the error — their open conditions are carried over. */
  failed: { manager: Address; error: string }[];
  /** Sequencer uptime feeds that report the sequencer down (L2 only). */
  sequencerDown: Address[];
};

export async function readChain(
  client: MonitorClient,
  chainId: number,
  chainName: string,
  managers: readonly Address[],
): Promise<ChainRead> {
  const lens = deploymentAddresses(chainId).lens;
  if (!lens) throw new Error(`No UniLens on chain ${chainId}`);
  const extra = (stablecoinsFor(chainId) ?? []) as Address[];

  type Raw = { manager: Address; cfg: ManagerConfig; positions: readonly PositionView[]; status?: LensOracleStatus };
  const raws: Raw[] = [];
  const failed: ChainRead["failed"] = [];

  // A handful at a time: dozens of managers × three calls each is nothing for a node, but a burst of a
  // hundred parallel calls is exactly what a free-tier RPC rate-limits.
  for (let i = 0; i < managers.length; i += 4) {
    await Promise.all(
      managers.slice(i, i + 4).map(async (manager) => {
        try {
          const [cfg, positions] = await Promise.all([
            client.readContract({ address: lens, abi: UniLensAbi, functionName: "managerConfig", args: [manager, extra] }) as Promise<ManagerConfig>,
            client.readContract({ address: lens, abi: UniLensAbi, functionName: "positions", args: [manager] }) as Promise<readonly PositionView[]>,
          ]);
          let status: LensOracleStatus | undefined;
          try {
            status = (await client.readContract({ address: lens, abi: UniLensAbi, functionName: "oracleStatus", args: [manager] })) as LensOracleStatus;
          } catch {
            // An older lens without the call, or an oracle that predates its bounds: no oracle verdicts
            // for this manager, the range and idle checks still run.
          }
          raws.push({ manager, cfg, positions, status });
        } catch (e) {
          failed.push({ manager, error: (e as { shortMessage?: string }).shortMessage ?? String(e).slice(0, 200) });
        }
      }),
    );
  }

  // Token metadata and prices, chain-wide. Symbols and decimals come from the managers' own token lists;
  // a stablecoin is $1 (the product's premise, and the dApp's valuation); anything else is priced by a
  // Chainlink feed some manager's oracle holds for it. No feed ⇒ no price, and the checks treat that as
  // unknown rather than as zero.
  const tokens = new Map<string, TokenInfo>();
  for (const r of raws) {
    for (const s of [...r.cfg.managed, ...r.cfg.extra]) {
      if (!tokens.has(s.currency.toLowerCase())) tokens.set(s.currency.toLowerCase(), { symbol: s.symbol, decimals: Number(s.decimals) });
    }
  }
  const stables = new Set(extra.map((a) => a.toLowerCase()));
  for (const [c, t] of tokens) if (stables.has(c)) t.usd = 1;

  const aggregators = new Map<string, FeedRound | undefined>();
  const sequencers = new Set<Address>();
  for (const r of raws) {
    for (const f of r.status?.feeds ?? []) if (f.aggregator !== ZERO) aggregators.set(f.aggregator.toLowerCase(), undefined);
    if (r.status && r.status.sequencerUptimeFeed !== ZERO) sequencers.add(r.status.sequencerUptimeFeed);
  }
  const roundOf = async (a: string) => {
    try {
      const x = (await client.readContract({ address: a as Address, abi: AggregatorV3Abi, functionName: "latestRoundData" })) as readonly bigint[];
      return { answer: x[1], updatedAt: x[3] } as FeedRound;
    } catch {
      return undefined;
    }
  };
  const [block] = await Promise.all([
    client.getBlock().catch(() => undefined),
    ...[...aggregators.keys()].map(async (a) => aggregators.set(a, await roundOf(a))),
  ]);
  const now = block?.timestamp;

  for (const r of raws) {
    for (const f of r.status?.feeds ?? []) {
      const t = tokens.get(f.currency.toLowerCase());
      const round = aggregators.get(f.aggregator.toLowerCase());
      if (t && t.usd === undefined && round && round.answer > 0n) t.usd = Number(round.answer) / 10 ** Number(f.feedDecimals);
    }
  }

  // Chainlink's L2 uptime feed: answer 0 = up, 1 = down. While it is down every oracle read declines.
  const sequencerDown: Address[] = [];
  for (const s of sequencers) {
    const r = await roundOf(s);
    if (r && r.answer !== 0n) sequencerDown.push(s);
  }

  const snaps: ManagerSnap[] = raws.map((r) => {
    const st = r.status;
    const view: OracleStatusView | undefined = st && {
      oracle: st.oracle,
      maxDeviationBps: Number(st.maxDeviationBps),
      maxSpotDeviationBps: Number(st.maxSpotDeviationBps),
      maxMidOffsetBps: Number(st.maxMidOffsetBps),
      feeds: st.feeds.map((f) => ({ ...f, heartbeat: Number(f.heartbeat), feedDecimals: Number(f.feedDecimals), tokenDecimals: Number(f.tokenDecimals) })),
    };
    const wired = !!st && st.oracle !== ZERO;
    const feedRound = (c: Address) => {
      const f = view?.feeds?.find((x) => x.currency.toLowerCase() === c.toLowerCase());
      return f ? aggregators.get(f.aggregator.toLowerCase()) : undefined;
    };
    return {
      chainId,
      chainName,
      manager: r.manager,
      owner: r.cfg.owner,
      product: productFromOracleType(r.cfg.oracleType),
      oracleWired: wired,
      positions: r.positions.map((p) => ({
        salt: p.salt as Hex,
        poolId: poolIdOf(p.key),
        currency0: p.key.currency0,
        currency1: p.key.currency1,
        tickLower: Number(p.tickLower),
        tickUpper: Number(p.tickUpper),
        liquidity: p.liquidity,
        sqrtPriceX96: p.sqrtPriceX96,
        amount0: p.amount0,
        amount1: p.amount1,
        ref: wired
          ? oracleReferenceFromStatus({
              status: view,
              currency0: p.key.currency0,
              currency1: p.key.currency1,
              rounds: [feedRound(p.key.currency0), feedRound(p.key.currency1)],
              now,
            })
          : undefined,
      })),
      idle: [...r.cfg.managed, ...r.cfg.extra].filter((s) => s.idle > 0n).map((s) => ({ currency: s.currency, balance: s.idle })),
    };
  });

  return { snaps, tokens, failed, sequencerDown };
}
