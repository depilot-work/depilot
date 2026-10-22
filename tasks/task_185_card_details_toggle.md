# task_185 — open one position's details from its own card

## Symptom
The product owner: on the manager's Portfolio, the Lite/Advanced switch is hard to reach while
working through a long list of positions. The switch sits in the manager nav, above the hero, the
idle summary and the pool chips. To read one position's details the user scrolls up to it, flips the
whole page to Advanced (every card unfolds, the list grows several screens), scrolls back down to find
the card, and does the same again to fold it.

## Evidence
- `src/app/manager/[chainId]/[address]/page.tsx` passed the global `mode === "advanced"` to every
  `PositionCard`. Nothing on a card could change what that card showed.
- `PositionCard`'s top row (identity, value/APR, earned, actions) is the whole card in Lite. The
  details (earned breakdown, composition, range, pool fees, technical fields, history) render only
  when `advanced`.
- On the Arbitrum Volatile manager `0xa3d8…bb04` (two positions), a Lite card is one ~70 px row.
  The same card in Advanced is roughly ten times taller on desktop (see the
  `manager-positions-retail-expanded` baseline), and taller still at phone width.

## Cause
The mode was all-or-nothing. It was designed as a depth setting for the whole app (task_013/014), and
no per-card disclosure existed.

## What was done
- `src/components/manager/cardDetails.ts` (new):
  - `isExpanded`, `toggleFlip`, `allExpanded`, `flipsForAll` — pure helpers over a set of salts
    flipped against the global mode.
  - `rowClickToggles` — the row-click filter: no toggle when the click landed inside
    `button,a,input,select,summary,label,[role=button],[data-no-toggle]` within the row, or when it
    ended a non-empty text selection.
  - `useDetailFlips(scope)` — the page's state. The scope is `mode:chainId:manager`. When it changes,
    the set reads as empty in that render and is dropped before commit, so switching Lite →
    Advanced → Lite does not bring old flips back. Its first version only read a stale set as empty;
    the unit test caught that the flips came back when the mode returned.
- Manager page:
  - Each card gets `advanced={isExpanded(salt, flipped, advanced)}` and `onToggleDetails={toggle}`.
    One stable function takes the salt, so the card body builds no per-card closures or objects (the
    React Compiler trap from task_037).
  - The override is symmetric: in global Advanced, a click collapses that card. Several cards can be
    open at once. Nothing is persisted. `ModeProvider` and `ModeSwitch` are unchanged.
  - The "Open positions · N" row gets an "Expand all" / "Collapse all" text button when there is more
    than one position. It sets the flips so every card reaches the target state and leaves the global
    mode alone.
- `PositionCard`:
  - The top row is the click zone, with `cursor-pointer group/pos`. It is not given `role=button` or
    `tabIndex`, because it contains buttons.
  - The keyboard and screen-reader path is a real `<button type="button">` at the end of the actions
    (after Recenter). It carries `aria-expanded`, `aria-controls` pointing at the details wrapper
    (`useId`; the wrapper is always rendered and empty while collapsed), the label
    "Show/Hide details for USDC/USDT 0.01%" and the title "Show details" / "Hide details". It shows
    `ChevronRight` rotated down or up, and the rotation is dropped under reduced motion. It turns
    accent while the row is hovered.
  - A "Hide details" ghost button sits at the end of the open details.
  - On a collapse the user made from the card, after the commit (`requestAnimationFrame`), the card
    scrolls back under the sticky header if its top has gone above the header's bottom. The scroll is
    instant under reduced motion. `scroll-mt` matches the measured header: 71 px from `sm` up, 91 px
    below it, where the network name wraps. Expanding never scrolls. There is no height animation.
- Visual suite: new route `manager-positions` (`/manager/42161/0xa3d8…bb04`, retail and advanced) and
  a variant `manager-positions-retail-expanded`, where the first card is opened from its chevron in
  Lite. Fixtures were recorded for that manager (`VISUAL_RECORD=1`, only the new tests), and the
  baselines were captured in the CI image (`test:visual:ci:update`).
  - This departs from the spec, which named `manager-portfolio-retail-expanded`. The suite's
    `manager-portfolio` manager (`0xb70E…` on Ethereum) has no open positions, so its page renders no
    card. Its existing baselines therefore do not change, and a click there has nothing to open.

## Tests
- `src/components/manager/PositionCard.test.tsx`:
  - a click on the pair name toggles the details and `aria-expanded`;
  - the chevron's label and title name the pair and the state;
  - Collect fees, Move and Recenter fire their handlers and do not toggle;
  - a CopyButton inside the details does not toggle;
  - the chevron is a native `type="button"`, focusable, and toggles from Enter or Space;
  - `aria-controls` matches the details region, which is empty while collapsed;
  - a click that ends a text selection does not toggle;
  - with global Advanced, a click on the row, and then the bottom "Hide details", collapse.
- `src/components/manager/cardDetails.test.ts`:
  - flip semantics in both modes, and the immutability of `toggleFlip`;
  - "Expand all" vs "Collapse all" label logic in both modes;
  - `flipsForAll` reaches every target from either mode;
  - the `rowClickToggles` cases;
  - `useDetailFlips`: a change of global mode drops every flip (and switching back does not restore
    them), a change of manager drops them, and the toggle stays stable within one scope.
- Visual: `manager-positions-{retail,advanced}-{desktop,mobile}` and
  `manager-positions-retail-expanded-{desktop,mobile}`.

## Not here
- At 360–390 px the manager page already scrolls sideways: `scrollWidth` is 593, the same as the
  master baseline `manager-portfolio-retail-mobile` (594 px wide). The cause is the ManagerNav row with
  the mode switch, and it is not related to this change. Within the card, the chevron stays on the
  actions line. At that width "Collect fees" wraps onto two lines, because the line has 40 px less room.
