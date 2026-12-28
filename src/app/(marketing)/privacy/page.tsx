import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT_EMAIL, OPERATOR_NAME, SITE_URL } from "@config/app";

// What unisafe keeps about the people and agents who use it (task_273: the plugin directory asks for a
// privacy policy of a plugin that connects to a remote MCP server). Each statement names the component
// it is about, so a change in that component is a change here — bump PRIVACY_UPDATED with it.

const PRIVACY_UPDATED = "2026-12-28";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Depilot, its hosted MCP server, the Watcher and the cloud executor keep — and what they never hold.",
  alternates: { canonical: "/privacy" },
  openGraph: { type: "article", url: `${SITE_URL}/privacy`, title: "Privacy — Depilot" },
};

const ITEMS: [string, string][] = [
  [
    "Your keys",
    "Never. The site, the hosted MCP server and the Watcher hold no key of yours and cannot sign for you. The local depilot-operator server keeps its operator key in an encrypted keystore on your own machine; it never sends it anywhere. The relayer and cloud executor sign with Envelop's own key, as an operator you allowed — never with yours.",
  ],
  [
    "On-chain data",
    "Managers, positions, operators and every transaction are public on the blockchain. The site and the hosted server read them; that is not data we collect, and nobody can delete it.",
  ],
  [
    "Analytics on the site",
    "Google Analytics 4, loaded through Google Tag Manager after the page has painted: pages viewed, the network and product chosen, wallet connections counted as events. No wallet address is sent to it, and Google Signals is off. Google keeps event-level data for 2 months (its shortest setting) and user-level data for 14 months.",
  ],
  [
    "Error reports",
    "When a page fails in your browser, the error, the page, the browser's language and whether the page was machine-translated are sent to our server so we can fix it. No wallet address and no cookies. The report file is rotated weekly and deleted after about nine weeks.",
  ],
  [
    "The chat on the home page",
    "Your question goes to the language-model provider that answers it (Anthropic first, Moonshot as a fallback). We do not log or store questions; we count how many were asked per day. The provider handles the question under its own API terms.",
  ],
  [
    "The hosted MCP server",
    "Both endpoints — the full one at /mcp and the read-only directory listing at /mcp/directory. Counted per day: how many sessions each client name opened (\"claude-code\", \"cursor\") and how many times each tool was called. The daily counts are kept for 35 days. Each new session also writes one diagnostic log line with the client's name, protocol version and user agent; that log is capped at 2 MB, overwritten as it fills and cleared on every redeploy, so it rarely spans more than a few days. The server stores no IP addresses and no tool arguments — so no record of which wallet anyone asked about. (The web server's access log below still sees the IP, as any web server does.)",
  ],
  [
    "The Watcher",
    "For a subscription: the manager, its owner's address, the strategy and positions watched, the period paid and — if you connect it — your Telegram chat id, to send you the alerts. /stop in the bot forgets the chat id. A log of sent messages (time, chat id, a shortened manager address) is kept for 90 days. The subscription record itself stays after it ends, as the record of what was paid for, until you ask us to delete it.",
  ],
  [
    "Payments (x402)",
    "A payment for a Watcher subscription, a relayed manager creation or executor credit is a USDC authorization your wallet signs; it settles on-chain through Coinbase's x402 facilitator. We keep the payer address and the authorization's id with the subscription, operation or credit it paid for, to refuse it if it is presented twice; they go with that record.",
  ],
  [
    "The relayer and the cloud executor",
    "For a created manager: its owner, the payer and the transaction, kept for 180 days after the operation finishes. For the executor: the signed mandate (manager, owner, strategy, limits, expiry), the credit, a ledger of top-ups and charges with their transactions, and the engine's journal of what it decided and why. The journal keeps the last 300 decisions per manager and the ledger the last 20,000 entries; the mandate and the credit balance are kept while the mandate runs and afterwards for accounting, until you ask us to delete them. On-chain transactions stay public regardless.",
  ],
  [
    "Age",
    "Depilot is not intended for anyone under 18, and we do not knowingly collect anything about people under 18.",
  ],
  [
    "Infrastructure",
    "The site runs behind Cloudflare, which sees requests as any CDN does. Our web server's access log records each request's IP address, user agent, path and status, for security and diagnostics, and is deleted after 14 days. IP addresses are also used in memory to rate-limit requests; that is not stored. Our own diagnostic logs (RPC proxy calls, refused requests) keep only the first 7 characters of an IP address and are deleted after about nine weeks. Reads of the chain go through RPC providers, which see the addresses being read.",
  ],
];

export default function PrivacyPage() {
  return (
    <div className="max-w-[760px] space-y-8">
      <section>
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Privacy</div>
        <h1 className="font-display text-[30px] font-semibold leading-[1.1] tracking-[-.02em]">What Depilot keeps — and what it never holds</h1>
        <p className="mt-4 text-[14px] leading-relaxed text-tx2">
          Depilot is a set of non-custodial contracts and the services around them: this site, a hosted MCP
          server for agents, the Watcher, the relayer and cloud executor, and a local server you run
          yourself, operated by {OPERATOR_NAME}. Here is everything each of them keeps, and for how long. We keep no backup copies of any of it. Updated {PRIVACY_UPDATED}.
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
        Questions or a deletion request for anything above that is not on-chain:{" "}
        <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent underline underline-offset-2">
          {CONTACT_EMAIL}
        </a>
        . Back to{" "}
        <Link href="/" className="text-accent underline underline-offset-2">
          Depilot
        </Link>
        .
      </p>
    </div>
  );
}
