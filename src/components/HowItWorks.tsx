import type { ReactNode } from "react";
import { WalletIcon, ShieldPlusIcon, ShareNodesIcon, RefreshIcon, ExitIcon } from "@/components/ui/Icon";

const GLYPH: Record<string, { c: string; s: string }> = {
  USDC: { c: "#2775CA", s: "$" },
  USDT: { c: "#26A17B", s: "₮" },
  DAI: { c: "#F5AC37", s: "◈" },
  FRAX: { c: "#555", s: "F" },
};

function Chips({ syms }: { syms: string[] }) {
  return (
    <div className="mt-2.5 flex items-center">
      {syms.map((s, i) => {
        const g = GLYPH[s] ?? { c: "#555", s: s[0] };
        return (
          <span
            key={s}
            className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold text-white ring-2 ring-s1"
            style={{ background: g.c, marginLeft: i === 0 ? 0 : -7, zIndex: 10 - i }}
            title={s}
          >
            {g.s}
          </span>
        );
      })}
    </div>
  );
}

// Worded to be true of both products: step 3 used to promise "one position per pool" and step 4
// "reinvest", and both are Stable-only (a Volatile manager holds several ranges per pool and has no
// reinvest — it compounds by allocating claimed fees). The chips stay stablecoin glyphs on purpose:
// they illustrate the Stable path, which is still what the hero leads with.
const STEPS: { icon: ReactNode; title: string; desc: string; syms: string[] }[] = [
  { icon: <WalletIcon />, title: "Tokens in your wallet", desc: "Start with the tokens you already hold, in your own wallet.", syms: ["USDC"] },
  { icon: <ShieldPlusIcon />, title: "Create & Fund", desc: "Create a Manager (an NFT) — Stable or Volatile — and move tokens onto its balance.", syms: ["USDC"] },
  { icon: <ShareNodesIcon />, title: "Deploy to Uniswap pools", desc: "Open positions from idle balance across your pools — in a single transaction.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
  { icon: <RefreshIcon />, title: "Earn & compound fees", desc: "Collect fees to the Manager, or put them back to work in the position.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
  { icon: <ExitIcon />, title: "Withdraw anytime", desc: "Exit to the token you choose, sent to any address.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className="scroll-mt-24">
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">How it works</div>
      <h2 className="mb-5 font-display text-[20px] font-semibold">From idle balance to compounding fees</h2>

      <div className="relative rounded-[18px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-2.5 pb-6 pt-6">
        {/* Connector arcs — one SVG per gap, anchored in the SAME responsive system as the badges/triangles
            (calc(% ± px)). Left end sits on the previous square's right edge (X% + 21px), right end on the
            next triangle's base (X% + 20% − 26px), so they stay glued at any width. lg only. */}
        <div className="pointer-events-none absolute left-2.5 right-2.5 top-0 z-0 hidden h-[96px] lg:block">
          {[10, 30, 50, 70].map((x) => (
            <svg
              key={x}
              viewBox="0 0 100 24"
              preserveAspectRatio="none"
              className="absolute overflow-visible"
              style={{ top: 33, height: 24, left: `calc(${x}% + 21px)`, width: "calc(20% - 47px)" }}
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

          {/* compound return loop: Earn (70%) → Deploy (50%), dipping below the row. The left end lands
              exactly on the up-arrowhead's bottom base (50%, 70px) so it reads as glued. */}
          <svg
            viewBox="0 0 100 34"
            preserveAspectRatio="none"
            className="absolute overflow-visible"
            style={{ top: 62, height: 34, left: "50%", width: "20%" }}
          >
            <path
              d="M100 4 C70 32 30 32 0 8"
              fill="none"
              stroke="#34E3AC"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {/* return arrowhead into Deploy — crisp CSS up-triangle; bottom base at 70px = arc's left end */}
          <span
            className="absolute h-0 w-0"
            style={{
              top: 60,
              left: "50%",
              transform: "translate(-50%, 0)",
              borderLeft: "6px solid transparent",
              borderRight: "6px solid transparent",
              borderBottom: "10px solid #34E3AC",
            }}
          />
        </div>

        {/* Forward arrowheads — crisp CSS triangles aligned to the next badge's centre (30/50/70/90%).
            Placed so the badge's LEFT edge (centre − 21px) bisects the triangle's width: half pokes out
            into the connector, the tip sits just inside the badge. Vertically centred on the row. */}
        <div className="pointer-events-none absolute left-2.5 right-2.5 top-0 z-[3] hidden h-[96px] lg:block">
          {[30, 50, 70, 90].map((t) => (
            <span
              key={t}
              className="absolute h-0 w-0"
              style={{
                top: 45,
                left: `${t}%`,
                transform: "translate(-26px, -50%)", // badge half (21px) + triangle half-width (5px)
                borderTop: "6px solid transparent",
                borderBottom: "6px solid transparent",
                borderLeft: "10px solid #34E3AC",
              }}
            />
          ))}
        </div>

        <div className="relative z-[2] grid grid-cols-2 gap-y-6 sm:grid-cols-3 lg:grid-cols-5">
          {STEPS.map((s) => (
            <div key={s.title} className="flex flex-col items-center px-3 text-center">
              <div className="flex h-[42px] w-[42px] items-center justify-center rounded-[12px] border border-accent-line bg-accent-soft text-accent">
                {s.icon}
              </div>
              <div className="mt-4 font-display text-[13.5px] font-semibold leading-snug">{s.title}</div>
              <div className="mt-1.5 text-[11.5px] leading-relaxed text-tx2">{s.desc}</div>
              <Chips syms={s.syms} />
            </div>
          ))}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-3 rounded-[13px] border border-line bg-s1 px-4 py-3.5">
        <div className="flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[8px] border border-accent-line bg-accent-soft text-[14px] text-accent">⛁</div>
        <div className="text-[12.5px] leading-relaxed text-tx2">
          <span className="font-semibold text-tx">Protocol fee.</span> Whenever earned fees are realised — claim, reinvest, recenter, move or withdraw — 10% is routed to the protocol{" "}
          <a href="#treasury" className="text-accent underline underline-offset-2">
            Treasury
          </a>{" "}
          — the rest stays in your Manager.
        </div>
      </div>
    </section>
  );
}
