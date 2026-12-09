import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Address } from "viem";
import { chainLogo } from "@config/chainMeta";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import type { ShelfStrategy } from "@/lib/data/thinkTank";
import { chainName, feeLabel, isEarly, pct, signedPct, stageLabel } from "@/lib/strategyView";
import { StrategyRangeBar } from "./StrategyRangeBar";

// One strategy from the Envelop Think Tank shelf (task_223). A Server Component: the landing row and
// the /strategies grid are real HTML, names and numbers included, for crawlers and agents alike.
//
// Two depths, as the manager's Lite/Advanced:
//  - "lite" — the landing row and /strategies by default: token logos, pair, fee, network and manager
//    type; the strategy's name on ONE line; the paper Fee APR; the range bar. Every line is single and
//    truncated and the range bar keeps its height when there is none, so tiles in a row are the same
//    height whatever the data.
//  - "advanced" — /strategies in Advanced: the stage, summary, return vs HODL, and the playbook and
//    metrics underneath (children).
//
// Headline is the paper Fee APR — fees over the paper days, annualised, net of costs, before unisafe's
// share. Before day 7 the factory calls it early: grey here, with the word, as on its dashboard.

export type TileVariant = "lite" | "advanced";

/** The same logos as the manager's pages (TokenIcon: the CDN logo, a letter badge when it has none). */
function PairMark({ s, size }: { s: ShelfStrategy; size: number }) {
  const fromPool = s.pools[0]?.tokens ?? [];
  // A feed without token addresses (the shelf contract): the zero address has no CDN logo outside
  // native ETH, so it falls back to the letter badge, still in TokenIcon's style.
  const tokens = (fromPool.length === 2 ? fromPool : s.pair.split("/").map((symbol) => ({ symbol, address: `0x${"0".repeat(39)}1` })))
    .map((t) => ({ symbol: t.symbol, address: t.address as Address }));
  return (
    <span className="shrink-0" aria-hidden>
      <TokenGlyphStack tokens={tokens} chainId={s.chain_id} size={size} />
    </span>
  );
}

export function PoolLine({ s, size }: { s: ShelfStrategy; size: number }) {
  const logo = chainLogo(s.chain_id);
  const fee = feeLabel(s.fee);
  return (
    <div className="flex items-center gap-2.5">
      <PairMark s={s} size={size} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-semibold">
          {s.pair}
          {fee && <span className="ml-1.5 text-[11.5px] font-normal text-tx3">{fee}</span>}
        </div>
        <div className="flex items-center gap-1.5 truncate text-[11.5px] text-tx2">
          {logo && <Image src={logo} alt="" width={13} height={13} className="rounded-full" unoptimized />}
          {chainName(s.chain_id)} · {s.manager_type === "stable" ? "Stable" : "Volatile"}
        </div>
      </div>
    </div>
  );
}

export function FeeApr({ s, size }: { s: ShelfStrategy; size: "sm" | "lg" }) {
  const early = isEarly(s);
  // Lite has no room for the advanced card's "stopped" line; the label says it instead, same height.
  const stopped = size === "sm" && s.paper?.verdict === "stop";
  return (
    <div>
      <div
        className={`num font-display font-semibold leading-none ${size === "lg" ? "text-[26px]" : "text-[22px]"} ${
          early ? "text-tx3" : "text-accent"
        }`}
      >
        {pct(s.paper?.fee_apr_pct)}
      </div>
      {stopped ? (
        <div className="mt-1 whitespace-nowrap text-[11px] font-semibold text-danger">Fee APR · paper run stopped</div>
      ) : (
        <div className="mt-1 whitespace-nowrap text-[11px] text-tx3">
          Fee APR · paper{early && <span className="ml-1 rounded bg-s3 px-1 py-px text-[10px] text-tx2">early</span>}
        </div>
      )}
    </div>
  );
}

export function StrategyTile({
  s,
  variant = "lite",
  heading = false,
  staleHours,
  className = "",
  children,
  href,
}: {
  s: ShelfStrategy;
  variant?: TileVariant;
  /** The name as an h3 (the /strategies grid). Off in the landing row, which sits above the Hero's H1. */
  heading?: boolean;
  /** Hours since the feed was generated, when it is stale; omitted when fresh. */
  staleHours?: number;
  className?: string;
  /** Rendered under the tile body, inside the card (Advanced: the playbook and metrics). */
  children?: ReactNode;
  /**
   * Advanced only: the whole card opens this page (task_251). The name becomes the link and its ::after
   * stretches over the card — a card-sized <a> could not hold the <details> and links of `children`,
   * which sit above it (`relative z-10` in StrategyDetails) and stay clickable.
   */
  href?: string;
}) {
  const p = s.paper;
  const Title = heading ? "h3" : "div";
  const stale = staleHours !== undefined && <div className="mt-2.5 text-[11px] text-warn">Data from {staleHours} h ago</div>;
  const card = `flex flex-col rounded-[16px] border border-line bg-s1 ${className}`;

  if (variant === "lite") {
    return (
      <div className={`${card} px-3.5 py-3.5`}>
        <PoolLine s={s} size={26} />
        <Title className="mt-3 truncate text-[13.5px] font-semibold leading-snug" title={s.title}>
          {s.title}
        </Title>
        <div className="mt-2.5">
          <FeeApr s={s} size="sm" />
        </div>
        <StrategyRangeBar paper={p} compact />
        {stale}
      </div>
    );
  }

  return (
    <div className={`${card} px-4 py-4 ${href ? "relative transition hover:border-accent-line" : ""}`}>
      <PoolLine s={s} size={26} />

      {/* Its own line, not beside the pair: in a phone-width tile it pushed the pair into "ETH/US…". */}
      <span className="mt-3 self-start rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
        {stageLabel(s)}
      </span>

      <Title className="mt-2 line-clamp-2 text-[14px] font-semibold leading-snug">
        {href ? (
          <Link href={href} className="after:absolute after:inset-0 after:rounded-[16px] after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent">
            {s.title}
          </Link>
        ) : (
          s.title
        )}
      </Title>
      {s.summary && <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-tx2">{s.summary}</p>}

      <div className="mt-3.5 flex items-end justify-between gap-3">
        <FeeApr s={s} size="lg" />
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

      {stale}
      {children}
    </div>
  );
}
