import type { PaperResult, ShelfStrategy } from "@/lib/data/thinkTank";

// Display helpers for the Think Tank shelf (task_223). Pure, so the tile's wording is tested here rather
// than eyeballed in a screenshot.

/** As on the catalogue's dashboard (`FEE_APR_EARLY_DAYS` in its site/build.py). */
export const FEE_APR_EARLY_DAYS = 7;

/** Paper Fee APR before day 7 is "early": the factory flags it, the tile greys it. */
export function isEarly(s: ShelfStrategy): boolean {
  return s.stage.name === "paper" && s.stage.days < FEE_APR_EARLY_DAYS;
}

const CHAIN_NAMES: Record<number, string> = { 1: "Ethereum", 130: "Unichain", 42161: "Arbitrum", 8453: "Base" };

export function chainName(id: number): string {
  return CHAIN_NAMES[id] ?? `Chain ${id}`;
}

const STAGE_NAMES: Record<string, string> = { paper: "Paper", small: "Small capital", full: "Full capital" };

export function stageName(name: string): string {
  return STAGE_NAMES[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/** "Paper · day 7 of 30" (days 7.1, as the factory's dashboard counts); a stage without a horizon drops "of N". */
export function stageLabel(s: ShelfStrategy): string {
  const day = Math.max(1, Math.floor(s.stage.days));
  const of = s.stage.horizon_days ? ` of ${s.stage.horizon_days}` : "";
  return `${stageName(s.stage.name)} · day ${Math.min(day, s.stage.horizon_days ?? day)}${of}`;
}

/** V4 fee in hundredths of a bip → "0.05%", "0.3%", "0.0008%". */
export function feeLabel(fee: number | null): string {
  if (fee === null) return "";
  return `${Number((fee / 10_000).toPrecision(4))}%`;
}

/** A signed percent with a real minus: "+1.72%", "−0.36%", "0.00%". */
export function signedPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v).toFixed(digits);
  if (Number(abs) === 0) return `${(0).toFixed(digits)}%`;
  return `${v < 0 ? "−" : "+"}${abs}%`;
}

export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

/** A price on the range bar: big numbers without decimals, small ones with four significant digits. */
export function rangePrice(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (v >= 1) return v.toFixed(2);
  return Number(v.toPrecision(4)).toString();
}

export type RangeBar = { lower: number; upper: number; price: number; inRange: boolean; /** 0..1, clamped */ at: number };

/**
 * Where the price sits in the position's range. The bar is the range padded by a quarter of its width
 * on each side, so an out-of-range price still lands on the bar, beside the band, not under it.
 */
export function rangeBar(p: PaperResult | null): RangeBar | null {
  if (!p || p.price === null || p.price_lower === null || p.price_upper === null) return null;
  if (!(p.price_upper > p.price_lower)) return null;
  const inRange = p.in_range ?? (p.price >= p.price_lower && p.price <= p.price_upper);
  const width = p.price_upper - p.price_lower;
  const lo = p.price_lower - width / 4;
  const span = width * 1.5;
  const at = Math.min(1, Math.max(0, (p.price - lo) / span));
  return { lower: p.price_lower, upper: p.price_upper, price: p.price, inRange, at };
}

/** Band start/end on the padded bar, as fractions — constants of the padding above. */
export const RANGE_BAND = { from: 1 / 6, to: 5 / 6 } as const;

export type StrategyFacets = { chains: number[]; types: string[]; stages: string[] };

/** What the filters can offer: only values the shelf actually has, in a stable order. */
export function facets(strategies: ShelfStrategy[]): StrategyFacets {
  const uniq = <T,>(xs: T[]) => [...new Set(xs)];
  const stageOrder = ["paper", "small", "full"];
  return {
    chains: uniq(strategies.map((s) => s.chain_id)).sort((a, b) => chainName(a).localeCompare(chainName(b))),
    types: uniq(strategies.map((s) => s.manager_type)).sort(),
    stages: uniq(strategies.map((s) => s.stage.name)).sort((a, b) => {
      const ia = stageOrder.indexOf(a);
      const ib = stageOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    }),
  };
}

/** A DOM-safe anchor for a strategy id ("think-tank/a--b" → "think-tank-a--b"). */
export function strategyAnchor(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]+/g, "-");
}
