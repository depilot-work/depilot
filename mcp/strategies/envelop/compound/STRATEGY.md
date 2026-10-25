# Compound fees (envelop/compound 1.0.0)

For Stable managers, whose ranges are fixed by the manager itself.

## What the rules do
- **Reinvest** a position's unclaimed fees once they are worth `multiple` times the gas of doing it,
  at most once per `cooldownHours`.
- **Allocate idle** stablecoins above `minUsd` into the manager's positions.

## When you are asked (judge)
- `heartbeat`: a daily look. Hold unless a candidate is clearly worth it; say what you saw.

## Never
- Re-pool the manager or consolidate positions — those are the owner's decisions, not this strategy's.
