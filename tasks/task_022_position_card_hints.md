# task_022 — explain the Advanced position card: copyable salt + a "?" hint on every metric

Goal: make the Advanced-mode open-position card legible to someone who does not carry Uniswap v4
internals in their head, and let them copy the position salt.

## Why

The lower half of `PositionCard` in Advanced mode is a grid of ten raw protocol values —
`Position salt`, `Liquidity`, `sqrtPriceX96`, `Capital efficiency` — with nothing saying what any of
them mean. Only two carried an explanation, and those hung off the *value* as a native `title=`
rather than off the label. Meanwhile `Pool ID` had a copy button and the salt, which is just as much
a 66-character hex string you need in full for operator work, did not.

## What changed

| File | Purpose |
|---|---|
| `src/components/ui/InfoHint.tsx` **(new)** | The "?" affordance. A **toggletip**, not a tooltip. |
| `src/components/ui/InfoHint.test.tsx` **(new)** | Accessible name, `aria-describedby` wiring, Escape, click-outside, edge anchoring. |
| `src/components/manager/positionHints.ts` **(new)** | The hint copy, one constant per field, with the Uniswap definitions it is built on quoted in the header. |
| `src/components/manager/PositionCard.tsx` | `Field` takes `hint` / `hintAlign`; all ten grid fields and the three Advanced section headings get one; `Position salt` gets a `CopyButton`; the two redundant `title=` attributes are dropped. |

### Why a toggletip rather than a hover tooltip

A hover-only popup — CSS `group-hover`, or any library's `Tooltip` — is unreachable on touch and
invisible to screen readers, and it fails WCAG 1.4.13, which requires hover content to be
dismissible (Escape) and hoverable (the pointer can move onto it without it vanishing). Since the
trigger here is a dedicated "?" whose only job is to reveal text, the correct pattern is a disclosure:
a real `<button>` with `aria-expanded`, opened by click/tap **or** hover **or** keyboard focus, closed
by Escape, click-outside or pointer-leave, with `aria-describedby` pointing at the text — a
*description*, not a label. The popup sits inside the hovered wrapper so it is hoverable, and the tap
target is padded to 24px (WCAG 2.5.8) while the glyph stays 13px.

Adding `@base-ui/react` or `@radix-ui/react-popover` was considered and rejected: this app has seven
runtime dependencies and no UI library at all (`CopyButton` inlines its own SVGs — "No icon lib"),
and ~40 lines of local code covers the one place hints are needed. Revisit if hints spread across the
app or start needing collision detection this cannot express.

### Positioning

The consumer grid is `grid-cols-2 sm:grid-cols-3`, so which fields sit in the last column *changes
with the breakpoint*. `InfoHint` therefore takes an `align` of `start` | `end` | `end-sm-start` |
`start-sm-end`, and each field passes the one matching the column it occupies at both widths. No
positioning library, no runtime measurement, and nothing overflows the card at either width.

## Verified in a browser

Against the live Arbitrum manager `0x60723973ABF3BBC2ce7EB4400B728390D55e264b` (three open
positions), at 1280px and 420px: all thirteen "?" triggers present with the expected accessible
names, every popup inside the viewport at both widths (including the last column and the bottom
row), hover opens and pointer-leave closes, and the card carries two copy buttons — Pool ID and,
now, Position salt.

**Visual baselines were deliberately not regenerated.** `manager-portfolio-*` is already stale on
master for unrelated reasons: the baseline shows a "Manage" button and a six-field grid that the
current card no longer renders, and its fixture manager (`0xb70Ec5…`) has since had all its
positions closed, so the snapshot contains no position card at all. Refreshing it here would bake
"Open positions · 0" into the baseline and quietly drop `PositionCard` from visual coverage. Pointing
that fixture at a manager that still has positions is its own task.

## Hint copy

Every hint says what the value **is** and how to read it **here**, in two or three sentences.
Definitions are taken from developers.uniswap.org and quoted in the header of `positionHints.ts`:
salt exists "to distinguish positions of the same range on the same pool"; a tick is "a boundary
between discrete price points" and a price range is "any interval between two ticks"; accrued fees
"act like a credit when modifying liquidity"; impermanent loss is "the opportunity cost experienced
by liquidity providers when token prices change relative to simply holding the tokens". The
capital-efficiency wording matches the v3 whitepaper formula the card already computes.
