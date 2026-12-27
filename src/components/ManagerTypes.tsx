import Link from "next/link";

// The two products, side by side, directly under the hero. The landing used to describe only the
// Stable manager, so a visitor who came for ETH/USDC never learned Volatile exists. Everything here
// is checked against mcp/plugin/skills/envelop-mcp-lp/references/product.md: Stable freezes one range
// per pool and compounds with reinvest, Volatile picks a range per allocation, holds several per pool
// and repositions with recenter. Hookless pools on both — OpenVolatileLPManager (ORACLE_TYPE 3002) is
// not supported by this frontend (src/lib/product.ts), so hooked pools must not be advertised.

const CARDS: {
  title: string;
  pairs: string;
  points: string[];
  note?: string;
  cta: { label: string; href: string };
}[] = [
  {
    title: "Stable — pegged pairs, set once",
    pairs: "USDC/USDT · USDC/DAI · PYUSD/USDC",
    points: [
      "One price range per pool, set when you create the Manager and frozen after that — nothing to tune later.",
      "One position per pool. Reinvest puts the earned fees back into it in one transaction — run by you, or by an agent you authorise.",
      "Lower-touch by design: if the price leaves that range, the pool simply waits — the app takes no new two-sided deposits into it until the price comes back.",
    ],
    cta: { label: "Create a Stable manager →", href: "/app?create=stable" },
  },
  {
    title: "Volatile — any Uniswap v4 pair, on your ranges",
    pairs: "ETH/USDC · WBTC/USDC · any hookless v4 pool",
    points: [
      "Pick the price range every time you allocate, not once at creation — and hold several ranges in the same pool at the same time.",
      "Recenter rebuilds a position at a new range in a single transaction: remove, optional balancing swap, re-add. Move shifts it into another of the Manager's pools the same way.",
      "No reinvest here — you compound by claiming the fees and allocating them wherever you want them next.",
    ],
    // Said out loud on the card, not buried in the FAQ: a volatile pair is the one place where doing
    // nothing costs money, and the app already computes the IL this line refers to.
    note: "Volatile pairs move. A position can drift out of its range and stop earning until you recenter, and holding both sides of a moving pair can end up worth less than simply holding the tokens — the app computes that impermanent loss for every position, against having held.",
    cta: { label: "Create a Volatile manager →", href: "/app?create=volatile" },
  },
];

export function ManagerTypes() {
  return (
    <section id="managers" className="scroll-mt-24">
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Two managers</div>
      <h2 className="mb-2 font-display text-[20px] font-semibold">One vault, two ways to provide liquidity</h2>
      <p className="mb-5 max-w-[760px] text-[13.5px] leading-relaxed text-tx2">
        Every Depilot Manager is the same NFT-owned contract wallet on the same non-custodial terms. What you choose
        at creation is how it holds liquidity: a Stable manager for pegged pairs on a range you set once, or a
        Volatile manager for any other Uniswap v4 pair, where you pick the range each time you allocate. The type is
        fixed for the life of that Manager — running both just means holding two.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {CARDS.map((c) => (
          <div key={c.title} className="flex flex-col rounded-[13px] border border-line bg-s1 px-4 py-4">
            <div className="text-[14px] font-semibold">{c.title}</div>
            <div className="mt-1 text-[11.5px] text-tx3">{c.pairs}</div>
            <ul className="mt-3 space-y-2">
              {c.points.map((p) => (
                <li key={p} className="flex gap-2 text-[12.5px] leading-relaxed text-tx2">
                  <span aria-hidden className="mt-[7px] h-1 w-1 flex-none rounded-full bg-accent" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
            {c.note && (
              <p className="mt-3 border-t border-line pt-3 text-[12px] leading-relaxed text-tx2">{c.note}</p>
            )}
            {/* mt-auto: only one card carries the risk note, so the bodies differ in height — this keeps
                both CTAs on the same line. */}
            <Link href={c.cta.href} className="mt-auto self-start pt-4 text-[13px] font-semibold text-accent hover:underline">
              {c.cta.label}
            </Link>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-3 rounded-[13px] border border-line bg-s1 px-4 py-3.5">
        <div className="flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[8px] border border-accent-line bg-accent-soft text-[14px] text-accent">
          ⇄
        </div>
        <div className="text-[12.5px] leading-relaxed text-tx2">
          <span className="font-semibold text-tx">Same wallet either way.</span> Your own singleton ERC-721,
          non-custodial, hookless Uniswap v4 pools only, no deposit or withdrawal fee, 10% only on the fees you earn.
          Volatile managers are live on the same four networks as Stable — Ethereum, Unichain, Arbitrum and Base.{" "}
          <Link href="/app" prefetch={false} className="text-accent underline underline-offset-2">
            Already have a Manager? Open the app →
          </Link>
        </div>
      </div>
    </section>
  );
}
