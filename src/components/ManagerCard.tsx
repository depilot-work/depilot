"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useManagerView } from "@/hooks/useManagerView";
import { useRealisedYield } from "@/hooks/useRealisedYield";
import { earnedNetUsd } from "@/lib/data/realisedYield";
import { useManagerNft } from "@/hooks/useManagerNft";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { ChainIcon } from "@/components/ChainIcon";
import { chainShort } from "@config/chainMeta";
import { fmtUsd, shortAddr } from "@/lib/format";
import { isDust } from "@/lib/managerFilter";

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

export function ManagerCard({
  manager,
  chainId,
  hideBelowUsd,
}: {
  manager: Address;
  chainId: number;
  blockNumber?: bigint;
  /** The list's "hide dust" switch: render nothing once the value is known to be below this. */
  hideBelowUsd?: number;
}) {
  const { info, tvl, unpriced, get, positions, priceGet } = useManagerView(manager, chainId);
  // Плитка «Avg APR» здесь показывала жёсткий прочерк с task_013 и не считала ничего никогда
  // (audit 2026-08, п.227). Заменена на «заработано» — то же число, что в шапке менеджера, из того
  // же модуля: список и страница не должны отвечать на один вопрос по-разному.
  const earned = useRealisedYield(chainId, manager, positions, get, priceGet, info);
  const earnedNet = earnedNetUsd(earned.data);
  const nft = useManagerNft(manager, chainId);

  const stables = info?.managedStables ?? [];
  const glyphTokens = stables.map((a) => ({ address: a, symbol: get(a).symbol }));

  // After every hook: the card stays mounted and keeps its reads, it just draws nothing. `tvl` is 0
  // until info and positions arrive, so "loaded" is what stops the card blinking out on first paint.
  const loaded = info !== undefined && positions !== undefined;
  if (hideBelowUsd !== undefined && isDust({ tvl, unpriced, loaded }, hideBelowUsd)) return null;

  return (
    <Link
      href={`/manager/${chainId}/${manager}`}
      className="group flex flex-col overflow-hidden rounded-[15px] border border-line bg-gradient-to-b from-s1 to-[#0D1015] transition hover:-translate-y-0.5 hover:border-accent-line"
    >
      {/* NFT artwork banner (square, full art) */}
      <div className="relative aspect-square w-full border-b border-line bg-bg">
        {nft.image ? (
          // On-chain NFT artwork (a data-URI SVG or arbitrary tokenURI host), not a bundleable static
          // asset — raw <img> renders the data URI directly without next/image domain config.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={nft.image} alt={nft.name ?? "Manager NFT"} className="h-full w-full object-cover" />
        ) : (
          <OrbFill seed={manager} />
        )}
        {/* The list spans every chain the wallet owns managers on, so the card has to say which one
            this is — the short name alone was ambiguous at a glance when they sit side by side. */}
        <span className="pill absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 backdrop-blur-sm">
          <ChainIcon id={chainId} size={13} />
          {chainShort(chainId)}
        </span>
      </div>

      <div className="flex flex-col gap-2.5 p-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-display text-[13.5px] font-semibold">{nft.name ?? "Manager"}</span>
            <span className="badge-nft flex-none">NFT</span>
          </div>
          <div className="num mt-0.5 text-[10.5px] text-tx3">{shortAddr(manager)}</div>
        </div>

        <div>
          <div className="num font-display text-[20px] font-semibold tabular-nums leading-none" title={unpriced.length ? `No USD price for ${unpriced.map((a) => get(a).symbol).join(", ")} — not counted` : undefined}>
            {unpriced.length ? "≥ " : ""}
            {fmtUsd(tvl)}
          </div>
          <div className="mt-0.5 text-[10.5px] text-tx3">Total value managed</div>
        </div>

        <div className="border-t border-line pt-2.5">
          <div className="mb-1.5 text-[10px] text-tx3">Stablecoins held</div>
          {glyphTokens.length ? (
            <TokenGlyphStack tokens={glyphTokens} chainId={chainId} size={18} />
          ) : (
            <span className="text-[11px] text-tx3">—</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div className="rounded-[10px] border border-line bg-white/[.025] px-2.5 py-1.5">
            <div className="text-[10px] text-tx3">Pools</div>
            <div className="num font-display text-[14px] font-semibold">{info?.pools.length ?? 0}</div>
          </div>
          <div className="rounded-[10px] border border-line bg-white/[.025] px-2.5 py-1.5">
            <div className="text-[10px] text-tx3">Earned</div>
            <div className="num font-display text-[14px] font-semibold text-accent">
              {earnedNet !== undefined ? `${earned.data?.lowerBound ? "≥ " : ""}${fmtUsd(earnedNet)}` : "—"}
            </div>
          </div>
        </div>
      </div>
    </Link>
  );
}
