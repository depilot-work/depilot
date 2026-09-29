"use client";

import type { Address } from "viem";
import { Notice } from "@/components/ui/Notice";
import { useOracleReference } from "@/hooks/useOracleReference";
import { spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";

// Operator-only oracle notices shared by the Recenter and Move modals and the allocate tiles. The
// per-surface ones (range off the reference, spot past the bound) stay with their surfaces: their wording
// depends on what the surface lets the operator change.

/**
 * A feed of this pair is past its heartbeat. The oracle then declines to judge, and an operator's swap or
 * add fails closed whatever the plan — the same shape as having no oracle at all, but it clears on its own
 * when the feed next updates (the audit's U6).
 */
export function StaleOracleNotice({ action }: { action: string }) {
  return (
    <Notice tone="warn">
      A price feed behind this manager&apos;s oracle has not updated within its heartbeat, so the oracle
      declines to judge and an operator can&apos;t {action} here right now — the manager fails closed
      (OperatorSwapUnverified). It clears when the feed updates. The owner is not gated.
    </Notice>
  );
}

/**
 * The balancing swap is expected to realize at or past the oracle's `maxDeviationBps` below fair value —
 * fee, impact and the pool's own distance from the reference together. A warning, not a block: the
 * estimate is a model, and the pre-simulation has the last word.
 */
export function SwapDeviationNotice({ bps, maxDeviationBps }: { bps: number; maxDeviationBps: number }) {
  return (
    <Notice tone="warn">
      The balancing swap is expected to realize ~<span className="num">{bps.toFixed(0)}</span> bps below the
      oracle&apos;s fair price (pool fee, price impact and the pool&apos;s distance from the reference
      together), and an operator&apos;s swap may give up at most{" "}
      <span className="num">{maxDeviationBps}</span> bps — the manager will likely reject it with
      PriceOutOfBounds. A smaller amount, or a deeper pool, leaves more room.
    </Notice>
  );
}

/**
 * The Stable allocate page's view of the oracle for one pool, for an OPERATOR (the audit's U6). A Stable
 * operator cannot choose a range, so of the three bounds only two reach them: the spot price on every add
 * (StableLPManager checks it before minting), and a feed that has gone stale. Stable pools are deep and
 * rarely drift, so this is a notice, not a block — the pre-simulation still has the last word.
 *
 * The owner is not gated and pays for no reads: the hook is disabled for them.
 */
export function StableOracleNotice({
  manager,
  chainId,
  currency0,
  currency1,
  sqrtPriceX96,
  isOwner,
  label,
}: {
  manager: Address;
  chainId: number;
  currency0: Address;
  currency1: Address;
  sqrtPriceX96: bigint | undefined;
  isOwner: boolean;
  label: string;
}) {
  const ref = useOracleReference(isOwner ? undefined : manager, chainId, currency0, currency1);
  if (isOwner || !ref.oracle) return null;
  if (ref.stale) return <StaleOracleNotice action={`allocate into ${label}`} />;
  const poolTick = sqrtPriceX96 !== undefined ? sqrtPriceTick(sqrtPriceX96) : undefined;
  const off = poolTick !== undefined && ref.tickExact !== undefined ? spotOffsetBps(poolTick, ref.tickExact) : undefined;
  if (off === undefined || ref.maxSpotDeviationBps === undefined || Math.abs(off) <= ref.maxSpotDeviationBps) return null;
  return (
    <Notice tone="warn">
      {label} trades <span className="num">{Math.abs(off).toFixed(0)}</span> bps {off > 0 ? "above" : "below"} the
      oracle reference, and an operator may add only within <span className="num">{ref.maxSpotDeviationBps}</span>{" "}
      bps of it — an allocate into this pool will be rejected (SpotPriceOutOfBounds) until the two converge. The
      owner is not gated.
    </Notice>
  );
}
