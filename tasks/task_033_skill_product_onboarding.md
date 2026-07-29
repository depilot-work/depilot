# task_033 — the skill as a first contact with unisafe, and where it can run at all

Goal: someone whose first encounter with unisafe is an agent gets a real answer — what a Manager is, what
it costs, what happens in what order, and which half of that only they can do in the browser. And an
agent that finds no tools in the session knows whether that is a missing install or a client that can
never run this server, and says so instead of guessing.

## Why

Two gaps, both from the same assumption. task_032 rewrote the skill for an operator agent that already
has a manager, an authorized address and a connected server:

1. **The product is never explained.** `SKILL.md` opens mid-story: manager, Stable vs Volatile, operator,
   idle balance, salt — all assumed. Worse, roughly half the lifecycle is **impossible** for the agent:
   creating a manager, funding it, withdrawing, `setOperator`, `setPriceOracle`, transferring or retiring
   the NFT are owner-only browser actions. Without that split written down, the agent either fails
   quietly at something it was never allowed to do, or leaves the human waiting for it.

   The wording already exists and is canonical — `src/content/landing.ts` (the FAQ, which also feeds the
   JSON-LD), `src/components/HowItWorks.tsx` (the five lifecycle steps),
   `src/components/CreateManagerModal.tsx` (the Stable/Volatile one-liners),
   `src/components/manager/OracleSection.tsx` (the operator-swap guard). Reuse it; don't invent a second
   vocabulary for the same product.

2. **Nothing says where the server can run.** It is a local stdio process (`server.ts:215`), Node ≥ 20.9,
   with no `os`/`cpu` constraint. So: desktop and CLI clients on Linux/macOS/Windows work; a client that
   can only reach remote MCP servers (phones) will never have these tools; a cloud sandbox starts the
   process where the keystore and RPC env are not. Windows deserves its own line — `mkdirSync(0o700)` /
   `writeFileSync(0o600)` / `chmodSync` (`wallet.ts:218,228,229,310`) are no-ops on NTFS, so the
   empty-password keystore option, whose warning says "the file mode (0600) is the only protection"
   (`wallet.ts:105`), protects nothing there. Documented, not code-changed, by the owner's decision.

## Work

### 1. `mcp/skill/references/product.md` (new)

What a Manager is (a smart-contract wallet that is itself a singleton NFT; holder controls the funds;
clone from the factory; a frozen allow-list of ≤ 8 hookless v4 pools). Stable vs Volatile as a table,
keyed to the on-chain discriminator (`oracleType` 3000/3001) rather than a name. The lifecycle as a
table — step, page, what happens, **who may** — marking every browser-only step. Roles (owner /
operator / treasury) and why an operator is a bounded risk. The oracle guard in product terms. Money: no
deposit or withdrawal fee, 10% of *earned* fees, gas-only creation, and the three APR numbers that are
supposed to disagree. Newcomer traps: chains, frozen pool list, frozen Stable range, no discovery on
testnets, retiring requires an empty manager. Finally the deep links, so the agent can hand over
cleanly.

### 2. `mcp/skill/SKILL.md`

`description` gains the first-contact triggers ("unisafe", "manager NFT", "what is a manager") so the
skill actually loads for a product question. A new opening branch: the short product answer, the
you-are-at-most-an-operator line, and the no-tools case (server not connected, or a client that cannot
run one) — with the explicit rule never to compensate by asking for a private key. `product.md` joins
the reference map. Version → 3.1.0.

### 3. `mcp/skill/references/setup.md` + `mcp/README.md` §5

A "Where this can run at all" section stated as client capabilities rather than a list of apps, so it
does not rot: local process + Node ≥ 20.9 + keystore/RPC on the same machine; the Windows file-mode
caveat; phones; cloud sandboxes.

### 4. `mcp/skill.check.ts`

New third check: every app route quoted in `product.md` must exist under `src/app/**`
(`/manager/<chainId>/<address>/withdraw` → `src/app/manager/[chainId]/[address]/withdraw`). A renamed
page now fails CI instead of sending a human to a 404. The existing SKILL.md link check already covers
the new reference file.

## Verification

```bash
cd mcp && npm run typecheck && npm run check:skill && npm run build
```

`check:skill` reports tools / policy reasons / app routes; break one route in `product.md` on purpose and
it must fail. Against the live server, `get_manager_config` on a real manager should agree with what
`product.md` claims about `oracleType` and `protocolFeeBps`. Finally, read `SKILL.md` alone and answer
"what is unisafe and how do I start?" from it — it has to be enough for the first answer and to point at
`product.md` for the rest.

---

## Part 2 — say it on the outside

The work above made the skill a good first contact. Nothing said it exists. The landing page never
mentioned an agent, and `mcp/README.md` opened server-first: the skill appeared only in §6 as an
optional extra, behind a config, a keystore and an on-chain transaction. So the one entry point that
costs nothing to try was the hardest one to find.

### 5. Landing: an `#ai` section (`src/app/page.tsx`)

Between the hero and `HowItWorks`, in the existing section idiom (eyebrow + `h2` + card grid). Two
cards, in the order they cost the reader: **start with the skill** (no keys, no config — the agent can
explain the product and hand over deep links) and **then let it operate** (MCP server + `setOperator`;
allocate/recenter/claim/reinvest, never withdraw, oracle-guarded, revoked in one transaction). Under
them the three commands that actually get someone running, and a link to the README.

The hero itself keeps its copy; it only gains a quiet third CTA, "Or start from your AI agent".

Wording is lifted from the canonical sources rather than reinvented — `references/product.md`, the
README's *Why this is safe*, and `src/content/landing.ts`.

### 6. FAQ + footer (`src/content/landing.ts`, `src/components/Footer.tsx`)

Two FAQ entries — can I use an agent, and what can it *not* do. They reach the `FAQPage` JSON-LD for
free via `faqSchema(FAQ_ITEMS)`, which is also how an assistant asked about unisafe finds the answer.
The second one states the boundary outright (no withdraw, no oracle change, no new operator, one
transaction to revoke) because that is the reader's first question and it must not depend on their
scrolling as far as the section. Footer gains "AI agents".

`MCP_DOCS_URL` lands in `config/app.ts` next to `GITHUB_URL` — same value as `mcp/package.json`'s
`homepage`.

### 7. README: "Two ways in"

A new section straight after the intro, before anything about config, stating the skill-only path and
the server path in that order. §6 loses "(recommended)" — it is an entry point, not a nicety.

Its install command changes from `readlink -f "$(which envelop-mcp-lp)"` to
`"$(npm root -g)/@envelop/mcp-lp/skill"`: the package ships `skill/` (`package.json` `files`) whether or
not its bin ever reached `PATH`, which is precisely the skill-only case. Two `npx`-friendly fallbacks are
named — `npm pack`, or the directory straight from the public repo.

### Verification (part 2)

`npm run lint && npm run typecheck && npm run test:run`, plus `cd mcp && npm run check:skill`.
Then build and confirm in the **server-rendered** HTML (the landing exists for crawlers and assistants,
so client-side would not count): `id="ai"` is present, `href="/#ai"` is in the footer, and the new FAQ
questions appear inside `application/ld+json`.

Note the `/` Playwright baselines (`landing-*`) are now stale. CI does not run that suite.
