// Fees earned against impermanent loss, on one axis.
//
// This is the only chart on the card that answers the question the card exists for: providing
// liquidity earns fees and costs divergence, and neither number means anything without the other. A
// position "down 2.5%" that earned 4% in fees is up; the same position with no fees is down.
//
// One axis, in dollars, for both bars — `pct` is each side's share of `maxAbs`. That is the whole
// reason a percentage IL was not enough: "−2.5%" and "$18.20" cannot be compared, let alone drawn
// against each other, and putting them on two scales so they both look big would be the dual-axis
// anti-pattern in its purest form.
//
// Direction is driven by the SIGN, not by the slot. A position that beat HODL (positive `ilUsd`) draws
// its second bar upward, because the honest reading is "divergence helped", not "loss of −$4".

export type Diverging = {
  /** Fees earned. `usd` is always ≥ 0; fees cannot be negative. */
  up: { usd: number; pct: number };
  /** The divergence side. `usd` keeps its sign — negative is a real loss. */
  down: { usd: number; pct: number };
  /** `feesUsd + ilUsd`. Positive = fees more than covered the divergence. */
  net: number;
  /** The larger of the two magnitudes — the shared scale both `pct`s are taken against. */
  maxAbs: number;
  verdict: "fees-ahead" | "il-ahead" | "even";
};

// Below half a cent the two sides are the same number as far as anyone reading dollars is concerned,
// and "fees ahead by $0.00" is a sentence that makes a reader distrust the chart.
const EVEN_EPS = 0.005;

// Both sides are rounded to cents BEFORE anything is derived from them, so the three numbers on screen
// add up. Deriving the net from unrounded inputs while printing rounded sides produces things like
// "$0.04 of fees, $0.11 of loss, behind by $0.08" — observed live on a real position, and the same
// independent-rounding defect the split bar's complement rule exists to prevent. A reader who checks
// the arithmetic and finds it wrong is right to distrust the rest of the card.
const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Fees earned vs impermanent loss, ready to draw.
 *
 * `null` when there is nothing to compare — both sides effectively zero, or a non-finite input. The
 * card's existing `≈ IL x%` readout and "Fees collected to date" line stay as the text twin, so
 * refusing to draw costs the reader nothing.
 *
 * `ilUsd` is the SIGNED dollar delta vs holding (`IlDetail.deltaUsd`): negative is a loss.
 */
export function feesVsIl(a: { feesUsd: number; ilUsd: number }): Diverging | null {
  if (!Number.isFinite(a.feesUsd) || !Number.isFinite(a.ilUsd)) return null;
  // Fees are a total of collected + unclaimed; a negative one means the caller mis-summed, not that
  // the position paid fees out.
  if (a.feesUsd < 0) return null;

  const feesUsd = cents(a.feesUsd);
  const ilUsd = cents(a.ilUsd);

  const maxAbs = Math.max(Math.abs(feesUsd), Math.abs(ilUsd));
  if (maxAbs < EVEN_EPS) return null;

  const net = feesUsd + ilUsd;
  const verdict = Math.abs(net) < EVEN_EPS ? "even" : net > 0 ? "fees-ahead" : "il-ahead";

  return {
    up: { usd: feesUsd, pct: (Math.abs(feesUsd) / maxAbs) * 100 },
    down: { usd: ilUsd, pct: (Math.abs(ilUsd) / maxAbs) * 100 },
    net,
    maxAbs,
    verdict,
  };
}
