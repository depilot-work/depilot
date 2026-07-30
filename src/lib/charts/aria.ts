import type { Diverging } from "@/lib/charts/diverging";
import type { ColumnSeries } from "@/lib/charts/poolFees";
import type { RangeBar } from "@/lib/charts/rangeBar";
import type { StepSeries } from "@/lib/charts/steps";
import type { SplitBar } from "@/lib/charts/split";
import { fmtDate } from "@/lib/format";

// Text alternatives for the charts. These live in lib/ rather than inside the components on purpose:
// a11y copy that is embedded in JSX is copy nobody ever asserts on, and it rots the first time the
// chart changes shape. Here each sentence is a pure function of the same model the graphic is drawn
// from, unit-tested, and inside the coverage gate.
//
// The contract for every builder: a complete sentence a screen reader can read on its own, carrying
// the numbers the sighted reader gets from the marks. It is not a description of the picture ("a bar
// chart showing…") — it is the finding.

/**
 * `aria-label` for the price-range bar.
 *
 * The pre-formatted price strings are passed in rather than formatted here so the label always says
 * exactly what the visible Min/Current/Max readouts say — a label that rounds differently from the
 * text beside it reads as a second, contradictory source.
 */
export function rangeBarLabel(m: RangeBar, a: { min: string; cur?: string; max: string; pair: string }): string {
  if (!m.ok) return `Price range for ${a.pair}: not available.`;
  const band = `Price range for ${a.pair}: ${a.min} to ${a.max}`;
  if (a.cur === undefined || m.curPct === undefined) return `${band}. Live price unknown.`;
  if (m.inRange) return `${band}. Live price ${a.cur} is inside the range, so the position is earning fees.`;
  const side = m.outside === "below" ? "below the lower bound" : "above the upper bound";
  const far = m.curClamped ? ", further out than the bar can show" : "";
  return `${band}. Live price ${a.cur} is ${side}${far}, so the position is out of range and earning no fees.`;
}

/**
 * `aria-label` for the value-split bar.
 *
 * A fully one-sided split gets the extra clause: at 100%/0% the price has left the range entirely and
 * the position has stopped earning, which is the finding — not the percentages.
 */
export function splitLabel(m: SplitBar, sym0: string, sym1: string): string {
  if (!m) return `Value split between ${sym0} and ${sym1}: not available.`;
  const head = `Position value is ${m.pct0}% ${sym0} and ${m.pct1}% ${sym1}`;
  if (!m.single) return `${head}.`;
  const held = m.pct0 === 100 ? sym0 : sym1;
  return `${head} — entirely ${held}, so the price has left the range and the position has stopped earning.`;
}

/**
 * `aria-label` for the fees-vs-IL bars.
 *
 * Leads with the net, because the net is the finding: the two bars exist to be compared, not read
 * individually. Dollars are formatted here (rather than passed in) because both sides come from the
 * same USD scale and there is no visible readout to stay consistent with.
 */
export function divergingLabel(m: Diverging): string {
  if (!m) return "Fees against impermanent loss: not available.";
  const usd = (n: number) => `$${Math.abs(n).toFixed(2)}`;
  const fees = `${usd(m.up.usd)} of fees earned`;
  const div = m.down.usd < 0 ? `${usd(m.down.usd)} lost to divergence` : `${usd(m.down.usd)} gained from divergence`;
  if (m.verdict === "even") return `${fees} against ${div} — the two cancel out.`;
  const lead = m.verdict === "fees-ahead" ? `Ahead by ${usd(m.net)}` : `Behind by ${usd(m.net)}`;
  return `${lead}: ${fees} against ${div}. Excludes gas.`;
}

/**
 * `aria-label` for the cumulative-fees step chart.
 *
 * Says "recorded at N collects" rather than "over N days": the series is a record of observations, and
 * a label implying continuous measurement would misstate it exactly the way a smoothed line would.
 * Dates are passed in already formatted so they match the visible axis labels.
 */
export function stepsLabel(m: StepSeries | null, a: { from: string; to: string }): string {
  if (!m) return "Cumulative fees: not enough recorded events to chart.";
  const marks = m.marks.length === 0 ? "" : ` ${m.marks.length} recenter${m.marks.length === 1 ? "" : "s"} in that window.`;
  return `Cumulative fees reached $${m.max.toFixed(2)}, recorded at ${m.points} collects between ${a.from} and ${a.to}.${marks}`;
}

/**
 * `aria-label` for a daily-column series.
 *
 * `title` must name whose figures these are — the position card mixes pool-level and position-level
 * numbers, and a label reading "fees per day" beside a position's own metrics would be read as "my
 * fees". Quiet days are called out because they render as no bar and are otherwise invisible.
 */
export function columnsLabel(a: { title: string; series: ColumnSeries; unit?: string }): string {
  const { title, series: s, unit = "$" } = a;
  const money = (n: number) => `${unit}${n.toFixed(2)}`;
  if (s.allZero) return `${title}: no fees recorded on any of the last ${s.days} days.`;
  const quiet = s.zeroDays > 0 ? ` ${s.zeroDays} day${s.zeroDays === 1 ? "" : "s"} with no fees.` : "";
  return `${title}, last ${s.days} days: highest ${money(s.max)} on ${fmtDate(s.maxDate)}, latest ${money(s.last)}, daily average ${money(s.avg)}.${quiet}`;
}
