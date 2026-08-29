"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { usePoolAprs } from "@/hooks/usePoolAprs";
import { poolIdOf } from "@/lib/planner/allocate";
import { fmtAprWindow } from "@/lib/format";
import type { ManagerPool } from "@/lib/types";

// The manager's CONFIGURED pools (allowed at initialization) — what Allocate can target.
// Low-emphasis compact chips. (Not pool discovery; that's only for the Create flow.)
//
// The APR is fetched here rather than passed in: usePoolAprs shares its query key with usePool and
// useAvgApr, so on this page the pools the manager already holds a position in are served from cache
// and only the idle ones cost a request.
export function AvailablePools({
  pools,
  chainId,
  get,
}: {
  pools: readonly ManagerPool[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  const poolIds = useMemo(() => pools.map((pc) => poolIdOf(pc.key)), [pools]);
  const aprs = usePoolAprs(chainId, poolIds);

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
          const apr = aprs.get(poolIdOf(pc.key));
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
              {/* Silent while loading and on chains with no discovery: a chip is not the place to
                  explain an absent source, and the position cards below already do it in full. */}
              {apr && <span className="num text-[11px] text-tx2">{fmtAprWindow(apr.pct, apr.windowDays)}</span>}
              <span className="dot-live" />
            </div>
          );
        })}
      </div>
    </section>
  );
}
