"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { fmtUsd, shortAddr, stableToUsd } from "@/lib/format";

export function ManagerCard({ manager, chainId }: { manager: Address; chainId: number }) {
  const { data, isLoading } = useManagerInfo(manager, chainId);
  const { get } = useTokenMetas(data?.managedStables, chainId);

  const idleUsd =
    data?.idleBalances.reduce(
      (sum, bal, i) => sum + stableToUsd(bal, get(data.managedStables[i]).decimals),
      0,
    ) ?? 0;

  return (
    <Link
      href={`/manager/${chainId}/${manager}`}
      className="panel flex items-center justify-between p-4 transition-colors hover:border-accent"
    >
      <div>
        <div className="num text-fg">{shortAddr(manager)}</div>
        <div className="mt-1 text-xs text-muted">
          {isLoading ? "loading…" : `${data?.pools.length ?? 0} pools · ${data?.managedStables.length ?? 0} stables`}
        </div>
      </div>
      <div className="text-right">
        <div className="num text-fg">{fmtUsd(idleUsd)}</div>
        <div className="text-xs text-muted">idle</div>
      </div>
    </Link>
  );
}
