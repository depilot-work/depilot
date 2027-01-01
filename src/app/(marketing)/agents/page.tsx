import type { Metadata } from "next";
import Link from "next/link";
import { CopyButton } from "@/components/CopyButton";
import { JsonLd, agentsGraphSchema } from "@/components/seo/JsonLd";
import {
  AGENTS_URL,
  MCP_DOCS_URL,
  MCP_HTTP_URL,
  MCP_REGISTRY_NAME,
  MCP_REGISTRY_URL,
  PLUGIN_MARKETPLACE_URL,
  PLUGIN_UPDATE,
  SKILL_INSTALL,
  SKILL_UPDATE,
  SKILL_ZIP_URL,
} from "@config/app";

// The agent-facing page. It exists as its own route rather than as a section of the landing because
// the landing cannot rank for "uniswap v4 mcp server" without ceasing to be a stablecoin page: its
// title, H1 and description are the phrases the site is indexed on and do not move.
//
// The canonical below is not optional. The root layout sets `alternates: { canonical: "/" }`, which
// every route inherits — a page without its own would be canonicalised onto the landing and never
// indexed at all.
export const metadata: Metadata = {
  title: "MCP server for Uniswap v4 liquidity",
  description:
    "Hosted MCP server at depilot.work/mcp — no install, no keys — plus the agent skill and a local operator server for Uniswap v4 LP managers.",
  alternates: { canonical: "/agents" },
  openGraph: {
    type: "article",
    url: AGENTS_URL,
    title: "MCP server for Uniswap v4 liquidity — Depilot",
    description:
      "Point an agent at depilot.work/mcp and it can read positions, realised fees and which pool pays best. Add the local server when it should sign.",
  },
};

const CLAUDE_HTTP = `claude mcp add --transport http depilot ${MCP_HTTP_URL}`;
const CODEX_TOML = `[mcp_servers.depilot]\nurl = "${MCP_HTTP_URL}"`;
const CURSOR_JSON = `{\n  "mcpServers": {\n    "depilot": { "url": "${MCP_HTTP_URL}" }\n  }\n}`;
// Cursor's install deeplink: the server's own config entry, base64 JSON, under a name.
const CURSOR_INSTALL_URL =
  "cursor://anysphere.cursor-deeplink/mcp/install?name=depilot&config=" +
  encodeURIComponent(btoa(JSON.stringify({ url: MCP_HTTP_URL })));
const PLUGIN_INSTALL = `/plugin marketplace add ${PLUGIN_MARKETPLACE_URL}\n/plugin install depilot@depilot`;

const TOOLS = [
  ["get_position_history", "Every position of a manager: when it opened, its pool, its realised fees and its events."],
  ["list_operators", "Who may currently act on a manager. They can rebalance; they can never withdraw."],
  ["top_pools", "The best-paying hookless Uniswap v4 pools of a chain by fee APR over the last 24 hours — no manager needed."],
  ["rank_pools", "The manager's own pools, scored by fee APR over the last 24 hours."],
  ["suggest_move", "Whether moving a position to one of those pools is worth it, as numbers — never as calldata."],
  ["get_prices", "Token USD prices and what a recenter, move or reinvest costs in gas right now."],
  ["list_managers", "Every Manager a wallet owns, on every network."],
  ["list_strategies · get_strategy", "The Depilot Think Tank's tested strategies and the playbook for each."],
  ["watch_*", "The Depilot Watcher: its terms, a subscription for a Manager, its signals and audits."],
  ["prepare_*", "Unsigned owner transactions — create, deposit, withdraw, authorise an operator — for your wallet to sign."],
  ["quote_create_manager · create_manager", "A Manager created for you on Base, Arbitrum or Unichain by the Depilot relayer, paid ~$0.10 in USDC through x402 on Base or Arbitrum."],
  ["executor_*", "The Depilot cloud executor: your Manager run on a strategy by our relayer as its operator, paid per operation from prepaid USDC credit."],
];

// The read-only listing for the Anthropic and OpenAI directories (task_284/285): the same server and data,
// data reads only. Must match DIRECTORY_TOOLS in insight/agent/directory.ts.
const DIRECTORY_URL = `${MCP_HTTP_URL}/directory`;
const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory/connectors/unisafe";
// The Glama listing of the full server; awesome-remote-mcp-servers merges only when the site links back to it.
const GLAMA_URL = "https://glama.ai/mcp/connectors/work.depilot/mcp";
// PaidMCP listing of the hosted /mcp (paid create_manager over x402); the badge SVG is theirs, no JS, no cookies.
const PAIDMCP_URL = "https://paidmcp.dev/mcp/depilot";
const PAIDMCP_BADGE_URL = "https://paidmcp.dev/badge/depilot.svg?size=standard";
const DIRECTORY_TOOL_LINES = [
  ["list_managers", "The LP managers a wallet owns, on every chain the Depilot index covers."],
  ["list_operators", "The addresses allowed to rebalance a manager; they can never withdraw."],
  ["get_position_history", "A manager's positions: when each opened, its pool, its collected fees and its events."],
  ["list_strategies", "The Depilot Think Tank's released strategies."],
  ["get_strategy", "One Think Tank strategy in full: playbook, verified rules and manager template."],
];

export default function AgentsPage() {
  return (
    <div className="space-y-14">
      <JsonLd data={agentsGraphSchema()} />

      <section>
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">AI agents</div>
        <h1 className="font-display text-[30px] font-semibold leading-[1.1] tracking-[-.02em] sm:text-[38px]">
          Run Uniswap v4 liquidity from your AI agent
        </h1>
        <p className="mt-4 max-w-[720px] text-[15px] leading-relaxed text-tx2">
          Depilot gives an agent three levels of access, and they differ by what they need from you rather
          than by how clever they are. The first needs nothing at all: a URL. The second is documentation.
          Only the third holds a key — and even then the contract, not the agent&apos;s restraint, decides
          what it may do. Where nothing of yours can hold a key, the Depilot cloud executor holds one for you, as
          an operator and nothing more.
        </p>
      </section>

      {/* 1 — the URL */}
      <section className="rounded-[16px] border border-accent-line bg-accent-soft/30 px-5 py-5">
        <h2 className="font-display text-[19px] font-semibold">Give your agent a URL — it holds no key, it cannot sign</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          A hosted MCP server over HTTP. No install, no keys, no wallet. Your agent gets position history and
          the fees those positions actually earned, who may operate a manager, which of that manager&apos;s
          pools pays best today, a chain&apos;s hookless pools with the best fee APR over the last 24 hours even
          before you create a manager, and whether moving a position is worth it — plus the{" "}
          <Link href="/strategies" className="text-accent underline underline-offset-2">
            Think Tank strategies
          </Link>
          ,
          the Depilot Watcher, unsigned owner transactions for your wallet to sign, and a Manager created for
          you by the Depilot relayer. The server holds no key and cannot sign a transaction: anything that
          moves money or pays — a transaction, a relayer fee, a Watcher subscription — needs your wallet&apos;s
          signature.
        </p>
        <div className="mt-4 rounded-[13px] border border-line bg-s1 px-4 py-3.5">
          <div className="mb-1.5 flex items-start justify-between gap-3">
            <div className="text-[11.5px] font-semibold text-tx2">The endpoint</div>
            <CopyButton value={MCP_HTTP_URL} title="Copy the endpoint" className="shrink-0" />
          </div>
          {/* Text, not a link: this speaks JSON-RPC over POST and only sends a browser GET back here. An
              agent quoting it gets what it needs. */}
          <pre className="num overflow-x-auto text-[12.5px] leading-relaxed text-tx2">
            <code>{MCP_HTTP_URL}</code>
          </pre>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <CommandCard label="Claude Code (Claude Desktop: Settings → Connectors → add this URL)" value={CLAUDE_HTTP} />
          <CommandCard label="Codex — config.toml" value={CODEX_TOML} />
          <CommandCard label="Cursor — ~/.cursor/mcp.json, or Settings → MCP → Add, type URL" value={CURSOR_JSON} />
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5 text-[12.5px] leading-relaxed text-tx2">
            In Cursor on this machine:{" "}
            <a href={CURSOR_INSTALL_URL} className="text-accent underline underline-offset-2">
              add to Cursor
            </a>
            . In the cursor.com web dialog, paste the endpoint as the server URL and leave the OAuth fields empty
            — the server needs no sign-in.
          </div>
        </div>

        <div className="mt-4 overflow-x-auto rounded-[13px] border border-line bg-s1">
          <table className="w-full text-left text-[12.5px]">
            <thead className="text-tx3">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Tool</th>
                <th className="px-4 py-2.5 font-semibold">What it answers</th>
              </tr>
            </thead>
            <tbody className="text-tx2">
              {TOOLS.map(([name, what]) => (
                <tr key={name} className="border-t border-line">
                  <td className="num whitespace-nowrap px-4 py-2.5 text-tx">{name}</td>
                  <td className="px-4 py-2.5 leading-relaxed">{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="mt-3 max-w-[720px] text-[12.5px] leading-relaxed text-tx3">
          Every answer says which source served it and how current that source is: the Depilot history
          service, with a scan of the chain&apos;s logs behind it. An empty answer
          is an answer; a source that cannot answer says so instead of returning nothing.
        </p>
        <p className="mt-2 max-w-[720px] text-[12.5px] leading-relaxed text-tx3">
          Listed in the official MCP Registry as{" "}
          <a href={MCP_REGISTRY_URL} className="num text-accent underline underline-offset-2">
            {MCP_REGISTRY_NAME}
          </a>
          , so MCP clients and catalogs that read the registry find it by name. Glama keeps an independent score
          of its tool definitions:{" "}
          <a href={GLAMA_URL} className="text-accent underline underline-offset-2">
            glama.ai/mcp/connectors/work.depilot/mcp
          </a>
          . Paid tools and their prices are listed on PaidMCP:{" "}
          <a href={PAIDMCP_URL} className="text-accent underline underline-offset-2">
            paidmcp.dev/mcp/depilot
          </a>
          .
        </p>
        <a href={PAIDMCP_URL} className="mt-2 inline-block" aria-label="Depilot on PaidMCP">
          {/* eslint-disable-next-line @next/next/no-img-element -- third-party SVG badge; fixed size, no CLS */}
          <img
            src={PAIDMCP_BADGE_URL}
            alt="Listed on PaidMCP"
            width={239}
            height={40}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="block h-10 w-auto max-w-full"
          />
        </a>
      </section>

      {/* 1b — the read-only directory listing */}
      <section id="directory">
        <h2 className="font-display text-[19px] font-semibold">The read-only listing — {DIRECTORY_URL.replace("https://", "")}</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          The same hosted server, limited to reading data: the version made for the Claude and ChatGPT
          connector directories. Streamable HTTP, no authentication. Read-only: it builds no transactions, holds no
          keys and takes no payments. Changes to a manager are made by its owner in the app. What{" "}
          <span className="num">/mcp</span> has and this does not: unsigned owner transactions, the paid services
          (the Watcher, relayed manager creation, the cloud executor), and pool ranking, move suggestions and
          prices, whose figures come from Uniswap&apos;s data service rather than from Depilot&apos;s own index and
          the chain.
        </p>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          Listed in the Claude directory:{" "}
          <a href={CLAUDE_DIRECTORY_URL} className="text-accent underline underline-offset-2">
            claude.ai/directory/connectors/unisafe
          </a>
          .
        </p>
        <div className="mt-3 grid gap-2">
          <CommandCard label="Claude Code" value={`claude mcp add --transport http unisafe-insight ${DIRECTORY_URL}`} />
        </div>
        <div className="mt-3 overflow-x-auto rounded-[13px] border border-line">
          <table className="w-full text-left text-[12.5px] text-tx2">
            <tbody>
              {DIRECTORY_TOOL_LINES.map(([name, what]) => (
                <tr key={name} className="border-t border-line first:border-t-0">
                  <td className="num whitespace-nowrap px-4 py-2.5 text-tx">{name}</td>
                  <td className="px-4 py-2.5 leading-relaxed">{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2 — the skill */}
      <section>
        <h2 className="font-display text-[19px] font-semibold">Give your agent the manual — the skill</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          A folder of documentation connected to nothing: what a Manager NFT is, how a Stable manager differs
          from a Volatile one, what the fees are, and which steps need your signature as the owner — with the
          link for each. No keys, no configuration, and it is the whole story on a client that cannot run a
          local process. The hosted server above serves the same skill as MCP resources, so an agent given
          only the URL still gets the manual rather than bare tool descriptions.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <CommandCard label="Codex, Cursor and other agents" value={SKILL_INSTALL} />
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5 text-[12.5px] leading-relaxed text-tx2">
            On claude.ai and Claude Desktop, download{" "}
            <a href={SKILL_ZIP_URL} className="text-accent underline underline-offset-2">
              the skill zip
            </a>{" "}
            and upload it under Skills.
          </div>
          <CommandCard label="Update the skill later (Codex, Cursor and other agents)" value={SKILL_UPDATE} />
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5 text-[12.5px] leading-relaxed text-tx2">
            On claude.ai and Claude Desktop an update is the same download and upload again — the uploaded copy
            does not refresh itself.
          </div>
        </div>
      </section>

      {/* 3 — the key */}
      <section>
        <h2 className="font-display text-[19px] font-semibold">Give your agent an operator key — the local server</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          <span className="num">@depilot/operator</span> runs on your machine and signs: allocate idle balance,
          recenter a position, move liquidity from one of your pools into another, claim fees and reinvest.
          You authorise its address with one transaction and revoke it with one. It can never withdraw funds,
          change the price oracle or authorise another operator — that boundary is in the contract, not in the
          agent&apos;s good behaviour — and its swaps and liquidity adds are checked against a Chainlink price
          and fail closed.
        </p>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          Reading moved out of it: history, operators and pool ranking come from the hosted server. The half
          that holds the key builds, simulates and checks every transaction itself, against the chain: its
          operator tools call nothing but the RPC. Its autopilot tools also read prices and history from the
          hosted server — numbers that steer which step it proposes, never a transaction to sign — and the
          contract and the oracle still decide whether that step goes through.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <CommandCard label="Claude Code — the skill and this server in one plugin" value={PLUGIN_INSTALL} />
          <CommandCard label="Claude Code — update the plugin by hand (in your shell; then /reload-plugins in an open session)" value={PLUGIN_UPDATE} />
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5 text-[12.5px] leading-relaxed text-tx2 sm:col-span-2">
            Claude Code does not auto-update third-party marketplaces by default. To get new releases
            automatically, open <span className="num">/plugin</span> → Marketplaces → depilot → Enable
            auto-update. The local server itself is fetched fresh by <span className="num">npx</span> on every
            start.
          </div>
          <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5 text-[12.5px] leading-relaxed text-tx2 sm:col-span-2">
            Needs Node 20 or newer on the machine where your key lives.{" "}
            <a
              href={MCP_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline underline-offset-2"
            >
              Setup, tools and the safety model →
            </a>
          </div>
        </div>
      </section>

      {/* 4 — no key on your side at all (task_273) */}
      <section>
        <h2 className="font-display text-[19px] font-semibold">No machine for a key? The cloud executor</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          In claude.ai, on a phone, or in any agent that only has the URL above, nothing can run the local
          server. The Depilot cloud executor does its job instead: you allow our relayer&apos;s address as
          your Manager&apos;s operator, sign a mandate — the strategy, how many operations and how many dollars a
          day, until when — and add USDC credit through x402. The executor then runs the strategy&apos;s rules
          every ten minutes; what the rules leave to judgement goes to a model, and anything it is unsure of
          is held, not sent. Each operation it sends is charged its gas × 1.5 from the credit, with a small
          minimum per network.
        </p>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          It is an operator like any other, so the same boundary holds: it can never withdraw. One transaction
          from you — revoking the operator — or a signed stop ends it at once. From an agent:{" "}
          <span className="num">executor_terms</span> → <span className="num">prepare_set_operator</span> →{" "}
          <span className="num">executor_prepare</span> → your signature → <span className="num">executor_subscribe</span> →{" "}
          <span className="num">executor_topup</span>. In the app: your Manager → Operators → Cloud executor.
        </p>
      </section>

      <section className="rounded-[16px] border border-line bg-s1 px-5 py-5">
        <h2 className="font-display text-[17px] font-semibold">What an agent can never do</h2>
        <p className="mt-2 max-w-[720px] text-[13.5px] leading-relaxed text-tx2">
          Withdraw your funds to any address, change the price oracle, or authorise another operator. Those
          are the NFT holder&apos;s alone, enforced by the manager&apos;s own code. An operator moves liquidity
          around inside the manager, one operation per transaction, and nothing else — and one transaction from
          you, or a transfer of the NFT, takes even that away. Within the oracle&apos;s tolerance an operation
          can still cost a little slippage, and an operator can leave funds idle: authorise agents you trust to
          do the work.
        </p>
        <p className="mt-3 text-[13.5px] text-tx2">
          New to Depilot?{" "}
          <Link href="/" className="text-accent underline underline-offset-2">
            Stablecoin and volatile LP managers on Uniswap v4
          </Link>{" "}
          explains the product itself.
        </p>
      </section>
    </div>
  );
}

function CommandCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[13px] border border-line bg-s1 px-4 py-3.5">
      <div className="mb-1.5 flex items-start justify-between gap-3">
        <div className="text-[11.5px] font-semibold text-tx2">{label}</div>
        <CopyButton value={value} title="Copy" className="shrink-0" />
      </div>
      <pre className="num overflow-x-auto text-[12px] leading-relaxed text-tx2">
        <code>{value}</code>
      </pre>
    </div>
  );
}
