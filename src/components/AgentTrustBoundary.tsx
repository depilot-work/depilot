import type { ReactNode } from "react";
import { WalletIcon, ShareNodesIcon, ShieldPlusIcon } from "@/components/ui/Icon";

// The trust boundary, drawn. The #ai section already said in prose that an agent can manage but never
// withdraw; nobody read it. This is the same claim as a picture, and every line of it is checked
// against mcp/README.md §"Why this is safe" and FAQ items 11–12 in src/content/landing.ts — one
// vocabulary for one product, per tasks/task_033_skill_product_onboarding.md.
//
// Drawing technique is HowItWorks': node badges on a grid, one <svg> per gap anchored in the same
// responsive calc(% ± px) system, CSS-triangle arrowheads, accent hex hard-coded inline (inline styles
// bypass Tailwind's purge). The app is dark-only (globals.css :root{color-scheme:dark}) so the hexes
// are safe; a light theme would have to revisit them.
//
// Accessibility: the connectors are aria-hidden decoration and the section is NOT role="img". Wrapping
// it as a single image would hide the node and permission text from screen readers and from crawlers,
// and those sentences are the whole point — the landing exists for readers, assistants and indexers
// alike (tasks/task_033:126-128).

const NODES: { icon: ReactNode; title: string; desc: string }[] = [
  {
    icon: <WalletIcon />,
    title: "You",
    desc: "The Manager NFT sits in your wallet. Holding it is what controls the funds.",
  },
  {
    icon: <ShareNodesIcon />,
    title: "Your AI agent",
    desc: "The skill teaches it the product; the MCP server runs on your machine, so the operator key never leaves it.",
  },
  {
    icon: <ShieldPlusIcon />,
    title: "Your Manager",
    desc: "Every swap and liquidity add the operator triggers has to be vouched for by the price oracle, and is rejected if it cannot be.",
  },
];

// Exactly the operator surface of the contract: allocate / allocateFrom / claimFees on both, reinvest on
// Stable, recenter / moveLiquidity on Volatile — one per transaction — and nothing else (task_260).
const CAN = [
  "Allocate idle balance into your pools",
  "Recenter a Volatile position onto a new range",
  "Move a Volatile position into another of your pools",
  "Claim the earned fees to the Manager",
  "Reinvest fees back into a Stable position",
];
const CANNOT = ["Withdraw funds, to any address", "Change the price oracle", "Authorize another operator", "Survive a transfer of the NFT — it revokes every operator"];

export function AgentTrustBoundary() {
  return (
    <div className="mb-3 rounded-[18px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-2.5 pb-6 pt-6">
      {/* Three columns, so badge centres sit at 16.67 / 50 / 83.33%. The overlay is anchored to THIS
          container (not the padded panel), so the badge row starts at y=0 and its centre is 21px —
          that is what every `top` below is measured against. Each arc runs from the previous badge's
          right edge (centre + 21px) to the next arrowhead's base (centre + 33.333% − 26px), i.e.
          width calc(33.333% - 47px). Everything here is `lg:` only: narrower, the nodes stack and a
          horizontal arrow would point at nothing.

          The overlay is clipped to the badge row's own height on purpose. An earlier version arced the
          revoke edge back under the row and it drew a green line straight through all three node
          descriptions; the return path is its own strip below instead. */}
      <div className="relative">
        <div aria-hidden className="pointer-events-none absolute left-0 right-0 top-0 z-0 hidden h-[42px] lg:block">
          {[16.667, 50].map((x) => (
            <svg
              key={x}
              viewBox="0 0 100 24"
              preserveAspectRatio="none"
              className="absolute overflow-visible"
              style={{ top: 9, height: 24, left: `calc(${x}% + 21px)`, width: "calc(33.333% - 47px)" }}
            >
              <path
                d="M0 12 Q50 4 100 12"
                fill="none"
                stroke="rgba(52,227,172,.30)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          ))}
          {/* Arrowheads at the 2nd and 3rd badge centres; translate by badge half (21px) + triangle
              half-width (5px) so the tip sits just inside the badge. */}
          {[50, 83.333].map((t) => (
            <span
              key={t}
              className="absolute h-0 w-0"
              style={{
                top: 21,
                left: `${t}%`,
                transform: "translate(-26px, -50%)",
                borderTop: "6px solid transparent",
                borderBottom: "6px solid transparent",
                borderLeft: "10px solid #34E3AC",
              }}
            />
          ))}
          {/* Edge labels, centred in each gap and sitting above the arc. The two forward edges are the
              whole grant: authorize once, and then only these five calls. */}
          {[
            { x: 16.667, label: "setOperator(agent, true)" },
            { x: 50, label: "allocate · recenter · move · claim · reinvest" },
          ].map(({ x, label }) => (
            <div
              key={x}
              className="num absolute truncate text-center text-[10.5px] text-tx3"
              style={{ top: -14, left: `calc(${x}% + 21px)`, width: "calc(33.333% - 47px)" }}
            >
              {label}
            </div>
          ))}
        </div>

        <div className="relative z-[2] grid grid-cols-1 gap-y-6 sm:grid-cols-3">
          {NODES.map((n) => (
            <div key={n.title} className="flex flex-col items-center px-3 text-center">
              <div className="flex h-[42px] w-[42px] items-center justify-center rounded-[12px] border border-accent-line bg-accent-soft text-accent">
                {n.icon}
              </div>
              <div className="mt-4 font-display text-[13.5px] font-semibold leading-snug">{n.title}</div>
              <div className="mt-1.5 text-[11.5px] leading-relaxed text-tx2">{n.desc}</div>
            </div>
          ))}
        </div>
      </div>

      {/* The return edge: the one arrow that points backwards, because revocation is the one power
          that only ever flows the other way. Its own strip, full width, so it can never collide with
          the node text — and it carries its label at every width, unlike the arcs above. */}
      <div className="mt-5 flex items-center gap-3 px-3">
        <span
          aria-hidden
          className="h-0 w-0 flex-none"
          style={{
            borderTop: "5px solid transparent",
            borderBottom: "5px solid transparent",
            borderRight: "9px solid #34E3AC",
          }}
        />
        <span aria-hidden className="h-px flex-1" style={{ background: "rgba(52,227,172,.30)" }} />
        <span className="num flex-none text-[10.5px] text-tx3">setOperator(agent, false) — you revoke it in one transaction</span>
      </div>

      <div className="mt-6 grid gap-2.5 px-2.5 sm:grid-cols-2">
        <PermissionList title="What an authorized agent may do" items={CAN} kind="allowed" />
        {/* Muted, not red: danger in this palette means something went wrong, and a limit that holds is
            the opposite of that. */}
        <PermissionList title="What it can never do" items={CANNOT} kind="denied" />
      </div>

      <p className="mt-3 px-2.5 text-[12px] leading-relaxed text-tx3">
        These limits are enforced by the contract, not by the agent’s good behaviour — the same rules apply to any
        operator address, human or not.
      </p>
    </div>
  );
}

function PermissionList({ title, items, kind }: { title: string; items: string[]; kind: "allowed" | "denied" }) {
  const allowed = kind === "allowed";
  return (
    <div className="rounded-[13px] border border-line bg-s1 px-4 py-4">
      <div className="text-[13px] font-semibold">{title}</div>
      <ul className="mt-2.5 space-y-2">
        {items.map((i) => (
          <li key={i} className={`flex gap-2 text-[12.5px] leading-relaxed ${allowed ? "text-tx2" : "text-tx3"}`}>
            <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" className="mt-[3px] flex-none">
              {allowed ? (
                <path d="M4.5 12.5l5 5L20 6.5" stroke="#34E3AC" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
              ) : (
                <>
                  <circle cx="12" cy="12" r="9" stroke="#626C7A" strokeWidth="2" />
                  <path d="M6 18L18 6" stroke="#626C7A" strokeWidth="2" strokeLinecap="round" />
                </>
              )}
            </svg>
            <span>{i}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
