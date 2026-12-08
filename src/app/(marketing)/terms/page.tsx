import type { Metadata } from "next";
import Link from "next/link";
import { ENVELOP_URL, SITE_URL } from "@config/app";

// Terms of use (task_284: the OpenAI plugin directory asks for a terms-of-service URL, the Anthropic
// directory for documentation and support). Plain statements about what the services do and do not do;
// each names the component it is about — change it with the component and bump TERMS_UPDATED.

const TERMS_UPDATED = "2026-12-08";

export const metadata: Metadata = {
  title: "Terms",
  description: "What unisafe, its hosted MCP server, the Watcher and the cloud executor do — and what they do not promise.",
  alternates: { canonical: "/terms" },
  openGraph: { type: "article", url: `${SITE_URL}/terms`, title: "Terms — unisafe" },
};

const ITEMS: [string, string][] = [
  [
    "What unisafe is",
    "Software: non-custodial smart contracts for Uniswap v4 liquidity (a manager is an NFT you own), this site, a hosted MCP server for AI agents, the Watcher, Envelop's relayer and cloud executor, and a local server you run yourself. Using them is your decision and at your own risk.",
  ],
  [
    "Not advice",
    "Nothing here — pool rankings, APR figures, move suggestions, Think Tank strategies, answers of the chat or of an agent using our tools — is investment, financial, legal or tax advice. Figures are estimates from public data and can be wrong or stale; past fees do not predict future ones.",
  ],
  [
    "Your keys and your funds",
    "We never hold your keys and cannot sign for you. Funds sit in your manager on-chain; only its owner can withdraw. An operator you allow — including Envelop's cloud executor — can move liquidity within the manager under the limits the contract enforces, never withdraw it. Revoking an operator is yours to do at any time.",
  ],
  [
    "Risks of DeFi",
    "Liquidity provision can lose value: price moves (impermanent loss), a stablecoin losing its peg, positions going out of range and earning nothing, smart-contract bugs in our contracts or in Uniswap, oracle and RPC failures, network congestion and gas costs. No review of the contracts guarantees they are free of bugs; their source is public — read it before you rely on them.",
  ],
  [
    "Strategies and experimental parts",
    "Think Tank strategies are tested on paper before release and marked by maturity; a strategy that did well on paper can lose money live. New services are marked as early or experimental where they are; they can change or stop.",
  ],
  [
    "Paid services",
    "The Watcher, relayed manager creation and cloud-executor credit are paid in USDC through x402, at the price shown before you sign. Payments are final: executor credit is spent on gas with the markup stated in its terms and is not refunded.",
  ],
  [
    "Availability",
    "The services are provided as they are, without a guarantee of uptime or of any result. On-chain contracts keep working without them: you can always act on your manager directly or in the app.",
  ],
  [
    "Acceptable use",
    "Do not attack, overload or try to bypass the limits of the services, and do not use them where that is unlawful for you. Rate limits apply to the hosted server.",
  ],
  [
    "Privacy",
    "What each service keeps is described on the privacy page.",
  ],
];

export default function TermsPage() {
  return (
    <div className="max-w-[760px] space-y-8">
      <section>
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Terms</div>
        <h1 className="font-display text-[30px] font-semibold leading-[1.1] tracking-[-.02em]">Terms of use</h1>
        <p className="mt-4 text-[14px] leading-relaxed text-tx2">
          These terms cover unisafe — this site, the hosted MCP server for agents, the Watcher, Envelop&apos;s relayer
          and cloud executor — provided by Envelop. Updated {TERMS_UPDATED}.
        </p>
      </section>
      <dl className="space-y-5">
        {ITEMS.map(([k, v]) => (
          <div key={k}>
            <dt className="font-display text-[15.5px] font-semibold text-tx">{k}</dt>
            <dd className="mt-1 text-[13.5px] leading-relaxed text-tx2">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[13.5px] leading-relaxed text-tx2">
        Questions:{" "}
        <a href={ENVELOP_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
          Envelop
        </a>
        . See also{" "}
        <Link href="/privacy" className="text-accent underline underline-offset-2">
          Privacy
        </Link>
        . Back to{" "}
        <Link href="/" className="text-accent underline underline-offset-2">
          unisafe
        </Link>
        .
      </p>
    </div>
  );
}
