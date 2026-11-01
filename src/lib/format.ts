import { formatUnits, type Address } from "viem";
import { getTickAtSqrtRatio } from "@/lib/planner/allocate";

export function shortAddr(addr: string, lead = 6, tail = 4): string {
  return `${addr.slice(0, lead)}…${addr.slice(-tail)}`;
}

// The floor below which an amount is dust and "0" is the honest readout. 1e-8 is one satoshi, and
// ~$0.00002 of ETH; it also bounds the longest string this can print at "0.00000001".
const MIN_VISIBLE_FRAC = 8;

// Token amount -> human string with sensible precision. Stables get 2dp, others 4–6 sig.
//
// Truncates rather than rounds — these strings sit next to MAX buttons and "Available:" labels, and
// rounding 0.00999 up to "0.01" would offer more than the balance holds.
//
// The dp clamp alone is wrong for an 18-decimal token: 0.008412 ETH truncated to the idle chip's 2dp
// is "0.00" -> "" -> "0", which reads as *no balance* rather than as a rounded one. So when the
// requested precision would erase a sub-1 amount entirely, extend to its first two significant
// digits — enough to tell 0.0084 from 0.00084, and from 0.0089 — but never past MIN_VISIBLE_FRAC.
// The `int === 0` guard is what keeps this from adding noise to an amount that already reads fine:
// 1234.00004 at 2dp stays "1234".
export function fmtAmount(raw: bigint, decimals: number, maxFrac = 4): string {
  const s = formatUnits(raw, decimals);
  const [int, frac = ""] = s.split(".");
  if (!frac) return int;
  const cut = (n: number) => frac.slice(0, n).replace(/0+$/, "");
  let trimmed = cut(maxFrac);
  if (!trimmed && /^-?0$/.test(int)) {
    const lead = frac.search(/[1-9]/); // first significant digit
    if (lead >= 0 && lead < MIN_VISIBLE_FRAC) trimmed = cut(Math.min(lead + 2, MIN_VISIBLE_FRAC));
  }
  return trimmed ? `${int}.${trimmed}` : int;
}

// Approximate USD for a stable (treat each managed stable as $1 at par).
export function stableToUsd(raw: bigint, decimals: number): number {
  return Number(formatUnits(raw, decimals));
}

// Negatives get a real minus in front of the sign ("−$1.50k"), not "$-1500.00": until task_125 a
// negative skipped every magnitude branch and printed raw, which is how a broken index's
// −$51,535,231,691,181 reached the pool page as "$-51535231691181.54". Same U+2212 the callers that
// negate by hand already use (EarnedBreakdown), so a column reads one way whichever path formed it.
// B and T exist for the same reason: an all-time volume of $9.28B printed as "$9280.24M".
export function fmtUsd(n: number): string {
  if (n < 0) return `−${fmtUsd(-n)}`;
  if (n >= 1e12) return `$${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(2)}k`;
  return `$${n.toFixed(2)}`;
}

// A token1-per-token0 price for a readout: thousands get no decimals, anything smaller gets 4 — a
// stable pair lives at 0.9985–1.0015, where 2dp would render every bound as "1.00", while an ETH
// pair in the thousands has no use for fractions of a cent.
export function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return "—";
  return v >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : v.toFixed(4);
}

export function fmtBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

// V4 fee tier (hundredths of a bip, e.g. 100 = 0.01%) -> aligned, readable percent. Stable pools use
// sub-0.1% custom tiers, so a fixed 4-decimal form keeps the column tidy: 100 -> "0.0100%".
export function fmtFeePct(feeTier: number): string {
  return `${(feeTier / 10000).toFixed(4)}%`;
}

// A pool's fee APR with the window it covers, e.g. "4.11% APR · 24h".
//
// Since task_083 every source headlines the same window — the last complete day — so the suffix no
// longer separates two meanings the way it did when Unichain averaged a fortnight and Arbitrum a
// day. It stays printed because a figure without its window is unreadable next to the 14d average
// the manager and pool pages show beside it, and because a source offering only a longer window
// would have to say so rather than mislabel itself.
// A one-day window reads "24h" rather than "1d" — that is how the rest of the app spells it.
export function fmtAprWindow(aprPct?: number, windowDays?: number): string {
  if (aprPct == null) return "— APR";
  const suffix = aprWindowSuffix(windowDays);
  return `${aprPct.toFixed(2)}% APR${suffix}`;
}

// The " · 24h" / " · 14d" tail on its own, for the places that already say "APR" in their label and
// would otherwise read "Avg APR: 4.11% APR · 24h". Empty string when there is no window to state.
export function aprWindowSuffix(windowDays?: number): string {
  if (!windowDays || windowDays <= 0) return "";
  return ` · ${windowDays === 1 ? "24h" : `${windowDays}d`}`;
}

// A position's share of a pool, as a percentage. `undefined` ⇒ there is no share to state (out of
// range, or the pool's liquidity was never read) — an em dash, never "0%".
//
// A share below 0.01% renders as "<0.01%" rather than "0.00%": in a deep pool a real, fee-earning
// position can sit well under a basis point, and rounding it to zero would read as "you own none of it".
export function fmtPoolSharePct(pct: number | undefined): string {
  if (pct === undefined) return "—";
  if (pct === 0) return "0%";
  if (pct < 0.01) return "<0.01%";
  return `${pct.toFixed(2)}%`;
}

// Unix seconds -> YYYY-MM-DD (locale-stable, on-theme).
export function fmtDate(tsSeconds: number): string {
  return new Date(tsSeconds * 1000).toISOString().slice(0, 10);
}

// Why an APR cell reads "—" when the source is frozen (task_218): the hint names since when.
// `dataAtMs` is epoch ms, as `/api/pools` answers it; unknown → no date rather than a wrong one.
export function staleAprHint(dataAtMs?: number): string {
  const since = typeof dataAtMs === "number" && Number.isFinite(dataAtMs) ? ` since ${fmtDateTime(dataAtMs / 1000)}` : "";
  return `Uniswap data has not updated${since} — APR hidden until it does`;
}

// Unix seconds -> "YYYY-MM-DD HH:MM UTC" (for hover hints).
export function fmtDateTime(tsSeconds: number): string {
  return `${new Date(tsSeconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// Compact "time since" between two unix-second timestamps: "just now", "42m", "5h 12m", "3d 4h".
// Pure (takes `now` explicitly) so it stays testable and SSR-safe.
export function fmtAge(sinceSeconds: number, nowSeconds: number): string {
  const s = Math.max(0, Math.floor(nowSeconds - sinceSeconds));
  if (s < 60) return "just now";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function explorerAddrUrl(base: string | undefined, addr: Address): string | undefined {
  return base ? `${base}/address/${addr}` : undefined;
}

// A position is "in range" when the live tick sits within [tickLower, tickUpper).
// We derive the live tick from sqrtPriceX96, avoiding a separate getSlot0 tick read (UniLens already
// gives us sqrtPriceX96). Exact, as the pool computes `slot0.tick` — a float log is a tick low on
// exact boundaries, and a boundary is precisely where "in range" flips.
export function tickFromSqrtPriceX96(sqrtPriceX96: bigint): number {
  if (sqrtPriceX96 <= 0n) return 0;
  return getTickAtSqrtRatio(sqrtPriceX96);
}

export function inRange(p: { sqrtPriceX96: bigint; tickLower: number; tickUpper: number }): boolean {
  if (p.sqrtPriceX96 === 0n) return false;
  const t = tickFromSqrtPriceX96(p.sqrtPriceX96);
  return t >= p.tickLower && t < p.tickUpper;
}

// Human price (token1 per token0) at a tick, corrected for the pair's decimal gap. A pool's raw price
// is token1/token0 in BASE units, so a DAI(18)/USDT(6) pair trades 1:1 near tick -276324, not 0 — the
// 10**(dec0-dec1) factor is what turns the raw ratio back into the number a person expects to read.
// Three components had their own two-line copy of this beside their own `dec` subtraction.
export function priceAtTick(tick: number, decimals0: number, decimals1: number): number {
  return 1.0001 ** tick * 10 ** (decimals0 - decimals1);
}
