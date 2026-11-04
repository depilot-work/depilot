import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { chainLogo } from "@config/chainMeta";
import { isEarly, type ShelfStrategy } from "@/lib/data/thinkTank";
import { chainName, feeLabel, pct, signedPct, stageLabel, strategyAnchor } from "@/lib/strategyView";
import { StrategyRangeBar } from "./StrategyRangeBar";

// One strategy from the Think Tank shelf (task_223). A Server Component: the landing row and the
// /strategies grid are real HTML, names and numbers included, for crawlers and agents alike.
//
// Headline is the paper Fee APR — fees over the paper days, annualised, net of costs, before unisafe's
// share. Before day 7 the factory calls it early: grey here, with the word, as on its dashboard.
// Max drawdown and the rest live under the tile on /strategies, not on it.

// Letter badges, not TokenIcon: the feed names a pair, not token addresses, and a badge drawn on the
// server costs no client JS. Same hue rule as TokenIcon's fallback, so a symbol keeps its colour.
function hueOf(symbol: string): number {
  let h = 0;
  for (let i = 0; i < symbol.length; i++) h = (h * 31 + symbol.charCodeAt(i)) % 360;
  return h;
}

function PairMark({ pair }: { pair: string }) {
  const [a, b] = pair.split("/");
  return (
    <span className="flex shrink-0 -space-x-1.5" aria-hidden>
      {[a, b].filter(Boolean).map((sym) => (
        <span
          key={sym}
          className="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-s1 text-[9px] font-bold text-bg"
          style={{ background: `hsl(${hueOf(sym)} 70% 70%)` }}
        >
          {sym.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase()}
        </span>
      ))}
    </span>
  );
}

export function StrategyTile({
  s,
  staleHours,
  href,
  children,
}: {
  s: ShelfStrategy;
  /** Hours since the feed was generated, when it is stale; omitted when fresh. */
  staleHours?: number;
  /** The whole tile links here (the landing row); without it the tile is static (the grid). */
  href?: string;
  /** Rendered under the tile body, inside the card (the grid's details). */
  children?: ReactNode;
}) {
  const p = s.paper;
  const early = isEarly(s);
  const logo = chainLogo(s.chain_id);
  const fee = feeLabel(s.fee);
  const Title = href ? "div" : "h3";

  const body = (
    <>
      <div className="flex items-center gap-2.5">
        <PairMark pair={s.pair} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold">
            {s.pair}
            {fee && <span className="ml-1.5 text-[11.5px] font-normal text-tx3">{fee}</span>}
          </div>
          <div className="flex items-center gap-1.5 text-[11.5px] text-tx2">
            {logo && <Image src={logo} alt="" width={13} height={13} className="rounded-full" unoptimized />}
            {chainName(s.chain_id)} · {s.manager_type === "stable" ? "Stable" : "Volatile"}
          </div>
        </div>
      </div>

      {/* Its own line, not beside the pair: in a phone-width tile it pushed the pair into "ETH/US…". */}
      <span className="mt-3 self-start rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
        {stageLabel(s)}
      </span>

      {/* A heading on /strategies; plain text in the landing row, which sits above the Hero's H1. */}
      <Title className="mt-2 line-clamp-2 text-[14px] font-semibold leading-snug">{s.title}</Title>
      {s.summary && <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-tx2">{s.summary}</p>}

      <div className="mt-3.5 flex items-end justify-between gap-3">
        <div>
          <div className={`num font-display text-[26px] font-semibold leading-none ${early ? "text-tx3" : "text-accent"}`}>
            {pct(p?.fee_apr_pct)}
          </div>
          <div className="mt-1 text-[11px] text-tx3">
            Fee APR · paper{early && <span className="ml-1 rounded bg-s3 px-1 py-px text-[10px] text-tx2">early</span>}
          </div>
        </div>
        <div className="text-right text-[11.5px] leading-relaxed">
          <div>
            <span className="text-tx3">Return </span>
            <span className="num text-tx">{signedPct(p?.return_pct)}</span>
          </div>
          <div>
            <span className="text-tx3">HODL </span>
            <span className="num text-tx2">{signedPct(p?.hodl_return_pct)}</span>
          </div>
        </div>
      </div>

      <StrategyRangeBar paper={p} />

      {/* Never on the landing (pickFeatured drops it); on /strategies the reader must not mistake it for a pick. */}
      {p?.verdict === "stop" && (
        <div className="mt-2.5 text-[11.5px] font-semibold text-danger">The factory has stopped this paper run</div>
      )}

      {staleHours !== undefined && <div className="mt-2.5 text-[11px] text-warn">Data from {staleHours} h ago</div>}
    </>
  );

  const card = "flex flex-col rounded-[16px] border border-line bg-s1 px-4 py-4";
  return href ? (
    <Link href={href} className={`${card} transition hover:border-accent-line`} data-strategy={s.id}>
      {body}
    </Link>
  ) : (
    <article
      id={strategyAnchor(s.id)}
      className={`${card} scroll-mt-24`}
      data-strategy={s.id}
      data-chain={s.chain_id}
      data-type={s.manager_type}
      data-stage={s.stage.name}
    >
      {body}
      {children}
    </article>
  );
}
