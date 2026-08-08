# task_055 — The hero still sells one product, and the agent story is a wall of text

## Why

`task_053` put Volatile on the landing and `task_054` gave it a working CTA, but neither touched the
part people actually see. Above the fold the badge said "NFT-owned", the H1 says stablecoins, and
Volatile appeared exactly once — as a subordinate clause in the fourth sentence of a paragraph. A
visitor who came for ETH/USDC had to read to the end of a paragraph, or scroll, to learn we serve
them at all.

The `#ai` section had the opposite problem: the claim that matters most there — *an agent can manage
this and can never take the money* — was two prose cards. That is the first objection anyone has
about handing keys to an agent, and prose is the worst format for it.

And the FAQ explained one of the three APR numbers the site shows. The other two, including the one
on every position card, were documented only inside the agent skill.

## Constraints this had to respect

- The H1, `APP_TAGLINE` and `<title>` do **not** change. They are the stablecoin phrasing the site is
  indexed on (`docs/seo-post-deploy.md:20`, `task_053:15-16`), the domain is young, and `/` is the
  only indexable URL. Volatile reaches the first screen by **addition**, never by substitution.
- No claims of an audit, a TVL, a user count, or an APR as a promise (`task_053:39`).
- Hooked pools stay unadvertised — `OpenVolatileLPManager` (ORACLE_TYPE 3002) is not supported by this
  frontend (`src/lib/product.ts`).
- FAQ answers stay plain text: the same array feeds the FAQPage JSON-LD (`src/content/landing.ts:2`).

## What changed

**Hero** (`src/app/page.tsx`) — H1 byte-identical. The badge now reads
`Stable & Volatile · Uniswap v4 · non-custodial`; a new `<h2>` under the H1 says "Any Uniswap v4 pair,
not just stablecoins."; two product plates (Stable / Volatile, one line and example pairs each) sit
under the CTA row and link to `#managers`. The plates go *below* the buttons deliberately, so the
primary action stays the highest thing on a phone. The paragraph lost its now-duplicated Volatile
clause but kept every stablecoin term it had — the H2 and the plates only add semantics.

**`src/components/AgentTrustBoundary.tsx`** (new) — the trust boundary as a diagram, at the top of
`#ai`: You → your AI agent → your Manager, with the grant on the first edge (`setOperator`), the four
permitted calls on the second, a return strip for revocation, and two lists — what an authorized
agent may do (allocate, recenter, claim, reinvest-on-Stable) and what it can never do (withdraw,
change the oracle, authorize another operator). Every line is checked against `mcp/README.md`
§"Why this is safe" and FAQ items 12–13; no new vocabulary was invented.

Built with `HowItWorks`' technique — badge grid, one `<svg>` per gap anchored in the same
`calc(% ± px)` system, CSS-triangle arrowheads, accent hex inline because inline styles bypass
Tailwind's purge, connectors `lg:`-only. Two things it does differently, both on purpose:

- The overlay is clipped to the badge row's height. The first version arced the revoke edge back under
  the row and drew a green line straight through all three node descriptions; the return edge is its
  own full-width strip now, and it carries its label at every width.
- It is **not** `role="img"`. Wrapping it as one image would hide the permission text from screen
  readers and from crawlers, and those sentences are the whole point (`task_033:126-128`). Only the
  decorative connectors are `aria-hidden`.

**FAQ** (`src/content/landing.ts`) — the old "How is the APR on the Manager NFT calculated?" item is
now two: "How is the APR calculated?" (the fee-APR formula, the averaging window and its `· 14d` /
`· 24h` label, and the fact that it describes the *pool* — an out-of-range position earns nothing
while the number beside it stays positive) and "Why do the APR numbers on unisafe not match each
other?" (pool APR vs the Manager page's weighted Avg APR vs the on-chain figure in the NFT artwork).
Wording follows `mcp/plugin/skills/envelop-mcp-lp/references/product.md:70-84`, which already said
this correctly to agents and not to users. 13 items → 14, and `faqSchema(FAQ_ITEMS)` picks both up
for free.

**SEO / AI-visibility** — `public/llms.txt` was never updated by task_053: it still described
"stablecoin pools only" and linked `/create`, which has been a 307 since task_054. Rewritten for two
products with `/app?create=stable|volatile` links. `public/llms-full.txt` carried a hand-copied FAQ
that had drifted to 11 pre-Volatile items; its FAQ block is regenerated from `FAQ_ITEMS` and its
product sections rewritten. Three honest keywords added to `APP_KEYWORDS` (fee APR, agent
management, MCP), none removed.

**`src/content/landing.test.ts`** (new) — the guard that was missing. It asserts the `llms-full.txt`
FAQ matches `FAQ_ITEMS` question-for-question and answer-for-answer (normalising typographic vs
straight quotes, which legitimately differ between HTML and a plain-text file), that questions are
unique, and that answers carry no markup. Nothing in the build regenerates that file, and
`task_042:98-99` had already filed this drift as a known problem with no owner.

## Verified

`npm run lint`, `npm run typecheck`, `npx vitest run --project app` — 59 files, 807 tests, green.
Against the production build on :3210:

```
H1                    → Keep your stablecoins safe and earn on Uniswap v4   (unchanged)
ld+json blocks        → 4 (Organization, WebSite, SoftwareApplication, FAQPage)
Question entries      → 14, matching <details> count
canonical             → https://unisafe.envelop.is
"How is the APR calculated?" present in the server-rendered HTML
```

Screenshots of the hero and of `#ai` reviewed at 1280px; the infographic was re-cut once after the
first version's revoke arc overlapped the node text.

## Not done here

- The `HowItWorks` chips are still stablecoin glyphs and its return arc still encodes `reinvest`,
  which is Stable-only. Deliberate when task_053 wrote it; still true.
- Visual baselines are not re-cut. 30 of 44 already fail on master (`task_053:87-90`), and this task
  changes the hero and adds a section, so landing snapshots are expected to differ.
