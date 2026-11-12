import type { Address, Hex } from "viem";
import { sqrtPriceTick, spotOffsetBps, type OracleReference } from "@/lib/oracleReference";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { SITE_URL } from "@config/app";
import type { Open } from "./alerts.js";

/**
 * What the position monitor considers wrong, from one snapshot of one manager. Pure: no reads, no
 * clock, no state — whether a condition has lasted long enough to be worth a message is decided by
 * `alerts.ts`, and what the chain says is gathered by `collect.ts`.
 *
 * Every condition carries a stable `key`. The key is the identity of the problem across cycles, so it
 * names the thing that is wrong (a position, a manager, a chain) and never a number that moves with
 * the price: a key with the distance in it would read as a new problem every five minutes.
 *
 * Two shapes of key (task_174):
 * - `<chain>:<manager>:…` — about one manager: a position's range, its idle, its reads;
 * - `<chain>:<poolId>:spot|oracle` — about a POOL: the pool's price against the oracle is one market
 *   event however many managers sit in it, so it is one condition, listing the managers.
 *
 * Market conditions (`spot`, `range`) have hysteresis: the bar to clear is stricter than the bar to
 * fire. Near the edge but on the good side, a check emits a `sustain` condition — it keeps an already
 * reported problem open, and can never start one (see `step` in alerts.ts). Both thresholds live here,
 * next to each other, and nowhere else.
 */

export type Kind = "range" | "oracle" | "spot" | "idle" | "read" | "rpc" | "sequencer" | "relayer";

export type Condition = {
  key: string;
  kind: Kind;
  /** Seconds the condition must hold before it is reported. 0 ⇒ the first cycle that sees it. */
  dwellSec: number;
  /** One line, human, current — refreshed every cycle so a reminder carries today's numbers. */
  text: string;
  /**
   * Past the clear threshold but not the fire one: keeps a reported condition open, never opens one
   * and never advances a dwell. The hysteresis half of a market check.
   */
  sustain?: boolean;
  /** Pool-keyed conditions: the managers (lowercase) behind it — what `observedBy` checks were read. */
  managers?: string[];
  /** Pool-keyed conditions: the parts `mergeConditions` rebuilds the text from when managers merge. */
  pool?: { chain: string; what: string; label: string; positions: number };
  /** Short manager labels in `text` → that manager's page, so the alert links where to act (task_175). */
  links?: Record<string, string>;
};

export type TokenInfo = { symbol: string; decimals: number; usd?: number };

export type PositionSnap = {
  salt: Hex;
  /** The pool the position sits in. Oracle verdicts are about the pool, so they are keyed by it. */
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  sqrtPriceX96: bigint;
  amount0: bigint;
  amount1: bigint;
  /** Undefined when the manager has no oracle wired — nothing an operator does is gated then. */
  ref?: OracleReference;
};

export type ManagerSnap = {
  chainId: number;
  chainName: string;
  manager: Address;
  /** The manager's owner as the lens reports it (`managerConfig.owner`) — feeds the owner index (task_235). */
  owner?: Address;
  product?: "stable" | "volatile";
  oracleWired: boolean;
  positions: readonly PositionSnap[];
  idle: readonly { currency: Address; balance: bigint }[];
};

export type CheckConfig = {
  rangeDwellSec: number;
  oracleDwellSec: number;
  idleDwellSec: number;
  idleMinUsd: number;
  /** Positions worth less than this are dust; a dust position out of range is not worth a message. */
  minPositionUsd: number;
  /**
   * `spot` fires at |off| > bound and clears only at |off| ≤ ratio · bound (task_174: a pool swinging
   * across 0.45% hourly made a 🔴/✅ pair an hour). 1 ⇒ no hysteresis.
   */
  spotClearRatio: number;
  /**
   * `range` fires when the price leaves the range and clears only once it is back inside by this share
   * of the range's width from the nearest edge. 0 ⇒ the first tick inside clears it.
   */
  rangeClearFraction: number;
};

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The manager's page in the app — the same route the dApp links to. */
export const managerUrl = (chainId: number, manager: string) => `${SITE_URL}/manager/${chainId}/${manager}`;

/** The `links` of a condition about one manager: its short label, as it appears in the text, to its page. */
export const managerLinks = (chainId: number, manager: string) => ({ [short(manager)]: managerUrl(chainId, manager) });

export function tokenLabel(tokens: ReadonlyMap<string, TokenInfo>, c: string) {
  return tokens.get(c.toLowerCase())?.symbol ?? short(c);
}

/** USD value of a raw amount, or undefined when the token has no price — never a guessed zero. */
export function usdOf(tokens: ReadonlyMap<string, TokenInfo>, currency: string, raw: bigint): number | undefined {
  const t = tokens.get(currency.toLowerCase());
  if (!t || t.usd === undefined) return undefined;
  return (Number(raw) / 10 ** t.decimals) * t.usd;
}

export function positionUsd(tokens: ReadonlyMap<string, TokenInfo>, p: PositionSnap): number | undefined {
  const a = usdOf(tokens, p.currency0, p.amount0);
  const b = usdOf(tokens, p.currency1, p.amount1);
  return a === undefined || b === undefined ? undefined : a + b;
}

const fmtUsd = (v: number | undefined) => (v === undefined ? "оценки нет" : `≈ $${v < 100 ? v.toFixed(2) : Math.round(v).toLocaleString("en-US")}`);
const fmtPct = (bps: number) => `${(Math.abs(bps) / 100).toFixed(2)}%`;

/**
 * Where the price sits relative to the range: inside, or how far past which edge, in % of price.
 *
 * In or out is decided exactly, against the edges' own sqrt prices (the bigint TickMath port), the way
 * the pool decides it: active on [tickLower, tickUpper). A float tick would put a price sitting on an
 * edge on either side of it by rounding. The distance is only for the message, so a float is fine there.
 */
export function rangeVerdict(p: Pick<PositionSnap, "tickLower" | "tickUpper" | "sqrtPriceX96">):
  | { inRange: true }
  | { inRange: false; side: "below" | "above"; bps: number } {
  if (p.sqrtPriceX96 >= getSqrtRatioAtTick(p.tickLower) && p.sqrtPriceX96 < getSqrtRatioAtTick(p.tickUpper)) return { inRange: true };
  const t = sqrtPriceTick(p.sqrtPriceX96) ?? 0;
  return p.sqrtPriceX96 < getSqrtRatioAtTick(p.tickLower)
    ? { inRange: false, side: "below", bps: spotOffsetBps(t, p.tickLower) }
    : { inRange: false, side: "above", bps: spotOffsetBps(t, p.tickUpper) };
}

/**
 * How deep inside the range the price sits, as a share of the range's width from the nearest edge;
 * 0.5 is the middle. Only for the hysteresis margin, so a float tick is fine here.
 */
export function rangeDepth(p: Pick<PositionSnap, "tickLower" | "tickUpper" | "sqrtPriceX96">): number {
  const t = sqrtPriceTick(p.sqrtPriceX96);
  const width = p.tickUpper - p.tickLower;
  if (t === undefined || width <= 0) return 0;
  return Math.min(t - p.tickLower, p.tickUpper - t) / width;
}

export function evaluateManager(m: ManagerSnap, tokens: ReadonlyMap<string, TokenInfo>, cfg: CheckConfig): Condition[] {
  const out: Condition[] = [];
  const who = `${m.chainName} · ${m.product ?? "manager"} ${short(m.manager)}`;
  const base = `${m.chainId}:${m.manager.toLowerCase()}`;
  const label = `${m.product ?? "manager"} ${short(m.manager)}`;
  const pools = new Map<string, { c: Condition; n: number }>();
  const perPool = (poolId: string, kind: Kind, pair: string, msg: string, sustain = false) => {
    const key = `${m.chainId}:${poolId.toLowerCase()}:${kind}`;
    const had = pools.get(key);
    // A pool's verdict is the same for each of the manager's positions in it; a firing one wins over
    // a sustaining one (two positions, one oracle, can only disagree by a rounding of the same price).
    if (had) {
      had.n++;
      if (had.c.sustain && !sustain) had.c = { ...had.c, sustain: undefined, pool: { ...had.c.pool!, what: `${pair} — ${msg}` } };
      return;
    }
    pools.set(key, {
      c: {
        key,
        kind,
        dwellSec: cfg.oracleDwellSec,
        text: "",
        ...(sustain ? { sustain } : {}),
        managers: [m.manager.toLowerCase()],
        pool: { chain: m.chainName, what: `${pair} — ${msg}`, label, positions: 0 },
      },
      n: 1,
    });
  };

  for (const p of m.positions) {
    // A position with no liquidity is a record of one that was closed; nothing in it can drift.
    if (p.liquidity === 0n) continue;
    const pair = `${tokenLabel(tokens, p.currency0)}/${tokenLabel(tokens, p.currency1)}`;
    const usd = positionUsd(tokens, p);
    const dust = usd !== undefined && usd < cfg.minPositionUsd;
    const key = `${base}:${p.salt.toLowerCase()}`;

    const r = rangeVerdict(p);
    if (!r.inRange && !dust) {
      out.push({
        key: `${key}:range`,
        kind: "range",
        dwellSec: cfg.rangeDwellSec,
        text: `${who} · ${pair} — вне диапазона: цена на ${fmtPct(r.bps)} ${r.side === "below" ? "ниже нижней" : "выше верхней"} границы, позиция не зарабатывает (${fmtUsd(usd)})`,
      });
    } else if (r.inRange && !dust && rangeDepth(p) < cfg.rangeClearFraction) {
      out.push({
        key: `${key}:range`,
        kind: "range",
        dwellSec: cfg.rangeDwellSec,
        sustain: true,
        text: `${who} · ${pair} — цена вернулась в диапазон, но у самой границы; жду, пока отойдёт (${fmtUsd(usd)})`,
      });
    }

    // Oracle checks only where they decide something: an operator acts through the oracle, so for a
    // manager with none wired there is no operator path to be blocked. Dust is skipped for the same
    // reason as above. These verdicts belong to the POOL — every position in it is blocked the same
    // way — so they are collected per pool and reported once, with the count (a manager with seven
    // positions in ARB/USDC produced seven identical lines in the first live run), and keyed by the
    // pool alone so other managers in it merge into the same line (`mergeConditions`).
    if (!m.oracleWired || !p.ref || dust) continue;
    const blockers = [
      ...p.ref.missing.map((c) => `нет фида ${tokenLabel(tokens, c)}`),
      ...p.ref.stale.map((c) => `фид ${tokenLabel(tokens, c)} просрочен`),
    ];
    if (blockers.length) {
      perPool(p.poolId, "oracle", pair, `оператор заблокирован: ${blockers.join(", ")}`);
      continue;
    }
    const spot = sqrtPriceTick(p.sqrtPriceX96);
    const bound = p.ref.maxSpotDeviationBps;
    if (spot !== undefined && p.ref.tickExact !== undefined && bound !== undefined && bound > 0) {
      const off = spotOffsetBps(spot, p.ref.tickExact);
      if (Math.abs(off) > bound) {
        perPool(p.poolId, "spot", pair, `пул ушёл от оракула на ${fmtPct(off)} (лимит ${fmtPct(bound)}): операторские add/recenter ревертят`);
      } else if (Math.abs(off) > bound * cfg.spotClearRatio) {
        perPool(p.poolId, "spot", pair, `пул в ${fmtPct(off)} от оракула, у самого лимита ${fmtPct(bound)}; жду ниже ${fmtPct(bound * cfg.spotClearRatio)}`, true);
      }
    }
  }

  for (const { c, n } of pools.values()) out.push(poolText({ ...c, pool: { ...c.pool!, positions: n } }));

  // Idle is judged per manager, in USD, and only on what can be priced: an unpriced token cannot push
  // the total over the threshold, which errs toward silence rather than toward a number made up.
  const idleUsd = m.idle.reduce((s, i) => s + (usdOf(tokens, i.currency, i.balance) ?? 0), 0);
  if (idleUsd >= cfg.idleMinUsd) {
    const parts = m.idle
      .map((i) => ({ i, v: usdOf(tokens, i.currency, i.balance) }))
      .filter((x) => (x.v ?? 0) >= 1)
      .sort((a, b) => (b.v ?? 0) - (a.v ?? 0))
      .map((x) => `${tokenLabel(tokens, x.i.currency)} ${fmtUsd(x.v)}`);
    out.push({
      key: `${base}:idle`,
      kind: "idle",
      dwellSec: cfg.idleDwellSec,
      text: `${who} — не размещено ${fmtUsd(idleUsd)} (${parts.join(", ")})`,
    });
  }

  const links = managerLinks(m.chainId, m.manager);
  return out.map((c) => ({ ...c, links }));
}

const positionsNote = (n: number) => (n > 1 ? ` (позиций: ${n})` : "");

/** A pool condition's line for one manager — the same as before pools were keyed across managers. */
function poolText(c: Condition): Condition {
  const pl = c.pool!;
  return { ...c, text: `${pl.chain} · ${pl.label} · ${pl.what}${positionsNote(pl.positions)}` };
}

/**
 * One condition per key across the whole cycle: pool-keyed conditions from several managers become one,
 * listing them. Firing beats sustaining (a pool one manager's oracle calls out of bounds is out). Other
 * keys are unique by construction; a duplicate keeps the first, as `step` would.
 */
export function mergeConditions(cs: readonly Condition[]): Condition[] {
  const byKey = new Map<string, { c: Condition; members: { label: string; positions: number; sustain: boolean }[] }>();
  for (const c of cs) {
    const had = byKey.get(c.key);
    if (!had) {
      byKey.set(c.key, { c, members: c.pool ? [{ label: c.pool.label, positions: c.pool.positions, sustain: !!c.sustain }] : [] });
      continue;
    }
    if (!had.c.pool || !c.pool) continue;
    had.members.push({ label: c.pool.label, positions: c.pool.positions, sustain: !!c.sustain });
    const managers = [...new Set([...(had.c.managers ?? []), ...(c.managers ?? [])])];
    const fire = had.c.sustain && !c.sustain ? c : had.c;
    had.c = { ...fire, managers, links: { ...had.c.links, ...c.links }, sustain: had.c.sustain && c.sustain ? true : undefined };
  }
  return [...byKey.values()].map(({ c, members }) => {
    if (members.length <= 1) return c;
    // Firing managers first: they are the ones the message is about.
    const listed = [...members].sort((a, b) => Number(a.sustain) - Number(b.sustain)).map((x) => `${x.label}${positionsNote(x.positions)}`);
    const { sustain, ...rest } = c;
    return { ...rest, ...(sustain ? { sustain } : {}), text: `${c.pool!.chain} · ${c.pool!.what} · менеджеров ${members.length}: ${listed.join(", ")}` };
  });
}

/** Pool-keyed: `<chain>:<poolId>:spot|oracle`. Everything else names a chain and maybe a manager. */
export const isPoolKey = (key: string) => {
  const parts = key.split(":");
  return parts.length === 3 && (parts[2] === "spot" || parts[2] === "oracle");
};

/**
 * Which keys a cycle had eyes on (see alerts.ts). Chain-level keys are always looked at; a manager's
 * keys only when its reads succeeded; a pool's only when its chain was read and every manager recorded
 * on the open entry was read too — so one failed manager carries the pool's alert over instead of
 * resolving it, and a manager that left the pool (read fine, no position there) lets it resolve.
 */
export function observedBy(chains: ReadonlySet<number>, managers: ReadonlySet<string>, open: Open) {
  return (key: string): boolean => {
    const [chain, second, third] = key.split(":");
    if (second === "rpc" || second === "sequencer") return true;
    if (!chains.has(Number(chain))) return false;
    if (third === "read") return true;
    if (isPoolKey(key)) return (open[key]?.managers ?? []).every((m) => managers.has(`${chain}:${m}`));
    return managers.has(`${chain}:${second}`);
  };
}
