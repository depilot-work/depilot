"use client";

import { useState } from "react";
import type { Address } from "viem";
import { WETH_BY_CHAIN } from "@config/tokens";
import { isNative } from "@/lib/types";

// Token logo via the DefiLlama token-icons CDN (chain-aware), with a letter-badge fallback when the
// CDN has no logo (404 → onError). Plain <img> so no next/image domain config is needed.
//
// The CDN keys logos by ERC-20 address, so native ETH (0x0) always 404s into an "ET" badge. Alias it
// to the chain's wrapped-native — same asset, same mark, and the only address the CDN can serve for
// it. WETH_BY_CHAIN covers every SUPPORTED_CHAIN; the fallback keeps the badge for anything it misses.
function iconUrl(chainId: number, address: Address): string {
  const key = (isNative(address) ? (WETH_BY_CHAIN[chainId] ?? address) : address).toLowerCase();
  return `https://token-icons.llamao.fi/icons/tokens/${chainId}/${key}?h=32&w=32`;
}

// Deterministic hue from the symbol, for the fallback badge background.
function hueOf(symbol: string): number {
  let h = 0;
  for (let i = 0; i < symbol.length; i++) h = (h * 31 + symbol.charCodeAt(i)) % 360;
  return h;
}

export function TokenIcon({
  address,
  symbol,
  chainId,
  size = 20,
}: {
  address: Address;
  symbol: string;
  chainId: number;
  size?: number;
}) {
  const [broken, setBroken] = useState(false);
  const dim = { width: size, height: size };

  if (broken) {
    return (
      <span
        title={symbol}
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-border font-bold text-bg"
        style={{ ...dim, background: `hsl(${hueOf(symbol)} 70% 70%)`, fontSize: size * 0.4 }}
      >
        {symbol.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      // A server-rendered <img> starts loading before hydration. When the CDN fails first, the
      // `error` event fires before React attaches onError and is lost: the page kept a broken image
      // instead of the badge, and the visual suite flipped between the two (task_268). On attach,
      // a finished load with no pixels is the same failure.
      ref={(el) => {
        if (el && el.complete && el.naturalWidth === 0) setBroken(true);
      }}
      src={iconUrl(chainId, address)}
      alt={symbol}
      title={symbol}
      width={size}
      height={size}
      className="shrink-0 rounded-full border border-border bg-panel-2"
      onError={() => setBroken(true)}
    />
  );
}
