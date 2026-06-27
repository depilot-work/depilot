"use client";

import type { Address } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { fmtAmount, fmtUsd, stableToUsd } from "@/lib/format";

// "Idle on manager" panel — uninvested stablecoin balances sitting on the manager. Shared by the
// Portfolio and Allocate tabs. `idleBalances` is index-aligned to `stables` (info.managedStables).
export function IdleSummary({
  stables,
  idleBalances,
  chainId,
  get,
}: {
  stables: readonly Address[];
  idleBalances: readonly bigint[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  if (!stables.length) return null;
  const idleUsd = stables.reduce((s, a, i) => s + stableToUsd(idleBalances[i] ?? 0n, get(a).decimals), 0);

  return (
    <div className="card flex flex-wrap items-center gap-3 p-4">
      <span className="text-[11px] uppercase tracking-[.06em] text-tx3">Idle on manager</span>
      <span className="num text-[13px] font-semibold">{fmtUsd(idleUsd)}</span>
      <div className="ml-1 flex flex-wrap items-center gap-2">
        {stables.map((a, i) => {
          const m = get(a);
          return (
            <span key={a} className="flex items-center gap-1.5 rounded-[8px] border border-line bg-s2 py-1 pl-1.5 pr-2.5">
              <TokenIcon address={a} symbol={m.symbol} chainId={chainId} size={18} />
              <span className="num text-[11.5px] text-tx2">{fmtAmount(idleBalances[i] ?? 0n, m.decimals, 2)}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
