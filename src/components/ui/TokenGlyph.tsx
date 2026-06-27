"use client";

import type { Address } from "viem";
import { TokenIcon } from "@/components/TokenIcon";

// Overlapping round token glyphs (design: −9px overlap @30px, 2px bg-colored ring). Reuses TokenIcon
// (real CDN logo → colored letter fallback).
export function TokenGlyphStack({
  tokens,
  chainId,
  size = 30,
}: {
  tokens: { address: Address; symbol: string }[];
  chainId: number;
  size?: number;
}) {
  const overlap = Math.round(size * 0.3);
  return (
    <div className="flex items-center">
      {tokens.map((t, i) => (
        <span
          key={`${t.address}-${i}`}
          className="rounded-full ring-2 ring-bg"
          style={{ marginLeft: i === 0 ? 0 : -overlap, zIndex: tokens.length - i }}
        >
          <TokenIcon address={t.address} symbol={t.symbol} chainId={chainId} size={size} />
        </span>
      ))}
    </div>
  );
}
