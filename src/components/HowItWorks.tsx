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

const STEPS: { icon: ReactNode; title: string; desc: string; syms: string[] }[] = [
  { icon: <WalletIcon />, title: "Stables on your wallet", desc: "Start with any stablecoin in your own wallet.", syms: ["USDC"] },
  { icon: <ShieldPlusIcon />, title: "Create & Fund", desc: "Create a Manager (an NFT) and move your stablecoin onto its balance.", syms: ["USDC"] },
  { icon: <ShareNodesIcon />, title: "Deploy to Uniswap pools", desc: "Open one position per pool from idle balances — in a single transaction.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
  { icon: <RefreshIcon />, title: "Earn & compound fees", desc: "Collect fees to the Manager or reinvest them back into the position.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
  { icon: <ExitIcon />, title: "Withdraw anytime", desc: "Exit to any stablecoin, sent to any address you choose.", syms: ["USDC", "USDT", "DAI", "FRAX"] },
];

export function HowItWorks() {
  return (
    <section className="mt-14">
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">How it works</div>
      <h2 className="mb-5 font-display text-[20px] font-semibold">From idle stablecoins to compounding yield</h2>

      <div className="relative rounded-[18px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-2.5 pb-6 pt-6">
        {/* connector overlay (forward arcs + one return arc to Deploy = compound loop) */}
        <svg
          viewBox="0 0 1000 106"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[96px] w-full overflow-visible"
        >
          <path d="M124 51 Q200 36 276 51" fill="none" stroke="var(--tw-accent-line, rgba(52,227,172,.30))" strokeWidth="1.5" />
          <path d="M324 51 Q400 36 476 51" fill="none" stroke="rgba(52,227,172,.30)" strokeWidth="1.5" />
          <path d="M524 51 Q600 36 676 51" fill="none" stroke="rgba(52,227,172,.30)" strokeWidth="1.5" />
          <path d="M724 51 Q800 36 876 51" fill="none" stroke="rgba(52,227,172,.30)" strokeWidth="1.5" />
          <path d="M276 45 L289 51 L276 57 Z" fill="#34E3AC" />
          <path d="M476 45 L489 51 L476 57 Z" fill="#34E3AC" />
          <path d="M676 45 L689 51 L676 57 Z" fill="#34E3AC" />
          <path d="M876 45 L889 51 L876 57 Z" fill="#34E3AC" />
          <path d="M700 72 C662 99 538 99 500 72" fill="none" stroke="#34E3AC" strokeWidth="1.5" />
          <path d="M489 64 L504 67 L497 77 Z" fill="#34E3AC" />
        </svg>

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
          <span className="font-semibold text-tx">Protocol fee.</span> On every fee claim, 10% is routed to the protocol
          Treasury — the rest stays in your Manager.
        </div>
      </div>
    </section>
  );
}
