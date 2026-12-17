"use client";

import Link from "next/link";
import { formatUnits, type Address } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { fmtAmount, fmtUsd } from "@/lib/format";
import { idleUsd as calcIdleUsd, unpricedTokens, type PriceGet } from "@/lib/valuation";

// "Idle on manager" panel — uninvested stablecoin balances sitting on the manager. Shared by the
// Portfolio and Allocate tabs. `idleBalances` is index-aligned to `stables` (info.managedStables).
// When `withdrawBase` is set (Portfolio), each funded chip links to the Withdraw tab pre-filled.
export function IdleSummary({
  stables,
  idleBalances,
  chainId,
  get,
  price,
  over,
  withdrawBase,
}: {
  stables: readonly Address[];
  idleBalances: readonly bigint[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  // Optional on purpose: pass it wherever idle can hold a non-stable (native ETH on a volatile
  // manager was valued at $1 per whole coin without it, so the panel disagreed with the hero TVL).
  // The stable Allocate tab deliberately omits it and stays on the $1-par model it uses throughout.
  price?: PriceGet;
  over?: readonly Address[]; // tokens whose planned use exceeds idle — tinted as a warning
  withdrawBase?: string; // e.g. `/manager/<chainId>/<addr>` — enables per-chip "Withdraw" shortcut
}) {
  if (!stables.length) return null;
  const idleUsd = calcIdleUsd(stables, idleBalances, get, price);
  // Idle a price lookup cannot value is left out of the sum, so the sum is shown as a floor.
  const unpriced = unpricedTokens(stables, idleBalances, undefined, price);
  const overSet = new Set((over ?? []).map((a) => a.toLowerCase()));

  return (
    <div className="card flex flex-wrap items-center gap-3 p-4">
      <span className="text-[11px] uppercase tracking-[.06em] text-tx3">Idle on manager</span>
      <span
        className="num text-[13px] font-semibold"
        title={unpriced.length ? `No USD price for ${unpriced.map((a) => get(a).symbol).join(", ")} — not counted` : undefined}
      >
        {unpriced.length ? "≥ " : ""}
        {fmtUsd(idleUsd)}
      </span>
      <div className="ml-1 flex flex-wrap items-center gap-2">
        {stables.map((a, i) => {
          const m = get(a);
          const bal = idleBalances[i] ?? 0n;
          const short = overSet.has(a.toLowerCase());
          // The chip is deliberately terse (icon + 2dp), so the exact balance lives in the tooltip —
          // that is where the precision fmtAmount truncates away has to remain recoverable.
          const exact = `${formatUnits(bal, m.decimals)} ${m.symbol}`;
          const cls = `flex items-center gap-1.5 rounded-[8px] border py-1 pl-1.5 pr-2.5 ${
            short ? "border-[rgba(255,122,122,.4)] bg-[rgba(255,122,122,.1)]" : "border-line bg-s2"
          }`;
          // Both chip shapes below carry the exact balance for the e2e: the text is cut to 2dp.
          const testAttrs = { "data-testid": "idle-balance", "data-symbol": m.symbol, "data-amount": formatUnits(bal, m.decimals) };
          const inner = (
            <>
              <TokenIcon address={a} symbol={m.symbol} chainId={chainId} size={18} />
              <span className={`num text-[11.5px] ${short ? "text-danger" : "text-tx2"}`}>{fmtAmount(bal, m.decimals, 2)}</span>
            </>
          );
          // Funded chip + Portfolio → link to Withdraw pre-filled with this stable + full idle amount.
          if (withdrawBase && bal > 0n) {
            return (
              <Link
                key={a}
                {...testAttrs}
                href={`${withdrawBase}/withdraw?stable=${a}&amount=${formatUnits(bal, m.decimals)}`}
                title={`Withdraw ${exact} to your wallet`}
                className={`${cls} transition hover:border-accent-line`}
              >
                {inner}
                <span className="text-[10px] text-tx3">↗</span>
              </Link>
            );
          }
          return (
            <span key={a} {...testAttrs} className={cls} title={exact}>
              {inner}
            </span>
          );
        })}
      </div>
    </div>
  );
}
