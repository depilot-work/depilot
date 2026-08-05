# task_053 — The landing sells one product, and we ship two

## Why

The landing page reads as a pure stablecoin product. "Volatile" appears on it exactly twice, and
both times as something the *AI skill* can explain — `src/app/page.tsx:74` ("how Stable differs from
Volatile") and FAQ #9 in `src/content/landing.ts:41`. Not the hero, not How it works, not Networks,
not one FAQ answer of its own, and no link to `/create/volatile` anywhere.

Volatile is not a preview. `config/deployments.json` carries a `volatileImpl` on all five configured
chains (1, 130, 1301, 8453, 42161), the create flow exists at `/create/volatile`, and allocate and
recenter are wired in the manager UI. Someone who came for ETH/USDC leaves without learning the
product does it.

The goal is to present Volatile as a first-class feature **without** breaking the stablecoin SEO core
the site already ranks on — `<title>`, `APP_TAGLINE` and the H1 stay as they are.

## What the copy may claim

From `mcp/plugin/skills/envelop-mcp-lp/references/product.md` and the code:

| | Stable | Volatile |
|---|---|---|
| Pairs | pegged (USDC/USDT…) | any *hookless* v4 pair (ETH/USDC, WBTC/USDC…) |
| Range | one per pool, set at creation, frozen | chosen per allocation |
| Positions | one per pool | many — salt = `keccak256(poolId, tickLower, tickUpper)` |
| Compounding | `reinvest` | none — claim, then allocate the fees |
| Repositioning | none | `recenter` (remove → optional swap → re-add, one tx) |

Shared: the same singleton ERC-721 contract wallet, non-custodial, up to 8 pools frozen at creation,
no deposit/withdrawal fee, 10% only on earned fees, the same operator model (an operator can never
withdraw, change the oracle or add an operator; its swaps are oracle-gated and fail closed).

Two things the copy must **not** do:

- promise pools with hooks. `OpenVolatileLPManager` (ORACLE_TYPE 3002) is not supported by this
  frontend — `src/lib/product.ts:23-28` returns `undefined` for it on purpose, and such a manager is
  invisible in the UI.
- claim an audit, a TVL, a user count or an APR. None of those are ours to state.

## What changes

- **Hero** — H1 and the badge untouched; the subhead gains one clause about running any other v4
  pair as a Volatile manager, and the CTA row a tertiary `Stable or Volatile?` link to the new
  section.
- **New section `#managers`** (`src/components/ManagerTypes.tsx`, server component, sits directly
  under the hero) — "One vault, two ways to provide liquidity": two cards, three bullets each, an
  honest risk line on the Volatile card (a position can drift out of range and stop earning until
  you recenter; holding both sides of a moving pair can end up worth less than holding the tokens —
  the app computes that impermanent loss), a shared strip with the terms both share, and CTAs to
  `/create`, `/create/volatile` and `/app`.
- **How it works** — H2 and the five step descriptions only. Step 3 promised "one position per pool"
  and step 4 promised `reinvest`; both are Stable-only. The SVG layout, icons and token chips are
  untouched.
- **Networks** — the paragraph said "major USD stablecoins … stable/stable pools" and nothing else.
  Now: Stable takes the stablecoins, Volatile takes any other v4 pair on the same networks, hookless
  either way.
- **Fees** — card 1 said "to move your stablecoins in or out"; now "tokens".
- **FAQ** — two new items ("Stable or Volatile — which manager should I pick?", "What is a Volatile
  manager?") inserted third and fourth, plus six edited answers. Questions are left alone where
  search intent sits on them; "How do I earn yield on stablecoins?" is untouched. `FAQ_ITEMS` feeds
  the FAQPage JSON-LD at `page.tsx:188`, so the schema follows for free.
- **SEO** — `APP_DESCRIPTION`, `APP_SUMMARY`, six added `APP_KEYWORDS`, the OG-image subhead and the
  manifest `name` (the last two had drifted from the hero anyway). `APP_TAGLINE` and `<title>` stay.
- **Footer** — one `Stable & Volatile` link, in its own commit: the footer renders on every route, so
  it alone invalidates all 44 visual baselines, where the rest of this task touches 4.

## Out of scope, worth its own task

`/create` and `/create/volatile` render a bare `<Notice>Connect a wallet to create a manager.</Notice>`
for a visitor with no wallet (`src/app/create/volatile/page.tsx:83`) — a thin landing for a cold click
off the marketing page. The CTAs still point there (Connect is in the header on the same screen, and
`noindex, follow` on `src/app/create/layout.tsx:4` passes the link on), but the notice deserves the
treatment `ManagersHub` gives it. A `?product=volatile` deep link into `/app` is not possible today
either: `CreateManagerModal` hard-resets `setProduct("stable")` on open (`:129`) and reads no search
param.

## Verify

```bash
npm run lint && npm run typecheck && npm run test:run && npm run build
```

Then eyeball it — `npm run build:e2e && npm run start:e2e`, and `npm run shot -- / /create/volatile`.
`curl -s localhost:3210/ | grep -c FAQPage` proves the 13-entity FAQ schema is server-rendered;
`/opengraph-image` should not overflow 630px; `/manifest.webmanifest` carries the new name.

`npm run test:visual` is diagnostic here, not a gate — the baselines are already stale on master
(30 of 44 fail before this branch, and 12 routes have none at all). A mass re-baseline is its own
task. After deploy, re-request indexing per `docs/seo-post-deploy.md:85`.
