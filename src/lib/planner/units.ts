// USD → token base units, for the allocate row builders.
//
// The obvious spelling — `parseUnits(String(usd / price), decimals)` — is wrong in two ways that both
// shipped, and both only bite on small amounts, which is exactly where nobody looks:
//
//   1. `Number.prototype.toString` switches to exponential notation below 1e-6, and a decimal-string
//      trimmer splitting on "." turns "3.939403555219842e-7" into "3.939403" — a WBTC leg 10^7 times
//      too large, which the idle guard then (correctly) refuses.
//   2. Capping the fraction at 6 digits is coarser than an 8- or 18-decimal token: "0.00000039" for
//      WBTC trims to "0.000000" and the leg silently becomes zero.
//
// So the conversion never becomes a decimal string. `ratio = usd / price` is taken to a fixed 1e12
// scale as an integer (12 significant decimals of the ratio — far below any dust threshold), and the
// decimal shift happens in bigint.
const RATIO_SCALE = 1_000_000_000_000n;
const RATIO_SCALE_N = 1e12;

/**
 * `usd` worth of a token priced at `price` USD, in base units. Always rounds **down**: these figures
 * land in an amount input and in `amount*Desired`, where rounding up past the balance is a revert.
 * Returns 0n for a non-positive or non-finite input rather than throwing — callers treat 0 as
 * "nothing to deploy", and a NaN price from an upstream feed must not take the page down.
 */
export function usdToUnits(usd: number, price: number, decimals: number): bigint {
  if (!(usd > 0) || !(price > 0)) return 0n;
  const scaled = Math.floor((usd / price) * RATIO_SCALE_N);
  if (!Number.isFinite(scaled)) return 0n;
  return (BigInt(scaled) * 10n ** BigInt(decimals)) / RATIO_SCALE;
}
