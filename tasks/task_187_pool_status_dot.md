# task_187 — the dot on an "Available pools" chip says something: pool status + "you hold a position here"

## Symptom
Portfolio → "Available pools": every chip ends in a softly pulsing green dot. It was the same on every
pool, always, so it meant nothing — and it looked exactly like the "in range" dot on a position card,
which does mean something.

## Evidence
- `src/components/manager/AvailablePools.tsx:58` rendered `<span className="dot-live" />` with no
  condition.
- `.dot-live` (`src/app/globals.css`) is the in-range dot `PositionCard.tsx` uses: one glyph, two meanings.
- The data to give it a meaning is already on the page: the lens `info.pools` carries `sqrtPriceX96` and
  active `liquidity` per configured pool (`page.tsx`, `poolLiquidity`), the manager's positions carry their
  own price and range, and `usePoolAprs` reads the same `/api/pool` cache entry as the position cards.

## Cause
The chip was drawn from the redesign mock-up, where the dot was decoration. Nobody wired it to data.

## Owner's rule
**Pulse = the manager has a position in this pool. Colour = how the pool looks: green fine, red wrong.**

## Fix (phase 1 — only what the page already has, no new request)
- `src/lib/poolStatus.ts` — pure `poolStatus(input) → { variant, pulse, label }`, first match wins:

  | # | Variant | Look | When | Tooltip / aria-label |
  |---|---|---|---|---|
  | 1 | `bad` | red `danger` #FF7A7A, filled + 2px ring | lens `liquidity === 0n` or `sqrtPriceX96 === 0n` | "No active liquidity at the current price — don't allocate here" |
  | 1 | `bad` | same | the index answered and refused the pool's record (`reason` on `/api/pool`, `PoolStatsRejected`) | "The index reports an impossible balance for this pool — check it before allocating" |
  | 2 | `warn` | amber `warn` #FFC76B, filled | the manager has a position here and any of them is out of range (`inRange`) | "Your position is out of range — earning no fees; recenter needed" |
  | 3 | `idle` | grey `tx3`, hollow ring | APR resolved and `apr.pct === 0` | "No fees in the last 24h — little trading in this pool" |
  | – | `unknown` | grey, dashed hollow ring | APR request still in flight (so a chip does not flash green, then grey) | "Status unavailable" |
  | 4 | `ok` | mint `accent` #34E3AC, filled | a price is known, **or** the APR is > 0 | "Healthy · fee APR X% (24h)" (window as the APR has it; just "Healthy" with no APR source) |
  | 5 | `unknown` | grey, dashed hollow ring | none of the above (no price, no APR) | "Status unavailable" |

  Pulse whenever the manager holds ≥ 1 position in the pool, whatever the colour; the label then gets
  "· you have N position(s)". Positions still loading → no pulse yet.
- Why `ok` also accepts "APR > 0" without a price: when the lens is not used, `useManagerInfo` assembles
  the view from direct reads (`assembleManagerView`), and `pools(i)` returns only the PoolKey — no price.
  The visual fixtures run that path, and every chip came out "Status unavailable". A pool that paid fees
  in the last window has a price. Where the manager holds a position, its own `sqrtPriceX96` is used as the
  pool's price (same pool, same read).
- `src/components/ui/PoolStatusDot.tsx` — `role="img"`, `aria-label` and `title` = the label. Shape differs
  per state so colour is not the only signal. Not `.dot-live`: that stays "in range" on the position card.
  Variant classes are written out literally — Tailwind drops `@layer components` classes it cannot find
  in the sources, and a template-built `pool-dot--${variant}` rendered nothing.
- `globals.css` — `.pool-dot*` classes; `@media (prefers-reduced-motion: reduce)` turns off the pulse of
  both `.dot-live` and `.pool-dot--pulse`.
- `usePool.ts` keeps `reason` from the route (it has been on the wire since task_125); `usePoolAprs`
  exposes `pending(poolId)` and `rejected(poolId)` from the same cache entries, no extra fetch.
- `AvailablePools` takes `positions` (one prop in `page.tsx`), groups them by `poolIdOf`, and shows a small
  "hook" text badge on a pool whose `key.hooks` is not zero. The colour does not change for hooks.

## Tests
- `src/lib/poolStatus.test.ts` — each state, priority order (bad > warn > idle > ok), the pulse rule
  including "loading positions do not pulse", tooltip text, ok-without-price on APR > 0.
- `src/components/ui/PoolStatusDot.test.tsx` — found by role `img` with the label as its name, `title`,
  pulse class only with a position.
- `src/hooks/usePoolAprs.test.tsx` — `pending` while a pool is in flight, `rejected` carries the reason,
  never pending on a chain with no source.
- Visual: the old dot was masked (`.dot-live`); the new one is not — with fixtures it is deterministic and
  the suite freezes animations. `manager-portfolio-*` re-baselined deliberately
  (`--update-snapshots=all`; the diff is under the 1% threshold, so a plain update would have kept the old
  green dots in the baseline). The fixture manager holds no positions, so all six chips are `ok` there.

## Next step — phase 2 (not here)
Oracle-based states, need an oracle read per manager:
- red "Operator actions paused" when the oracle's spot deviation exceeds `maxSpotDeviationBps`, or feeds are
  missing/stale (`lib/oracleReference.ts`);
- amber "Near the oracle limit" at > 0.8 × the limit (same ratio as the monitor's `MONITOR_SPOT_CLEAR_RATIO`).
Also worth a look: chips on chain 1 render without a lens price (direct-read path) — if the lens can serve
that manager, `liquidity === 0n` becomes detectable there too.

## Verify after deploy
Open a manager with a position: its pool's chip pulses, hover says "· you have 1 position"; a pool without
one is still. With reduced motion on in the OS, nothing pulses.
