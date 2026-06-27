# Handoff: unisafe Dashboard & Create Flow Redesign

## Overview
A dark, crypto-native redesign of the **unisafe** app (Envelop's "keep your stable safe & earn with Uniswap" product). It covers the two primary surfaces:

1. **My Managers** list / landing — manager (NFT) cards + a "How it works" flow infographic + a compact Protocol Treasury footer.
2. **Manager detail** — Portfolio, Deposit, Allocate, Withdraw, and Operators tabs, plus a **Create Manager** modal (3-step wizard).

A Manager is an **NFT** that custodies stablecoins and opens **one position per Uniswap v4 pool**. The redesign's goals were: stronger visual hierarchy, a premium/trustworthy feel, and turning raw data dumps (and a raw `viem` error) into legible UI.

---

## About the Design Files
The file in this bundle — `Unisafe Dashboard.dc.html` — is a **design reference created in HTML**. It is a prototype showing the intended look, layout, and interaction, **not production code to copy directly**.

> ⚠️ The HTML uses a small in-house templating runtime (`<x-dc>`, `<sc-for>`, `<sc-if>`, a `Component` logic class). **Ignore that runtime.** It exists only to make the prototype interactive. Do not try to port it.

Your task: **recreate these designs in the existing Next.js app**, using its established stack — React components, your styling solution (CSS Modules / Tailwind / styled-components — whatever the repo already uses), your data layer (wagmi/viem hooks, etc.), and your existing wallet/chain plumbing. Match the visual spec precisely; wire it to real on-chain data.

The prototype uses **hard-coded placeholder data** (balances, addresses, APRs, token amounts). All of it must be replaced with live data from your contracts/subgraph. Treat numbers in the mock as formatting examples only.

## Fidelity
**High-fidelity (hifi).** Final colors, typography, spacing, radii, and interactions are specified below and should be reproduced pixel-faithfully using your codebase's components. Where the mock wraps awkwardly, note it's tuned for a **~1160px max content width** (see Layout).

---

## Design Tokens

### Colors (CSS custom properties in the mock — map these to your theme)
| Token | Value | Use |
|---|---|---|
| `--bg` | `#0A0C10` | App background (near-black, cool) |
| `--s1` | `#101319` | Surface 1 — cards |
| `--s2` | `#161A22` | Surface 2 — inputs, chips, nested |
| `--s3` | `#1D222C` | Surface 3 — tracks, hover |
| `--line` | `rgba(255,255,255,.07)` | Hairline borders |
| `--line2` | `rgba(255,255,255,.11)` | Stronger borders |
| `--tx` | `#EAEEF4` | Primary text |
| `--tx2` | `#9AA4B2` | Secondary text |
| `--tx3` | `#626C7A` | Tertiary / labels |
| `--accent` | `#34E3AC` | Envelop mint — primary accent, CTAs, in-range |
| `--accent-soft` | `rgba(52,227,172,.12)` | Accent fills / tinted surfaces |
| `--accent-line` | `rgba(52,227,172,.30)` | Accent borders |
| `--danger` | `#FF7A7A` | Destructive (Revoke) |
| `--warn` | `#FFC76B` | Out-of-range, swap notices, descriptor warning |

> Primary buttons use accent bg `#34E3AC` with **text color `#03110C`** (near-black on mint), font-weight 700.

### Token (coin) brand colors — used for round token glyph chips
ETH `#627EEA` (Ξ) · USDC `#2775CA` ($) · WBTC `#F7931A` (฿) · USDT `#26A17B` (₮) · DAI `#F5AC37` (◈). Unknown token → `#555` + first letter. In production prefer real token logos.

### Typography (Google Fonts)
- **Space Grotesk** (600/700) — headings, numbers, manager names, big stat values. Letter-spacing roughly `-0.02em` on large numbers.
- **Hanken Grotesk** (400–700) — body / UI text. This is the default `body` font.
- **JetBrains Mono** (400–600) — all addresses, amounts, IDs, tick ranges, monetary mono readouts.

Type scale seen in mock: hero number 42px/600; section H2 17–22px/600; card titles 14–16px/600; body 13.5–14.5px; labels 11–12.5px; mono data 11–15px. **Don't go below ~11px.**

### Radii
Cards 16–20px · modals 22px · inputs/inner 11–14px · chips/buttons 8–13px · pills 20px · token glyphs 50%.

### Spacing & layout
- Max content width **1160px**, centered, horizontal padding 28px.
- Sticky header height ~64px, `background: rgba(10,12,16,.78)` + `backdrop-filter: blur(14px)`, bottom `--line`.
- Card padding 18–24px; gaps 8–18px. Prefer fl/grid + `gap`.

### Shadows / effects
- Primary CTA: `box-shadow: 0 6px 20px -8px var(--accent-line)`.
- Modal: `box-shadow: 0 30px 80px -20px rgba(0,0,0,.7)`.
- Hero "glow": radial `--accent-soft` blur behind the total value.
- In-range status dot: `box-shadow: 0 0 7px var(--accent)` + a subtle 2s opacity pulse.

### Animations
Keep subtle. Modal/toast rise+fade ~0.2–0.3s. **Do not** apply entrance fades to whole page/tab containers (they caused invisible content in the prototype's renderer — a renderer quirk, but the lesson stands: don't gate primary content behind opacity animations).

---

## Screens / Views

### 1. Header (global, both screens)
- Left: logo mark (concentric mint rings + dot) + `unisafe` wordmark (Space Grotesk 700, accent) + `v0.1.0` mono pill + tagline "Keep your stable safe & earn with Uniswap" (`--tx2`).
- Right: **network indicator** (Unichain gradient glyph `linear-gradient(135deg,#FF4FD8,#FF8A3D)` + name) and **wallet button** (mono truncated address `0xB729…93B2` + pulsing accent dot).
  - ⚠️ **Single network only (Unichain).** There is no multichain switching — the header network control is an indicator, not a selector. Don't build a chain dropdown.

### 2. My Managers (list / landing)
**Layout:** header row ("My Managers" H1 30px + subtitle, and a primary **Create manager** button right-aligned). Below: responsive grid of manager cards `repeat(auto-fill, minmax(330px, 1fr))`, gap 18px, plus a dashed "New manager" tile as the last cell. Then the **How it works** infographic. Then the **footer** (compact treasury + "Powered by Envelop").

**Manager card (NFT card):**
- Top row: **NFT artwork tile** (56×56, radius 14) on the left — in the mock it's a generative mint orb with concentric rings + `#<tokenId>` label. **In production this must render the image from the NFT's `tokenURI` metadata.** Beside it: manager name (Space Grotesk 16/600), short address (mono, `--tx3`) with an **"NFT" badge** (accent, tiny), and chain pill right-aligned.
- **Total value managed** — big number (Space Grotesk 27/600, tabular-nums) + caption.
- Divider, then **"Stablecoins held"** row: overlapping round token glyph chips (26px, `-8px` overlap, 2px `#0D1015` border) for the stablecoins this manager holds positions in.
- Footer stats: two mini tiles — **Pools** (count) and **Avg APR** (accent).
- Whole card is a click target → manager detail. Hover: `border-color: --accent-line`, `translateY(-2px)`.

**"How it works" flow infographic:**
- Eyebrow "HOW IT WORKS" (accent) + H2 "From idle stablecoins to compounding yield".
- A panel (`linear-gradient(180deg,--s1,#0C0F14)`, border, radius 18) containing a **5-step flow**, each step = an **icon badge** (42×42, radius 12, accent-soft bg/border, accent SVG icon) above a title + description (+ token chips on some steps).
- The 5 steps (icons are simple 19px stroke SVGs, `currentColor` = accent):
  1. **Stables on your wallet** — wallet icon — chips: `[USDC]` (one stable).
  2. **Create & Fund** — shield-plus icon — chips: `[USDC]` (one stable). Copy: "Create a Manager (an NFT) and move your stablecoin onto its balance."
  3. **Deploy to Uniswap pools** — share-nodes icon — chips: `[USDC, USDT, DAI, FRAX]` (many).
  4. **Earn & compound fees** — refresh icon — chips: `[USDC, USDT, DAI, FRAX]`. Copy: "Collect fees to the Manager or reinvest them back into the position."
  5. **Withdraw anytime** — exit-arrow icon — chips: `[USDC, USDT, DAI, FRAX]`. Copy: "Exit to any stablecoin, sent to any address you choose."
- **Connectors** are an absolutely-positioned SVG overlay (`viewBox 0 0 1000 106`, `preserveAspectRatio="none"`) over the badge row:
  - 4 **forward arcs** between consecutive badges — gentle upward quadratic arcs, stroke `--accent-line` 1.5, each ending in a **filled accent triangle** pointing right into the next badge.
  - 1 **return arc** from step 4 (Earn) **back to** step 3 (Deploy), bowing **downward** (∪) below the badges, stroke `--accent` 1.5, ending in a filled accent triangle whose tip is rotated up-left so the arc enters its side and points into the Deploy badge. This expresses the **compound loop**.
  - In a real build, an inline SVG with proper (non-distorted) coordinates is cleaner — replicate the *shapes*: shallow forward arrows + one downward return arrow to Deploy.
- Below the panel: a **Protocol fee** note (icon + text): "On every fee claim, **10%** is routed to the protocol Treasury — the rest stays in your Manager."

**Footer (compact Protocol Treasury + brand):**
- Top border, single row, space-between. Left: small "PROTOCOL TREASURY" label + mono total, a divider, then small token chips (22px) each with their USD value — low emphasis. Right: "Powered by **Envelop**". The treasury is intentionally **de-emphasized** (footer-scale), not a hero section. Data = assets accrued from the 10% protocol fee.

### 3. Manager detail
**Top:** back link ("← all managers"). **Tab bar** (Portfolio / Deposit / Allocate / Withdraw / Operators) with an underline-active style, and an **"Advanced" toggle** on the right that reveals full addresses + extra technical fields throughout.

#### 3a. Portfolio tab — hierarchy is **summary → available pools → open positions**
- **Hero** (gradient panel, radius 20, accent glow): manager name + chain pill; truncated address with copy button (full address when Advanced on); "Total value managed" big hero number (42/600); a **24h change** pill (accent, ▲) ; and a 2×2 **quick-stats** grid (Pools, In range `2/3`, Avg APR (accent), Owner (mono)).
- **Descriptor notice** (this replaces the raw `viem` error in the current app): an amber, dismissible inline card — icon + "Position descriptor not connected" + "Link a descriptor so your Uniswap positions render as NFTs. This doesn't move funds." + **Connect descriptor** button. Tone: calm, informative, **never show raw error strings to users.**
- **Available pools** — *low emphasis*, compact. A small uppercase "AVAILABLE POOLS" label + count, then a wrap of compact chips: overlapping token glyphs (22px) + pair name + fee + a status dot. This is deliberately small (it was previously over-emphasized).
- **Open positions** — *the focus*. Section header "Open positions" + count. One card per position (one position per pool):
  - Header: token-pair glyphs + pair name + `#<positionId>` (mono) + in/out-of-range badge (accent vs warn, with dot); right side: **Position value** (Space Grotesk 20/600) + **APR** (accent mono 18).
  - Two-column body: **Composition** tile (token amounts + USD each) and **Price range** tile (a horizontal range bar with a fill band + current-price marker, and Min / Current(accent) / Max labels).
  - Footer row: **Unclaimed fees** ($ accent + mono `token0 + token1` breakdown) and **Collect fees** + **Manage** buttons.
  - **Advanced** (when toggle on): a grid of Position NFT ID, Pool ID (copyable), Liquidity, Tick range, sqrtPriceX96.

#### 3b. Deposit tab
Single card (max 520px): "Deposit funds" + helper, amount input with **MAX** + token selector (USDC), balance readout, network-fee line, full-width accent **Deposit** CTA. Funds land non-custodial & idle until allocated.

#### 3c. Allocate tab — **open/top-up one position per pool, in a single transaction**
This encodes the core mechanic — read carefully:
- Intro: "Open or top up one position per pool from idle stablecoins. Selected pools deploy in a single transaction."
- **Idle on manager balance** summary: chips of each idle stablecoin + USD.
- One **row per available pool**. Each row:
  - Token-pair glyphs + pair name + an action label: **"Top up · #<posId>"** if a position already exists in that pool, else **"Open new position"** (accent for existing). *One position per pool — you either open the one position or add to it; never two.*
  - A `$` amount input + **MAX** (MAX = the pool's max from both idle balances).
  - A "You deploy" preview showing the **token split** (half/half by USD → token amounts, e.g. `12.84 ETH + 29,690 USDC`).
  - **Swap detection:** if the idle balance of the *paired* stablecoin is insufficient for the position, show an amber chip: **"⇄ Swap ~$X → TOKEN · short on TOKEN"**. (Mechanic: if you lack the paired stable to open/top-up, part is swapped.)
  - A row is "included" when its amount > 0 (border turns accent).
- **Batch bar** (sticky-ish summary): "N positions to open · M to top up", total **Deploying** $, total **Swaps** $, and a single **Execute · N positions** button (disabled until ≥1 row has an amount). **One transaction creates at most one position per pool.**

#### 3d. Withdraw tab — **destination is the key feature**
- "Send funds to any address. Allocated liquidity is unwound first."
- **Destination** picker — three cards: **My wallet** (your EOA, shows address), **Manager** (shows manager address), **Custom address**. EOA is the default. Selecting **Custom** reveals a `0x…` address input.
- A **"Funds go to"** confirmation strip always shows the resolved recipient (accent when valid).
- Amount input + MAX + token (USDC), withdrawable readout.
- CTA "**Withdraw to <my wallet | Manager | address>**". Disabled until a custom address is a valid `0x…` (≥ 8 chars in the mock; use real checksum/ENS validation in prod).

#### 3e. Operators tab
"Addresses allowed to manage liquidity on your behalf." + **Add operator**. List rows: status dot + mono address + role pill (Allocator / Withdrawer) + "since" date + **Revoke** (hover → danger). Advanced toggle shows full addresses.

### 4. Create Manager modal (3-step wizard)
Overlay (`rgba(5,7,10,.7)` + blur), centered card max 560px, radius 22. Header "Create manager" + close. A 3-dot **stepper** (Setup → Pools → Review). Clicking the backdrop closes; clicks inside don't.
- **Step 1 — Setup:** Manager **name** input; **Network** is a single read-only "Unichain" row labeled "Only network" (⚠️ **no multichain selector**). Continue.
- **Step 2 — Pools:** a **segmented switch with 3 modes**:
  1. **Presets** — pick one of 3 risk presets (Conservative / Balanced / Aggressive), each showing pool count + est. APR (single-select radio).
  2. **Select pools** — checkable list of pools (token glyphs + pair + fee + spacing).
  3. **Pool ID** — paste a Uniswap v4 pool ID + **Add**; shows a removable list (empty state when none).
  Footer: Back + **Review (N selected)** where N reflects the active mode.
- **Step 3 — Review:** summary rows (Name, Network = Unichain, Pools count, Deploy cost) → **Deploy manager**.
- **Step 4 — Success:** check badge + "Manager deployed" + "Open manager".

---

## Interactions & Behavior
- **Navigation:** list ↔ detail via card click / back link (client-side; in Next.js use routes, e.g. `/managers` and `/managers/[address]`, with `?tab=` for the active tab).
- **Tabs & Advanced** are local UI state. Advanced reveals full addresses + technical position fields everywhere.
- **Copy buttons** copy the full address and fire a small bottom-center **toast** ("… copied"); auto-dismiss ~2.2s. Reuse a toast for "Transaction submitted", "Withdrawal submitted → <addr>", "Descriptor connected".
- **Allocate:** typing an amount recomputes token split, swap need, and the batch totals live; Execute disabled with 0 rows.
- **Withdraw:** destination selection swaps the resolved recipient + CTA label; custom requires valid address.
- **Create modal:** stepper advances/retreats; Review count = active pool-mode's selection.
- **Hover states:** cards lift + accent border; buttons brighten (`filter: brightness(1.08)`) or shift to accent border/text; Revoke → danger.
- **Status semantics:** in-range = accent (+pulsing dot), out-of-range = warn. Swap-needed = warn chip.

## State Management
Local/UI state in the mock: active screen, active tab, `advanced` toggle, descriptor-notice dismissed, create-modal open + step + form (`name`, `poolMode`, `preset`, selected `pools[]`, `manualIds[]`), allocate per-pool amounts map, withdraw destination + custom address, transient toast.

In the real app, replace mock data with live reads/writes:
- Managers list + each manager's NFT metadata image (`tokenURI`), TVL, held stablecoins, pool count, APR.
- Per-manager: positions (composition, price range, in-range, unclaimed fees, tick range, liquidity, sqrtPriceX96, poolId), idle balances, operators, available pools.
- Mutations: deposit, allocate (batched multi-pool open/top-up with optional swaps), collect/reinvest fees, withdraw-to-address, create manager, add/revoke operator. Wire to your wagmi/viem contract hooks; surface errors as friendly notices (see descriptor pattern) — **never raw `viem` strings.**

## Assets
- **Fonts:** Space Grotesk, Hanken Grotesk, JetBrains Mono (Google Fonts) — load via `next/font` for best perf.
- **Icons:** simple inline stroke SVGs (wallet, shield-plus, share-nodes, refresh, exit, shield, copy, check, warning, chevrons). Recreate with your icon set (e.g. lucide/heroicons) matching the same shapes.
- **Token glyphs:** the mock uses colored circles with a unicode symbol per token. **Prefer real token logos** in production.
- **NFT artwork:** the manager card art is a placeholder generative orb — render the actual NFT image from metadata.
- **Logo:** the unisafe mark is a small inline SVG (concentric mint rings + dot) — use your real brand asset.

## Files
- `Unisafe Dashboard.dc.html` — the full interactive design reference (all screens, tabs, the Create modal, and the flow infographic). Open it in a browser to click through every state. Read it for exact markup/measurements; ignore the `<x-dc>` / `Component` runtime.

## Notes
- Aligns with the **Envelop** brand (mint accent, "Powered by Envelop"). Use your existing brand system where one exists.
- The mock is tuned for ~1160px content width; make it responsive in the real build (cards already use an auto-fill grid; the 5-step flow and 2-col position bodies should stack on narrow viewports).
