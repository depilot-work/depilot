"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { usePoolAprs } from "@/hooks/usePoolAprs";
import { poolIdOf } from "@/lib/planner/allocate";
import { fmtAprWindow } from "@/lib/format";
import { poolStatus } from "@/lib/poolStatus";
import { PoolStatusDot } from "@/components/ui/PoolStatusDot";
import { NATIVE_ADDRESS, type ManagerPool, type PositionView } from "@/lib/types";

// The manager's CONFIGURED pools (allowed at initialization) — what Allocate can target.
// Low-emphasis compact chips. (Not pool discovery; that's only for the Create flow.)
//
// The APR is fetched here rather than passed in: usePoolAprs shares its query key with usePool and
// useAvgApr, so on this page the pools the manager already holds a position in are served from cache
// and only the idle ones cost a request.
//
// Each chip ends in a status dot (task_187): colour = how the pool looks (lib/poolStatus.ts), pulse =
// the manager holds a position there. Built only from what this page already has — no extra request.
export function AvailablePools({
  pools,
  chainId,
  get,
  positions,
}: {
  pools: readonly ManagerPool[];
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  /** The manager's open positions; undefined while loading (the dot then does not pulse yet). */
  positions?: readonly PositionView[];
}) {
  const poolIds = useMemo(() => pools.map((pc) => poolIdOf(pc.key)), [pools]);
  const aprs = usePoolAprs(chainId, poolIds);
  const byPool = useMemo(() => {
    if (!positions) return undefined;
    const m = new Map<string, PositionView[]>();
    for (const p of positions) {
      const id = poolIdOf(p.key).toLowerCase();
      m.set(id, [...(m.get(id) ?? []), p]);
    }
    return m;
  }, [positions]);

  if (!pools.length) return null;

  return (
    <section data-testid="manager-pools">
      <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-[.06em] text-tx3">
        Available pools <span className="text-tx2">· {pools.length}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {pools.map((pc, i) => {
          const t0 = get(pc.key.currency0);
          const t1 = get(pc.key.currency1);
          const poolId = poolIdOf(pc.key);
          const apr = aprs.get(poolId);
          const mine = byPool ? (byPool.get(poolId.toLowerCase()) ?? []) : undefined;
          const status = poolStatus({
            // The lens carries a price per pool; the direct-read fallback does not, but a position
            // in the pool was read with one — same price, no extra request.
            sqrtPriceX96: pc.sqrtPriceX96 ?? mine?.[0]?.sqrtPriceX96,
            liquidity: pc.liquidity,
            positions: mine,
            apr,
            aprPending: aprs.pending(poolId),
            rejected: aprs.rejected(poolId),
          });
          const hooked = pc.key.hooks.toLowerCase() !== NATIVE_ADDRESS;
          return (
            <div
              key={i}
              data-testid="manager-pool"
              data-pair={`${t0.symbol}/${t1.symbol}`}
              data-fee={pc.key.fee}
              className="flex items-center gap-2.5 rounded-[10px] border border-line bg-s1 py-1.5 pl-2.5 pr-3"
            >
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
              {/* A hooked pool keeps the same colours: the hook is a fact about the pool, not a verdict. */}
              {hooked && (
                <span
                  className="rounded-[4px] border border-line2 px-1 text-[9px] font-semibold uppercase tracking-wide text-tx3"
                  title={`Pool with a hook contract ${pc.key.hooks}`}
                >
                  hook
                </span>
              )}
              <PoolStatusDot {...status} />
            </div>
          );
        })}
      </div>
    </section>
  );
}
