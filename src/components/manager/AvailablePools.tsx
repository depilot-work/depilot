"use client";

import type { Address } from "viem";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";

// Low-emphasis list of discoverable stable pools (compact chips). Hidden where no subgraph (Sepolia).
export function AvailablePools({ chainId }: { chainId: number }) {
  const { data, hasSource } = usePoolDiscovery(chainId, true);
  if (!hasSource) return null;
  const pools = (data ?? []).slice(0, 12);
  if (!pools.length) return null;

  return (
    <section>
      <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-[.06em] text-tx3">
        Available pools <span className="text-tx2">· {pools.length}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {pools.map((p) => (
          <div
            key={`${p.currency0}-${p.currency1}-${p.fee}`}
            className="flex items-center gap-2.5 rounded-[10px] border border-line bg-s1 py-1.5 pl-2.5 pr-3"
          >
            <TokenGlyphStack
              tokens={[
                { address: p.currency0 as Address, symbol: p.symbol0 ?? "?" },
                { address: p.currency1 as Address, symbol: p.symbol1 ?? "?" },
              ]}
              chainId={chainId}
              size={22}
            />
            <span className="font-display text-[13px] font-semibold">
              {p.symbol0}/{p.symbol1}
            </span>
            <span className="num text-[11px] text-tx3">{p.fee / 10000}%</span>
            <span className="dot-live" />
          </div>
        ))}
      </div>
    </section>
  );
}
