import { decodeEventLog, decodeFunctionData, formatUnits, parseAbiItem, toEventSelector, type Address, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import { scanLogRange, type ScanResult } from "@/lib/data/logScan";
import { rpcBudget } from "@/lib/data/rpcBudget";

// On-demand position history for a Volatile manager. Only three events are salt-keyed
// (FeesCollected/Reinvested/Recentered) — the open (`Allocated`) carries no salt, so the entry basket
// is recovered by decoding the `allocate` calldata of the txs in the position's block window. IL is
// then computed from the entry basket vs current amounts at CURRENT prices (no archival read needed).
// Everything is bounded to [openBlock..latest] (openBlock from the position's openedAt) so a click
// doesn't scan from genesis. See usePositionHistory for the wiring.

export const FEES_COLLECTED = parseAbiItem("event FeesCollected(bytes32 indexed salt, uint256 fees0, uint256 fees1)");
export const REINVESTED = parseAbiItem("event Reinvested(bytes32 indexed salt, uint128 addedLiquidity)");
export const RECENTERED = parseAbiItem("event Recentered(bytes32 indexed salt, int24 newTickLower, int24 newTickUpper, uint128 liquidity)");
export const ALLOCATED = parseAbiItem("event Allocated(uint256 legs)");
// VolatileLPManager.moveLiquidity (uniswap-smart-wallet task_051). Two salts, both indexed: the one the
// liquidity left is topics[1], the one it went to is topics[2] (task_165).
export const LIQUIDITY_MOVED = parseAbiItem(
  "event LiquidityMoved(bytes32 indexed fromSalt, bytes32 indexed toSalt, uint128 liquidityPulled)",
);

const MAX_CHUNKS = 200; // safety cap for the chunked fallback (topic-filtered queries usually skip it)
const CHUNK = 10_000n;
/**
 * The most blocks a scan can cover when the provider refuses the full range and it falls back to
 * chunks. Past this it comes back `truncated`. Exported so a caller that knows its span up front can
 * decline instead of spending 200 RPC calls to find out (task_165).
 */
export const MAX_CHUNKED_SCAN_BLOCKS = BigInt(MAX_CHUNKS) * CHUNK;
const MAX_OPEN_TXS = 25; // cap on allocate txs decoded for the entry basket

// Structural client (dodges viem's OP-stack PublicClient generic union, per operators.ts/managers.ts).
export type HistoryClient = {
  getBlockNumber(): Promise<bigint>;
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
  getLogs(args: unknown): Promise<unknown[]>;
  getTransaction(args: { hash: Hex }): Promise<{ input: Hex }>;
};

// `block` and `tx` are optional because the oracle path (lib/data/positionHistoryApi.ts) has neither
// and needs neither: the index resolved the timestamps at write time, and nothing renders a block
// number. On the scan path below they are always set — it uses `block` to look timestamps up and to
// order the timeline — so the internal array is typed as ScannedEvent to keep that guarantee local.
export type HistoryEvent = {
  kind: "open" | "fees" | "reinvest" | "recenter" | "move";
  block?: bigint;
  time?: number; // unix seconds (block timestamp)
  tx?: Hex;
  // kind-specific:
  fees0?: bigint;
  fees1?: bigint;
  addedLiquidity?: bigint;
  tickLower?: number;
  tickUpper?: number;
  liquidity?: bigint;
  /** `move` only: whether liquidity left this position (`out`) or arrived in it (`in`). */
  direction?: "in" | "out";
  /** `move` only: the salt on the other side of the move. */
  counterpartSalt?: Hex;
};

type ScannedEvent = HistoryEvent & { block: bigint };

export type PositionHistory = {
  events: HistoryEvent[]; // chronological
  entry?: { amount0: bigint; amount1: bigint; block?: bigint };
  lifetimeFees0: bigint;
  lifetimeFees1: bigint;
  truncated: boolean; // some history may be omitted (hit a scan cap)
  // Carried by the INDEX path only, and only because of one caller: a position the index knows and
  // the chain no longer does — closed — has no live counterpart to borrow its pool or its age from,
  // and its lifetime fees are part of what the manager earned. The scan path leaves both undefined:
  // it is asked about one known salt at a time, so its caller already holds them.
  poolId?: Hex;
  openedAt?: number; // unix seconds
  /** The salt's openings from the Envelop index, oldest first (task_188); see lib/data/historyLives.ts. */
  lives?: HistoryLife[];
};

export type HistoryLife = {
  openedAt?: number;
  closed: boolean;
  entry?: { amount0: bigint; amount1: bigint };
  lifetimeFees0: bigint;
  lifetimeFees1: bigint;
};

type RawLog = { data: Hex; topics: [Hex, ...Hex[]]; blockNumber: bigint; transactionHash: Hex };

// Smallest block whose timestamp ≥ target.
//
// A plain binary search over [0, latest] is ~25 STRICTLY SEQUENTIAL getBlock calls on mainnet, each a
// browser → /api/rpc → upstream round-trip, and every one of them is paid before the log scan can even
// start. Two things fix that. `minBlock` (the factory's deployment block) rules out the entire
// pre-deployment range, since no position can predate it. And because block times are near-constant,
// interpolating on the timestamp lands far closer than the midpoint does — typically a handful of
// calls instead of 25. Interpolation only picks the probe; the invariant, and therefore the answer,
// is identical to binary search, and the clamp keeps every probe inside (lo, hi) so it always
// terminates. A chain with irregular block times just degrades toward the binary behaviour.
export async function blockAtTime(
  client: HistoryClient,
  target: bigint,
  latest: bigint,
  minBlock = 0n,
): Promise<bigint> {
  let lo = minBlock < latest ? minBlock : latest;
  let hi = latest;

  const at = async (b: bigint) => (await client.getBlock({ blockNumber: b })).timestamp;
  let tLo = await at(lo);
  if (target <= tLo) return lo;
  let tHi = await at(hi);
  if (target >= tHi) return hi;

  while (lo < hi) {
    let mid: bigint;
    if (tHi > tLo && hi - lo > 2n) {
      const guess = lo + ((target - tLo) * (hi - lo)) / (tHi - tLo);
      mid = guess <= lo ? lo + 1n : guess >= hi ? hi - 1n : guess;
    } else {
      mid = (lo + hi) / 2n;
    }
    const timestamp = await at(mid);
    if (timestamp < target) {
      lo = mid + 1n;
      tLo = timestamp; // one block early; monotonic, so still a valid interpolation anchor
    } else {
      hi = mid;
      tHi = timestamp;
    }
  }
  return lo;
}

// Single full-range query first; chunk only if the provider rejects the span (Base's 10k cap).
//
// All four events share the address and the range, and topics[0] is an OR list, so viem's PLURAL
// `events` fetches them in ONE eth_getLogs instead of four — the difference between ~140 span
// requests per click and ~35.
//
// Two things about plural `events`, both load-bearing:
//   * viem passes `args: undefined` when `events` is plural, so the salt is NOT filtered upstream.
//     It has to be filtered here, on topics[1] — all three salt-keyed events declare `salt` as their
//     only indexed parameter, so it always sits in topic position 1.
//   * Do NOT pass `args: { salt }` alongside plural events. viem's `includesArgs` looks the key up in
//     each event's inputs and rejects the log when it is absent, and `Allocated` has no `salt` input
//     — so every Allocated log would be dropped silently, taking the entry basket with it.
function scanAllEvents(client: HistoryClient, manager: Address, from: bigint, latest: bigint): Promise<ScanResult> {
  return scanLogRange(
    (lo, hi) =>
      client.getLogs({
        address: manager,
        events: [FEES_COLLECTED, REINVESTED, RECENTERED, ALLOCATED, LIQUIDITY_MOVED],
        fromBlock: lo,
        toBlock: hi,
      }),
    { from, latest, chunk: CHUNK, maxChunks: MAX_CHUNKS, tryFullRange: true },
  );
}

export async function fetchPositionHistory(
  client: HistoryClient,
  manager: Address,
  salt: Hex,
  openedAt: bigint,
  /** The factory's deployment block: no position can predate it, so the block search can start there. */
  minBlock = 0n,
): Promise<PositionHistory> {
  const latest = await client.getBlockNumber();
  // Bound the scan to the position's lifetime. A small margin (a few blocks) catches the open tx.
  const openBlock = openedAt > 0n ? await blockAtTime(client, openedAt, latest, minBlock) : minBlock;
  const from = openBlock > 8n ? openBlock - 8n : 0n;

  const scan = await scanAllEvents(client, manager, from, latest);
  let truncated = scan.truncated;

  // Demux by topics[0], filtering the salt-keyed ones on topics[1] (see scanAllEvents).
  const saltTopic = salt.toLowerCase();
  const byTopic = (event: ReturnType<typeof parseAbiItem>) => {
    const hash = topicHash(event);
    return (scan.logs as RawLog[]).filter((l) => l.topics[0]?.toLowerCase() === hash);
  };
  const forSalt = (logs: RawLog[]) => logs.filter((l) => l.topics[1]?.toLowerCase() === saltTopic);

  const events: ScannedEvent[] = [];
  let lifetimeFees0 = 0n;
  let lifetimeFees1 = 0n;

  for (const l of forSalt(byTopic(FEES_COLLECTED))) {
    const d = safeDecode(l, FEES_COLLECTED);
    if (!d) continue;
    const a = d.args as { fees0: bigint; fees1: bigint };
    lifetimeFees0 += a.fees0;
    lifetimeFees1 += a.fees1;
    events.push({ kind: "fees", block: l.blockNumber, tx: l.transactionHash, fees0: a.fees0, fees1: a.fees1 });
  }
  for (const l of forSalt(byTopic(REINVESTED))) {
    const d = safeDecode(l, REINVESTED);
    if (!d) continue;
    const a = d.args as { addedLiquidity: bigint };
    events.push({ kind: "reinvest", block: l.blockNumber, tx: l.transactionHash, addedLiquidity: a.addedLiquidity });
  }
  for (const l of forSalt(byTopic(RECENTERED))) {
    const d = safeDecode(l, RECENTERED);
    if (!d) continue;
    const a = d.args as { newTickLower: number; newTickUpper: number; liquidity: bigint };
    events.push({
      kind: "recenter",
      block: l.blockNumber,
      tx: l.transactionHash,
      tickLower: a.newTickLower,
      tickUpper: a.newTickUpper,
      liquidity: a.liquidity,
    });
  }

  // A move names two salts, so it is matched on either side rather than through forSalt. Without it a
  // position emptied by a move read as alive with its last fees, and one opened by a move had no
  // beginning (task_165).
  for (const l of byTopic(LIQUIDITY_MOVED)) {
    const from = l.topics[1]?.toLowerCase();
    const to = l.topics[2]?.toLowerCase();
    if (from !== saltTopic && to !== saltTopic) continue;
    const d = safeDecode(l, LIQUIDITY_MOVED);
    if (!d) continue;
    const a = d.args as { fromSalt: Hex; toSalt: Hex; liquidityPulled: bigint };
    const out = from === saltTopic;
    events.push({
      kind: "move",
      block: l.blockNumber,
      tx: l.transactionHash,
      direction: out ? "out" : "in",
      counterpartSalt: (out ? a.toSalt : a.fromSalt).toLowerCase() as Hex,
      liquidity: a.liquidityPulled,
    });
  }

  // Entry basket: sum the allocate-leg desired amounts for this salt across the position's allocate
  // txs. Allocated carries no salt (the event holds only the leg count), so it is not salt-filtered
  // here — the calldata decode below is what attributes legs to this position.
  // A move INTO this salt opens or tops it up the way an allocate does, with its add leg in the
  // moveLiquidity calldata, so those transactions join the basket (task_165).
  const moveInLogs = byTopic(LIQUIDITY_MOVED).filter((l) => l.topics[2]?.toLowerCase() === saltTopic);
  const allocLogs = [...byTopic(ALLOCATED), ...moveInLogs].sort((a, b) =>
    a.blockNumber === b.blockNumber ? 0 : a.blockNumber < b.blockNumber ? -1 : 1,
  );
  const txHashes = [...new Set(allocLogs.map((l) => l.transactionHash))].slice(0, MAX_OPEN_TXS);
  if (allocLogs.length > MAX_OPEN_TXS) truncated = true;
  // Up to MAX_OPEN_TXS (25) receipts with no data dependency between them — fetch concurrently, then
  // fold in the original (chronological) hash order so `entry.block` is still the FIRST matching tx's
  // block. Sequentially this was 25 round-trips through /api/rpc to the upstream provider.
  // Through the budget, not a bare Promise.all: this used to fan out to 25 concurrent getTransaction
  // calls. `map` bounds how many are queued and preserves index order, so the fold below still sees
  // the ORIGINAL chronological hash order and `entry.block` is still the first matching tx's block;
  // the `run` inside is what paces them. (`map` takes no permit of its own, so this is one acquire
  // deep, not two.)
  const txs = await rpcBudget.map(txHashes, (hash) =>
    rpcBudget.run(() => client.getTransaction({ hash })).catch(() => undefined),
  );
  let entry: { amount0: bigint; amount1: bigint; block: bigint } | undefined;
  txHashes.forEach((hash, i) => {
    const tx = txs[i];
    if (!tx) return;
    for (const leg of decodeAllocateLegs(tx.input)) {
      if (leg.salt.toLowerCase() !== salt.toLowerCase()) continue;
      entry = {
        amount0: (entry?.amount0 ?? 0n) + leg.amount0Desired,
        amount1: (entry?.amount1 ?? 0n) + leg.amount1Desired,
        block: entry?.block ?? allocLogs.find((l) => l.transactionHash === hash)!.blockNumber,
      };
    }
  });
  if (entry) events.push({ kind: "open", block: entry.block });

  // Resolve block timestamps (dedupe blocks), likewise bounded rather than one unbounded fan-out.
  const blocks = [...new Set(events.map((e) => e.block.toString()))];
  const times = new Map<string, number>();
  await rpcBudget.map(blocks, async (b) => {
    const { timestamp } = await rpcBudget
      .run(() => client.getBlock({ blockNumber: BigInt(b) }))
      .catch(() => ({ timestamp: 0n }));
    times.set(b, Number(timestamp));
  });
  events.forEach((e) => (e.time = times.get(e.block.toString())));
  // Within one block the opening marker goes first: a move-in opens the position in the same
  // transaction that the move itself is logged in.
  events.sort((a, b) =>
    a.block === b.block ? (a.kind === "open" ? -1 : b.kind === "open" ? 1 : 0) : a.block < b.block ? -1 : 1,
  );

  return { events, entry, lifetimeFees0, lifetimeFees1, truncated };
}

// topics[0] of an event, memoised: the demux runs it once per event per call and it is a keccak hash
// of a fixed signature.
const topicCache = new Map<ReturnType<typeof parseAbiItem>, string>();
function topicHash(event: ReturnType<typeof parseAbiItem>): string {
  let hash = topicCache.get(event);
  if (hash === undefined) {
    hash = toEventSelector(event as Parameters<typeof toEventSelector>[0]).toLowerCase();
    topicCache.set(event, hash);
  }
  return hash;
}

function safeDecode(l: unknown, event: ReturnType<typeof parseAbiItem>) {
  try {
    const { data, topics } = l as RawLog;
    return decodeEventLog({ abi: [event], data, topics });
  } catch {
    return undefined;
  }
}

type DecodedLeg = { salt: Hex; amount0Desired: bigint; amount1Desired: bigint };
/** @internal exported for tests. */
export function decodeAllocateLegs(input: Hex): DecodedLeg[] {
  try {
    const { functionName, args } = decodeFunctionData({ abi: VolatileLPManagerAbi, data: input });
    // moveLiquidity(fromSalt, liquidity, add) and, since v2.2, moveLiquidity(fromSalt, liquidity, add,
    // bridge): the third argument is one allocate leg in both — viem picks the overload by selector.
    const legs =
      functionName === "allocate"
        ? (args?.[0] as readonly DecodedLeg[] | undefined)
        : functionName === "moveLiquidity"
          ? ([args?.[2]] as readonly DecodedLeg[])
          : undefined;
    return legs ? legs.filter(Boolean).map((l) => ({ salt: l.salt, amount0Desired: l.amount0Desired, amount1Desired: l.amount1Desired })) : [];
  } catch {
    return [];
  }
}

export type IlArgs = {
  entry0: bigint;
  entry1: bigint;
  now0: bigint;
  now1: bigint;
  dec0: number;
  dec1: number;
  price0?: number;
  price1?: number;
};

/** The same comparison as {@link impermanentLoss}, with the two USD sides it is a ratio of. */
export type IlDetail = {
  /** LP value / HODL value − 1. Negative = the position trails simply holding. */
  pct: number;
  lpUsd: number;
  hodlUsd: number;
  /** `lpUsd − hodlUsd`. Negative = real impermanent loss, in dollars. */
  deltaUsd: number;
};

// IL vs HODL of the entry basket, at CURRENT prices, with both sides in dollars.
//
// The dollar figures exist because a percentage cannot be put on the same axis as fees earned: "−2.5%"
// and "$18.20 of fees" are not comparable quantities, and the whole point of reading the two together
// is that fees are what pays for the loss. `deltaUsd` is the number that belongs next to a fee total.
//
// Approximate, in the same two ways the ratio always was: entry uses the allocate `*Desired` amounts
// (so it ignores the settle buffer and any partial withdrawal), and it excludes fees earned.
export function impermanentLossDetail(args: IlArgs): IlDetail | undefined {
  const { entry0, entry1, now0, now1, dec0, dec1, price0, price1 } = args;
  if (price0 === undefined || price1 === undefined) return undefined;
  const v = (raw: bigint, dec: number, px: number) => Number(formatUnits(raw, dec)) * px;
  const hodlUsd = v(entry0, dec0, price0) + v(entry1, dec1, price1);
  const lpUsd = v(now0, dec0, price0) + v(now1, dec1, price1);
  if (hodlUsd <= 0) return undefined;
  return { pct: lpUsd / hodlUsd - 1, lpUsd, hodlUsd, deltaUsd: lpUsd - hodlUsd };
}

/**
 * IL as a ratio: LP value now / value of holding the deposited tokens now − 1 (negative = the position
 * underperformed simply holding). Delegates to {@link impermanentLossDetail} so the two can never
 * disagree.
 */
export function impermanentLoss(args: IlArgs): number | undefined {
  return impermanentLossDetail(args)?.pct;
}
