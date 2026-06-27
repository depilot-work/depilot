"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useManagerNft } from "@/hooks/useManagerNft";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { chainShort } from "@config/chainMeta";
import { fmtUsd, shortAddr, stableToUsd } from "@/lib/format";

// Generative mint orb shown (full-bleed) when the NFT has no on-chain image yet.
function OrbFill({ seed }: { seed: string }) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return (
    <div
      className="absolute inset-0"
      style={{
        background: `radial-gradient(circle at 30% 24%, hsl(${h},80%,64%), hsl(${h + 34},70%,43%) 66%, hsl(${h + 60},58%,24%))`,
      }}
    >
      <span className="absolute inset-0 m-auto aspect-square w-1/3 rounded-full border-2 border-white/45" />
      <span className="absolute inset-0 m-auto aspect-square w-[14%] rounded-full border-2 border-white/75" />
      <span className="absolute inset-0 m-auto aspect-square w-[4%] rounded-full bg-white" />
    </div>
  );
}

export function ManagerCard({ manager, chainId }: { manager: Address; chainId: number; blockNumber?: bigint }) {
  const { data } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const { get } = useTokenMetas(data?.managedStables, chainId);
  const nft = useManagerNft(manager, chainId);

  const stables = data?.managedStables ?? [];
  const idleUsd = data?.idleBalances.reduce((s, b, i) => s + stableToUsd(b, get(stables[i]).decimals), 0) ?? 0;
  const posUsd =
    positions?.reduce(
      (s, p) => s + stableToUsd(p.amount0, get(p.key.currency0).decimals) + stableToUsd(p.amount1, get(p.key.currency1).decimals),
      0,
    ) ?? 0;
  const tvl = idleUsd + posUsd;
  const glyphTokens = stables.map((a) => ({ address: a, symbol: get(a).symbol }));

  return (
    <Link
      href={`/manager/${chainId}/${manager}`}
      className="group flex flex-col overflow-hidden rounded-[15px] border border-line bg-gradient-to-b from-s1 to-[#0D1015] transition hover:-translate-y-0.5 hover:border-accent-line"
    >
      {/* NFT artwork banner (square, full art) */}
      <div className="relative aspect-square w-full border-b border-line bg-bg">
        {nft.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={nft.image} alt={nft.name ?? "Manager NFT"} className="h-full w-full object-cover" />
        ) : (
          <OrbFill seed={manager} />
        )}
        <span className="badge-nft absolute left-3 top-3">NFT</span>
        <span className="pill absolute right-3 top-3 backdrop-blur-sm">{chainShort(chainId)}</span>
      </div>

      <div className="flex flex-col gap-3.5 p-[17px]">
        <div className="min-w-0">
          <div className="truncate font-display text-[16px] font-semibold">{nft.name ?? "Manager"}</div>
          <div className="num mt-1 text-[11.5px] text-tx3">{shortAddr(manager)}</div>
        </div>

        <div>
          <div className="num font-display text-[27px] font-semibold tabular-nums leading-none">{fmtUsd(tvl)}</div>
          <div className="mt-1 text-[12px] text-tx3">Total value managed</div>
        </div>

        <div className="border-t border-line pt-3">
          <div className="mb-2 text-[11px] text-tx3">Stablecoins held</div>
          {glyphTokens.length ? (
            <TokenGlyphStack tokens={glyphTokens} chainId={chainId} size={26} />
          ) : (
            <span className="text-[12px] text-tx3">—</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-[11px] border border-line bg-white/[.025] px-3 py-2.5">
            <div className="text-[11px] text-tx3">Pools</div>
            <div className="num font-display text-[16px] font-semibold">{data?.pools.length ?? 0}</div>
          </div>
          <div className="rounded-[11px] border border-line bg-white/[.025] px-3 py-2.5">
            <div className="text-[11px] text-tx3">Avg APR</div>
            <div className="num font-display text-[16px] font-semibold text-accent">—</div>
          </div>
        </div>
      </div>
    </Link>
  );
}
