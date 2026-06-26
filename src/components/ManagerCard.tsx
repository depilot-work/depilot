"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useCreatedAt } from "@/hooks/useCreatedAt";
import { useManagerNft } from "@/hooks/useManagerNft";
import { TokenIcon } from "@/components/TokenIcon";
import { ManagerNft } from "@/components/ManagerNft";
import { fmtDate, fmtUsd, shortAddr, stableToUsd } from "@/lib/format";

const MAX_ICONS = 5;

export function ManagerCard({
  manager,
  chainId,
  blockNumber,
}: {
  manager: Address;
  chainId: number;
  blockNumber?: bigint;
}) {
  const { data, isLoading } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const { get } = useTokenMetas(data?.managedStables, chainId);
  const { data: createdTs } = useCreatedAt(blockNumber, chainId);
  const nft = useManagerNft(manager, chainId);

  const idleUsd =
    data?.idleBalances.reduce((sum, bal, i) => sum + stableToUsd(bal, get(data.managedStables[i]).decimals), 0) ?? 0;

  const positionsUsd =
    positions?.reduce(
      (sum, p) =>
        sum + stableToUsd(p.amount0, get(p.key.currency0).decimals) + stableToUsd(p.amount1, get(p.key.currency1).decimals),
      0,
    ) ?? 0;

  const stables = data?.managedStables ?? [];

  return (
    <Link
      href={`/manager/${chainId}/${manager}`}
      className="panel flex items-start justify-between gap-3 p-4 transition-colors hover:border-accent"
    >
      <div className="flex min-w-0 items-start gap-3">
        {nft.image && <ManagerNft image={nft.image} name={nft.name} size={52} />}
        <div className="min-w-0">
        <div className="num text-fg">{shortAddr(manager)}</div>

        {/* stablecoin icons */}
        <div className="mt-2 flex items-center -space-x-2">
          {stables.slice(0, MAX_ICONS).map((a) => (
            <TokenIcon key={a} address={a} symbol={get(a).symbol} chainId={chainId} />
          ))}
          {stables.length > MAX_ICONS && (
            <span className="ml-3 text-xs text-muted">+{stables.length - MAX_ICONS}</span>
          )}
        </div>

        <div className="mt-2 text-xs text-muted">
          {isLoading ? "loading…" : `${data?.pools.length ?? 0} pools · ${stables.length} stables`}
          {createdTs ? <span> · created {fmtDate(createdTs)}</span> : null}
        </div>
        </div>
      </div>

      <div className="shrink-0 text-right">
        <div className="num text-fg">{fmtUsd(positionsUsd)}</div>
        <div className="text-xs text-muted">positions</div>
        <div className="num mt-1 text-sm text-muted">{fmtUsd(idleUsd)}</div>
        <div className="text-xs text-muted">idle</div>
      </div>
    </Link>
  );
}
