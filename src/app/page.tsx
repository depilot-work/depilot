import Link from "next/link";
import { ManagersHub } from "@/components/ManagersHub";
import { HowItWorks } from "@/components/HowItWorks";
import { JsonLd, faqSchema, softwareAppSchema } from "@/components/seo/JsonLd";
import { FAQ_ITEMS } from "@/content/landing";

// Server-rendered landing: real marketing HTML for crawlers/AI (hero, how-it-works, chains, fees, FAQ)
// with the wallet-gated app embedded as a client island (<ManagersHub />). No "use client" here.

const CHAINS = [
  { id: 1, name: "Ethereum" },
  { id: 130, name: "Unichain" },
  { id: 42161, name: "Arbitrum" },
  { id: 8453, name: "Base" },
];
const STABLES = ["USDC", "USDT", "DAI", "USDe", "PYUSD", "FRAX"];

export default function HomePage() {
  return (
    <div className="space-y-16">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-[22px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-7 py-12 sm:px-10 sm:py-16">
        <div className="pointer-events-none absolute -top-40 left-[8%] h-72 w-[560px] rounded-full bg-accent-soft blur-[10px]" />
        <div className="relative max-w-[760px]">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent-line bg-accent-soft px-3 py-1 text-[11.5px] font-semibold text-accent">
            NFT-owned · Uniswap v4 · non-custodial
          </div>
          <h1 className="font-display text-[34px] font-semibold leading-[1.08] tracking-[-.02em] sm:text-[46px]">
            Keep your stablecoins safe and earn on Uniswap&nbsp;v4
          </h1>
          <p className="mt-4 max-w-[620px] text-[15px] leading-relaxed text-tx2 sm:text-[16px]">
            unisafe is an NFT-owned vault for your stablecoins. Deposit USDC, USDT or DAI, deploy them to Uniswap v4
            stable pools in one transaction, and earn auto-compounding fees — across Ethereum, Unichain, Arbitrum and
            Base. Withdraw to any address, anytime.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link href="#app" className="btn-accent">
              Open the app
            </Link>
            <Link href="#how-it-works" className="btn-secondary">
              How it works
            </Link>
          </div>
        </div>
      </section>

      {/* App island (wallet-gated) */}
      <section id="app" className="scroll-mt-24">
        <ManagersHub />
      </section>

      <HowItWorks />

      {/* Supported chains & stablecoins */}
      <section id="chains" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Supported networks</div>
        <h2 className="mb-5 font-display text-[20px] font-semibold">Stablecoins and chains unisafe supports</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CHAINS.map((c) => (
            <div key={c.id} className="flex items-center gap-3 rounded-[13px] border border-line bg-s1 px-4 py-3.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/chains/${c.id}.svg`} alt={`${c.name} logo`} width={24} height={24} className="rounded-full" />
              <span className="text-[14px] font-semibold">{c.name}</span>
            </div>
          ))}
        </div>
        <p className="mt-4 text-[13.5px] leading-relaxed text-tx2">
          unisafe works with major USD stablecoins including {STABLES.join(", ")}. Liquidity is provided only to
          hookless Uniswap v4 stable/stable pools — pools with hooks are rejected for safety.
        </p>
      </section>

      {/* Fees & security */}
      <section id="fees" className="scroll-mt-24">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Fees &amp; security</div>
        <h2 className="mb-5 font-display text-[20px] font-semibold">Non-custodial, with fees only on what you earn</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { t: "No deposit or withdrawal fee", d: "You keep 100% of your principal. unisafe never charges to move your stablecoins in or out." },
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

      <JsonLd data={softwareAppSchema()} />
      <JsonLd data={faqSchema(FAQ_ITEMS)} />
    </div>
  );
}
