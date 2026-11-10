import Link from "next/link";
import Image from "next/image";
import { AgentTrustBoundary } from "@/components/AgentTrustBoundary";
import { CopyButton } from "@/components/CopyButton";
import { HowItWorks } from "@/components/HowItWorks";
import { ManagerTypes } from "@/components/ManagerTypes";
import { TreasurySection } from "@/components/TreasurySection";
import { FeaturedStrategies } from "@/components/strategies/FeaturedStrategies";
import { GuidedStart } from "@/components/start/GuidedStart";
import { JsonLd, faqSchema, softwareAppSchema } from "@/components/seo/JsonLd";
import { FAQ_ITEMS } from "@/content/landing";
import { MCP_DOCS_URL, MCP_HTTP_URL, PLUGIN_MARKETPLACE_URL, SKILL_INSTALL, SKILL_ZIP_URL } from "@config/app";

// Server-rendered landing: real marketing HTML for crawlers/AI (hero, how-it-works, chains, fees, FAQ,
// treasury). The wallet-gated app lives on its own route (/app). No "use client" here.

// The Think Tank row above the Hero reads a feed that refreshes every 5 minutes (task_223). Same value
// as THINK_TANK_REVALIDATE_SECONDS; a literal because Next reads segment config statically.
export const revalidate = 300;

const CHAINS = [
  { id: 1, name: "Ethereum" },
  { id: 130, name: "Unichain" },
  { id: 42161, name: "Arbitrum" },
  { id: 8453, name: "Base" },
];
const STABLES = ["USDC", "USDT", "DAI", "USDe", "PYUSD", "FRAX"];

// The two products, above the fold. The section at #managers is where they are actually explained;
// these are the one-line versions, so a visitor who came for ETH/USDC sees Volatile without scrolling.
// Wording is lifted from ManagerTypes' CARDS on purpose — one vocabulary for one product.
const HERO_PRODUCTS = [
  { title: "Stable", line: "Pegged pairs on a range you set once.", pairs: "USDC/USDT · USDC/DAI · PYUSD/USDC" },
  { title: "Volatile", line: "Any other v4 pair, on ranges you pick.", pairs: "ETH/USDC · WBTC/USDC" },
];

// One string per install block: the same value is rendered in <code> and handed to the copy button,
// so the two can never drift apart.
const CLAUDE_CODE_INSTALL = `/plugin marketplace add ${PLUGIN_MARKETPLACE_URL}
/plugin install unisafe@envelop`;
const HOSTED_INSTALL = `claude mcp add --transport http envelop-lp-insight ${MCP_HTTP_URL}`;

export default function HomePage() {
  return (
    <div className="space-y-16">
      {/* Think Tank strategies (task_223): renders nothing without a fresh feed, so the page then starts
          at the Hero exactly as before. */}
      <FeaturedStrategies />

      {/* Hero */}
      <section className="relative overflow-hidden rounded-[22px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-7 py-12 sm:px-10 sm:py-16">
        <div className="pointer-events-none absolute -top-40 left-[8%] h-72 w-[560px] rounded-full bg-accent-soft blur-[10px]" />
        <div className="relative max-w-[760px]">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent-line bg-accent-soft px-3 py-1 text-[11.5px] font-semibold text-accent">
            Stable &amp; Volatile · Uniswap v4 · non-custodial
          </div>
          {/* The H1 is the phrase the site is indexed and ranked on — it does not change (see
              docs/seo-post-deploy.md and tasks/task_053_landing_volatile_copy.md). Volatile reaches the
              first screen through the badge, the H2 below and the two product plates instead, which
              ADD "any pair" semantics rather than trading the stablecoin ones away. */}
          <h1 className="font-display text-[34px] font-semibold leading-[1.08] tracking-[-.02em] sm:text-[46px]">
            Keep your stablecoins safe and earn on Uniswap&nbsp;v4
          </h1>
          <h2 className="mt-3 font-display text-[17px] font-semibold leading-snug text-tx2 sm:text-[19px]">
            Any Uniswap v4 pair, not just stablecoins.
          </h2>
          <p className="mt-4 max-w-[620px] text-[15px] leading-relaxed text-tx2 sm:text-[16px]">
            unisafe is an NFT-owned vault for your liquidity. Deposit USDC, USDT or DAI and earn auto-compounding fees
            in Uniswap v4 stable pools — or run any other v4 pair, ETH/USDC included, on ranges you choose. One
            transaction to deploy, across Ethereum, Unichain, Arbitrum and Base. Withdraw to any address, anytime.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link href="/app" prefetch={false} className="btn-accent">
              Open the app
            </Link>
            <Link href="#how-it-works" className="btn-secondary">
              How it works
            </Link>
            <Link href="#managers" className="text-[13.5px] text-tx2 underline underline-offset-4 hover:text-tx">
              Stable or Volatile?
            </Link>
            <Link href="/agents" className="text-[13.5px] text-tx2 underline underline-offset-4 hover:text-tx">
              Or start from your AI agent
            </Link>
          </div>

          {/* task_243: the newcomer entry — a composer and quick-start chips that open a 4-question
              conversation. Below the CTAs, so "Open the app" stays the first action for those who know. */}
          <GuidedStart />

          {/* The agent entry point, in the first screen, as TEXT. It is not a link on purpose: the
              endpoint speaks JSON-RPC over POST and only redirects a browser GET to /agents, so a click
              would take a person away from here. Printed literally it is also the form an agent quotes back,
              which is the audience this line is for. Nothing above it moves — the H1, the H2 and the
              two product plates are what the site ranks on. */}
          <p className="mt-5 max-w-[620px] text-[13.5px] leading-relaxed text-tx2">
            <strong className="text-tx">Already using an AI agent?</strong> Give it{" "}
            <code className="num rounded-[7px] border border-line2 bg-s1 px-1.5 py-0.5 text-[12.5px] text-tx">
              {MCP_HTTP_URL}
            </code>{" "}
            — no install, no keys — and it can read your positions, the fees they have actually earned, and
            which of your pools pays best.{" "}
            <Link href="/agents" className="text-accent underline underline-offset-2">
              Agent setup →
            </Link>
          </p>

          {/* Below the CTAs, not above them: the primary action stays the highest thing on a phone. */}
          <div className="mt-7 grid gap-2.5 sm:grid-cols-2">
            {HERO_PRODUCTS.map((p) => (
              <Link
                key={p.title}
                href="#managers"
                className="rounded-[13px] border border-line bg-s1/70 px-4 py-3.5 transition hover:border-accent-line"
              >
                <div className="text-[13.5px] font-semibold text-accent">{p.title}</div>
                <div className="mt-1 text-[12.5px] leading-relaxed text-tx2">{p.line}</div>
                <div className="mt-1.5 text-[11.5px] text-tx3">{p.pairs}</div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <ManagerTypes />

      {/* AI agents — the skill first (no keys, nothing connected), the operator server second. The two
          cards are the two real levels of access, in that order, because one of them costs nothing to try. */}
      <section id="ai" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">AI agents</div>
        <h2 className="mb-2 font-display text-[20px] font-semibold">Use unisafe from your own AI agent</h2>
        <p className="mb-5 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          Three ways in, ordered by what they ask of you rather than by what they can do. The first is a URL
          and needs nothing installed; the second is documentation; only the third holds a key.
        </p>

        {/* The picture goes first: "what can it do to my money" is the question people arrive with, and
            the two cards below only answer it if they are still reading by then. */}
        <AgentTrustBoundary />

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-[13px] border border-accent-line bg-accent-soft/25 px-4 py-4">
            <div className="text-[14px] font-semibold">Give it a URL — it reads, it cannot sign</div>
            <div className="mt-1.5 text-[12.5px] leading-relaxed text-tx2">
              Hosted, over HTTP: position history and the fees they earned, who may operate a manager, which
              of its pools pays best today, and whether a move is worth it. No install, no keys, no wallet —
              and it holds no key, so nothing it says can move money.
            </div>
          </div>
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-4">
            <div className="text-[14px] font-semibold">Give it the manual — the skill</div>
            <div className="mt-1.5 text-[12.5px] leading-relaxed text-tx2">
              One folder and your agent knows the product: what a Manager NFT is, how Stable differs from
              Volatile, what the fees are, and which steps only you can do in the browser — with the link to
              each. Nothing is connected and nothing can move.
            </div>
          </div>
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-4">
            <div className="text-[14px] font-semibold">Give it an operator key — the local server</div>
            <div className="mt-1.5 text-[12.5px] leading-relaxed text-tx2">
              Runs on your machine and signs: allocate, recenter, move liquidity between your pools, claim and
              reinvest. It can never withdraw, change the price oracle or add another operator, its swaps are
              oracle-guarded and fail closed, and one transaction revokes it.
            </div>
          </div>
        </div>

        {/* Two commands, because there are two kinds of client: Claude Code installs the plugin (skill AND
            server, and it keeps itself updated), everyone else takes the skill folder from the hosted zip.
            Both URLs come from config/app.ts, which mcp/skill.check.ts holds against what the build
            actually writes into public/. */}
        {/* The command scrolls, the copy button must not — hence overflow-x-auto on the <pre>, not on
            the card. Both commands carry a long URL, so copying by hand is where people lose them. */}
        <div className="mt-3 space-y-2">
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5">
            <div className="mb-1.5 flex items-start justify-between gap-3">
              <div className="text-[11.5px] font-semibold text-tx2">Any MCP client — the hosted read server</div>
              <CopyButton value={HOSTED_INSTALL} title="Copy the command" className="shrink-0" />
            </div>
            <pre className="num overflow-x-auto text-[12px] leading-relaxed text-tx2">
              <code>{HOSTED_INSTALL}</code>
            </pre>
          </div>
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5">
            <div className="mb-1.5 flex items-start justify-between gap-3">
              <div className="text-[11.5px] font-semibold text-tx2">Claude Code — skill and local server in one step</div>
              <CopyButton value={CLAUDE_CODE_INSTALL} title="Copy install commands" className="shrink-0" />
            </div>
            <pre className="num overflow-x-auto text-[12px] leading-relaxed text-tx2">
              <code>{CLAUDE_CODE_INSTALL}</code>
            </pre>
          </div>
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5">
            <div className="mb-1.5 flex items-start justify-between gap-3">
              <div className="text-[11.5px] font-semibold text-tx2">Codex, Cursor and other agents — the skill</div>
              <CopyButton value={SKILL_INSTALL} title="Copy install command" className="shrink-0" />
            </div>
            <pre className="num overflow-x-auto text-[12px] leading-relaxed text-tx2">
              <code>{SKILL_INSTALL}</code>
            </pre>
          </div>
        </div>
        <p className="mt-3 text-[13px] leading-relaxed text-tx2">
          Works with Claude Code, Codex or any MCP client that can run a local process. On claude.ai, upload
          the{" "}
          <a href={SKILL_ZIP_URL} className="text-accent underline underline-offset-2">
            skill zip
          </a>{" "}
          by hand — the operator server needs a local process, but the skill alone still explains the product.{" "}
          <a
            href={MCP_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-2"
          >
            Full setup, tools and safety model →
          </a>{" "}
          <Link href="/agents" className="text-accent underline underline-offset-2">
            Everything on one page →
          </Link>
        </p>
      </section>

      <HowItWorks />

      {/* Supported chains & stablecoins */}
      <section id="chains" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Supported networks</div>
        <h2 className="mb-5 font-display text-[20px] font-semibold">Networks, stablecoins and pairs unisafe supports</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CHAINS.map((c) => (
            <div key={c.id} className="flex items-center gap-3 rounded-[13px] border border-line bg-s1 px-4 py-3.5">
              {/* Local /public chain logo — unoptimized: SVGs are already vectors (skips the optimizer + its SVG guard). */}
              <Image src={`/chains/${c.id}.svg`} alt={`${c.name} logo`} width={24} height={24} className="rounded-full" unoptimized />
              <span className="text-[14px] font-semibold">{c.name}</span>
            </div>
          ))}
        </div>
        <p className="mt-4 text-[13.5px] leading-relaxed text-tx2">
          Stable managers work with the major USD stablecoins — {STABLES.join(", ")} — in stable/stable pools.
          Volatile managers run on the same networks and take any other Uniswap v4 pair, ETH/USDC and WBTC/USDC
          included. Either way, liquidity only ever goes into hookless Uniswap v4 pools: pools with hooks are
          rejected, on both products.
        </p>
      </section>

      {/* Fees & security */}
      <section id="fees" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Fees &amp; security</div>
        <h2 className="mb-5 font-display text-[20px] font-semibold">Non-custodial, with fees only on what you earn</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { t: "No deposit or withdrawal fee", d: "You keep 100% of your principal. unisafe never charges to move tokens in or out." },
            { t: "10% protocol fee on earned fees", d: "A 10% fee applies only to the trading fees you earn — the remaining 90% stays in your Manager." },
            { t: "You hold the keys", d: "Each Manager is your own contract-wallet — a singleton ERC-721 NFT. Only the NFT holder can move funds; operators can manage but never withdraw." },
          ].map((f) => (
            <div key={f.t} className="rounded-[13px] border border-line bg-s1 px-4 py-4">
              <div className="text-[14px] font-semibold">{f.t}</div>
              <div className="mt-1.5 text-[12.5px] leading-relaxed text-tx2">{f.d}</div>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">FAQ</div>
        <h2 className="mb-5 font-display text-[20px] font-semibold">Frequently asked questions</h2>
        <div className="space-y-2.5">
          {FAQ_ITEMS.map((f) => (
            <details key={f.q} className="group rounded-[13px] border border-line bg-s1 px-4 py-3.5">
              <summary className="cursor-pointer list-none text-[14px] font-semibold marker:hidden">{f.q}</summary>
              <p className="mt-2 text-[13px] leading-relaxed text-tx2">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <TreasurySection />

      <JsonLd data={softwareAppSchema()} />
      <JsonLd data={faqSchema(FAQ_ITEMS)} />
    </div>
  );
}
