# Follow the price (envelop/follow-price 1.0.0)

For Volatile managers. The rules decide almost everything; a brain is asked only in two cases.

## What the rules do
- **Recenter** a position that left its range by more than `hysteresisFrac` of its width and stayed
  out for `dwellMin` minutes. The new range is centred on the price oracle's reference (an operator's
  range must sit there) and is `2 × sigmas × hourly volatility × √horizonHours` wide, rounded to the
  pool's tick spacing, never under `minSpacings` spacings and never over `maxPct` %. Until a day of
  price samples exists the width stays what it was.
- **Narrow** a position that is in range but more than `ratioAbove` times wider than the target —
  only if the fees it would add pay the gas back within `paybackDays`. A range narrower than
  `ratioBelow` × the target is not touched while it earns; its next recenter uses the target width.
- **Allocate idle** balances above `minUsd` onto a position that sits on the reference, after any
  recenter of it.
- Every action waits `cooldownHours` after the last one on the same position and must pay its gas
  back `gasCoverMultiple` times over within `paybackDays` at the position's own fee rate.

## When you are asked (judge)
- `recenter_churn`: a position needed more than `perDay` recenters in a day. The price is whipping
  through the range. Prefer **hold** (let it come back) or a wider range over another recenter; never
  choose a candidate whose payback is longer than its cooldown.
- `heartbeat`: a daily look. Hold unless a candidate is clearly worth it; say what you saw.

## Never
- Move liquidity to another pool (this strategy does not), withdraw (an operator cannot), or act on a
  candidate the engine did not offer.
