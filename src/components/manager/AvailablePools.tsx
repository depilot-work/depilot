"use client";

import type { Address } from "viem";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import type { ManagerPool } from "@/lib/types";

// The manager's CONFIGURED pools (allowed at initialization) — what Allocate can target.
// Low-emphasis compact chips. (Not pool discovery; that's only for the Create flow.)
export function AvailablePools({
  pools,
  chainId,
  get,
}: {
  pools: readonly ManagerPool[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  if (!pools.length) return null;

  return (
    <section>
      <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-[.06em] text-tx3">
        Available pools <span className="text-tx2">· {pools.length}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {pools.map((pc, i) => {
          const t0 = get(pc.key.currency0);
          const t1 = get(pc.key.currency1);
          return (
            <div key={i} className="flex items-center gap-2.5 rounded-[10px] border border-line bg-s1 py-1.5 pl-2.5 pr-3">
              <TokenGlyphStack
                tokens={[
                  { address: pc.key.currency0, symbol: t0.symbol },
                  { address: pc.key.currency1, symbol: t1.symbol },
                ]}
                chainId={chainId}
                size={22}
              />
              <span className="font-display text-[13px] font-semibold">
                {t0.symbol}/{t1.symbol}
              </span>
              <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
              <span className="dot-live" />
            </div>
          );
        })}
      </div>
    </section>
  );
}
