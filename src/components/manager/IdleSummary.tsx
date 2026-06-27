"use client";

import Link from "next/link";
import { formatUnits, type Address } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { fmtAmount, fmtUsd, stableToUsd } from "@/lib/format";

// "Idle on manager" panel — uninvested stablecoin balances sitting on the manager. Shared by the
// Portfolio and Allocate tabs. `idleBalances` is index-aligned to `stables` (info.managedStables).
// When `withdrawBase` is set (Portfolio), each funded chip links to the Withdraw tab pre-filled.
export function IdleSummary({
  stables,
  idleBalances,
  chainId,
  get,
  over,
  withdrawBase,
}: {
  stables: readonly Address[];
  idleBalances: readonly bigint[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  over?: readonly Address[]; // tokens whose planned use exceeds idle — tinted as a warning
  withdrawBase?: string; // e.g. `/manager/<chainId>/<addr>` — enables per-chip "Withdraw" shortcut
}) {
  if (!stables.length) return null;
  const idleUsd = stables.reduce((s, a, i) => s + stableToUsd(idleBalances[i] ?? 0n, get(a).decimals), 0);
  const overSet = new Set((over ?? []).map((a) => a.toLowerCase()));

  return (
    <div className="card flex flex-wrap items-center gap-3 p-4">
      <span className="text-[11px] uppercase tracking-[.06em] text-tx3">Idle on manager</span>
      <span className="num text-[13px] font-semibold">{fmtUsd(idleUsd)}</span>
      <div className="ml-1 flex flex-wrap items-center gap-2">
        {stables.map((a, i) => {
          const m = get(a);
          const bal = idleBalances[i] ?? 0n;
          const short = overSet.has(a.toLowerCase());
          const cls = `flex items-center gap-1.5 rounded-[8px] border py-1 pl-1.5 pr-2.5 ${
            short ? "border-[rgba(255,122,122,.4)] bg-[rgba(255,122,122,.1)]" : "border-line bg-s2"
          }`;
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
                href={`${withdrawBase}/withdraw?stable=${a}&amount=${formatUnits(bal, m.decimals)}`}
                title={`Withdraw ${m.symbol} to your wallet`}
                className={`${cls} transition hover:border-accent-line`}
              >
                {inner}
                <span className="text-[10px] text-tx3">↗</span>
              </Link>
            );
          }
          return (
            <span key={a} className={cls}>
              {inner}
            </span>
          );
        })}
      </div>
    </div>
  );
}
