"use client";

import { useEffect, useMemo, useState, use } from "react";
import { BackLink } from "@/components/BackLink";
import { useRouter } from "next/navigation";
import type { Address } from "viem";
import { useAccount } from "wagmi";

import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { usePoolAprs } from "@/hooks/usePoolAprs";
import { useAllocateFlow } from "@/hooks/useAllocateFlow";
import { useProduct } from "@/hooks/useProduct";
import { useManagerStrategy } from "@/hooks/useManagerStrategy";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { VolatileAllocate } from "@/components/manager/VolatileAllocate";
import { RoleGate } from "@/components/manager/RoleGate";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { AllocRow, DisabledPoolRow } from "@/components/manager/AllocRow";
import { StableOracleNotice } from "@/components/manager/OracleNotices";
import { AllocResult } from "@/components/manager/AllocResult";
import { AllocPreview } from "@/components/manager/AllocPreview";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { Notice } from "@/components/ui/Notice";
import { getSqrtRatioAtTick, poolIdOf, rangeShare0 } from "@/lib/planner/allocate";
import { deriveAllocationPlan, type RowState } from "@/lib/planner/allocatePlan";
import { isTickOutsideRange, positionRanges } from "@/lib/planner/rangeGuard";
import { optimizeAllocate } from "@/lib/planner/optimizeAllocate";
import { stableRowSizing, stableShare0 } from "@/lib/planner/allocateRow";
import { splitStableIdle, type StableBudgetRow } from "@/lib/planner/stableIdleBudget";
import { fmtUsd, stableToUsd, tickFromSqrtPriceX96 } from "@/lib/format";
import { TxFeedback } from "@/components/ui/TxFeedback";

export default function AllocatePage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  // task_248: allocate is `onlyAuthorized` — the owner or an operator. Anyone else gets a line, not a form.
  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} chainId={chainId} manager={manager} />
      <RoleGate chainId={chainId} manager={manager} allow="operate" what="allocate this manager's funds">
        <AllocateForm chainId={chainId} manager={manager} base={base} />
      </RoleGate>
    </div>
  );
}

function AllocateForm({ chainId, manager, base }: { chainId: number; manager: Address; base: string }) {
  const router = useRouter();
  const toast = useToast();

  const { data: info } = useManagerInfo(manager, chainId);
  const { address: account } = useAccount();
  // Until both are known, treat the caller as the owner — the same default VolatileAllocate takes: the
  // operator-only notices below cost reads, and guessing "operator" would warn an owner for nothing.
  const isOwner = !account || !info || account.toLowerCase() === info.owner.toLowerCase();
  const { product } = useProduct(manager, chainId);
  const strategy = useManagerStrategy(chainId, manager);
  const isVol = product === "volatile";
  const { data: positions } = usePortfolio(manager, chainId);
  const pools = useMemo(() => info?.pools ?? [], [info]);
  const stables = useMemo(() => info?.managedStables ?? [], [info]);
  const { get } = useTokenMetas(stables, chainId);

  const [rows, setRows] = useState<Record<string, RowState>>({});
  // Per-pool USD input, lifted out of AllocRow so Optimize can fill it (key = poolId).
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  // Bumped on each Optimize click → triggers the per-card fill highlight.
  const [optimizeRun, setOptimizeRun] = useState(0);
  // "auto" = allocate from all idle (both pool sides). An address = single-source allocateFrom mode.
  const [source, setSource] = useState<Address | "auto">("auto");

  // Switching source changes leg sizing/eligible pools — clear any pending row amounts.
  /* eslint-disable react-hooks/set-state-in-effect -- clearing pending rows when the source changes is the effect's purpose */
  useEffect(() => {
    setRows({});
    setAmounts({});
  }, [source]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const idle = useMemo(() => {
    const m: Record<string, bigint> = {};
    stables.forEach((a, i) => (m[a.toLowerCase()] = info?.idleBalances[i] ?? 0n));
    return m;
  }, [stables, info]);
  const existing = useMemo(() => {
    const set = new Set<string>();
    positions?.forEach((p) => p.liquidity > 0n && set.add(p.salt.toLowerCase()));
    return set;
  }, [positions]);

  // On-chain pool depth + current tick for the Optimize weighting / range guard (batched multicall).
  const poolIds = useMemo(() => pools.map((pc) => poolIdOf(pc.key)), [pools]);
  const { liquidity, ticks, sqrtPrices, hasSource: hasStateView } = usePoolsLiquidity(poolIds, chainId);

  // Fee APR per configured pool, one fetch per pool through the same cache entry the manager page and
  // the position cards use. Deciding how much money goes into which pool is the one screen that had
  // no yield figure on it at all.
  const aprs = usePoolAprs(chainId, poolIds);

  // StateView is the live source, but it is not deployed on every chain and individual calls can
  // revert. The lens already returned a price and depth per pool in the same read that produced
  // `pools`, so fall back to that instead of treating the pool as unknown.
  const poolState = useMemo(() => {
    const m: Record<string, { tick?: number; liquidity: bigint }> = {};
    pools.forEach((pc) => {
      const id = poolIdOf(pc.key).toLowerCase();
      const fallbackTick = pc.sqrtPriceX96 ? tickFromSqrtPriceX96(pc.sqrtPriceX96) : undefined;
      m[id] = { tick: ticks[id] ?? fallbackTick, liquidity: liquidity[id] ?? pc.liquidity ?? 0n };
    });
    return m;
  }, [pools, ticks, liquidity]);
  const hasLiquidity = hasStateView || pools.some((pc) => pc.liquidity !== undefined);

  // A position whose live price has left its range can only take a single-sided deposit — flag it so
  // we never auto-fill or submit a (broken) two-sided leg into it. Only pools whose range we actually
  // know are judged; see planner/rangeGuard.ts for why an unknown range must stay silent.
  const ranges = useMemo(() => positionRanges(positions), [positions]);
  const outOfRange = useMemo(() => {
    const set = new Set<string>();
    pools.forEach((pc) => {
      const id = poolIdOf(pc.key);
      if (isTickOutsideRange(poolState[id.toLowerCase()]?.tick, ranges.get(id.toLowerCase()))) set.add(id);
    });
    return set;
  }, [pools, poolState, ranges]);

  // Each row's slice of idle in "All idle" mode. Pools share token buckets, so a row handed the WHOLE
  // idle decides its pre-swap as if it were alone and the batch can block on a plan that has a funded
  // arrangement (audit 2026-09 U7) — see stableIdleBudget.ts. Built from the typed amounts and the
  // same range/price the row sizes from, never from the rows' emitted state, so the split cannot feed
  // back into itself. Single-source mode keeps the whole idle: there the source pays every row by
  // construction and the overspend guard is on that one token.
  const budgets = useMemo(() => {
    if (source !== "auto") return undefined;
    const budgetRows: StableBudgetRow[] = pools.map((pc) => {
      const id = poolIdOf(pc.key);
      const usd = Number(amounts[id]) || 0;
      // An out-of-range row keeps its amount in state but emits no leg; it must not reserve idle.
      const sizing =
        usd > 0 && !outOfRange.has(id)
          ? stableRowSizing({
              usd,
              share0: stableShare0({
                tickLower: pc.tickLower,
                tickUpper: pc.tickUpper,
                sqrtPriceX96: sqrtPrices[id.toLowerCase()] ?? pc.sqrtPriceX96 ?? 0n,
              }),
              dec0: get(pc.key.currency0).decimals,
              dec1: get(pc.key.currency1).decimals,
            })
          : undefined;
      return { rowId: id, c0: pc.key.currency0, c1: pc.key.currency1, sizing };
    });
    return splitStableIdle({ rows: budgetRows, idle });
  }, [source, pools, amounts, outOfRange, sqrtPrices, get, idle]);

  const { active, legs, opens, topups, totalDeploy, totalSwap, sourceUsed, over, spendList } = deriveAllocationPlan({
    rows,
    source,
    stables,
    idle,
  });

  const flow = useAllocateFlow(manager, chainId, base, {
    positions: active.length,
    usdTotal: totalDeploy,
    mode: source === "auto" ? "auto" : "single",
  });
  const submittable = legs.length > 0 && over.length === 0 && !flow.isPending && !flow.isConfirming;

  // Optimize: auto-fill every pool card's USD from idle size/composition weighted by pool depth.
  // Fills only — the user reviews and clicks Execute. See lib/planner/optimizeAllocate.ts.
  function handleOptimize() {
    if (!info) return;
    const idleUsd: Record<string, number> = {};
    stables.forEach((a, i) => (idleUsd[a.toLowerCase()] = stableToUsd(info.idleBalances[i] ?? 0n, get(a).decimals)));
    const optPools = pools.map((pc) => {
      const id = poolIdOf(pc.key).toLowerCase();
      // The row splits by the pool's range at the live price (task_124) — the same range and price
      // AllocRow sizes from — so draw the buckets at that rate. Unknown range or price ⇒ undefined ⇒
      // half/half, which is what the row does then too.
      const sqrtP = sqrtPrices[id] ?? pc.sqrtPriceX96;
      const share0 =
        pc.tickLower !== undefined && pc.tickUpper !== undefined && sqrtP
          ? rangeShare0(sqrtP, getSqrtRatioAtTick(pc.tickLower), getSqrtRatioAtTick(pc.tickUpper))
          : undefined;
      return {
        poolId: poolIdOf(pc.key),
        currency0: pc.key.currency0,
        currency1: pc.key.currency1,
        liquidity: poolState[id]?.liquidity ?? 0n,
        inRange: !outOfRange.has(poolIdOf(pc.key)),
        share0,
        // L is in base units; decimals make pairs comparable (task_148).
        dec0: get(pc.key.currency0).decimals,
        dec1: get(pc.key.currency1).decimals,
      };
    });
    const result = optimizeAllocate({ pools: optPools, idleUsd, source, hasLiquidity });
    setAmounts(result);
    setOptimizeRun((n) => n + 1); // flash the filled cards
    const filled = Object.keys(result).length;
    if (filled === 0) {
      toast("Nothing to allocate — no eligible idle for these pools");
    } else {
      const total = Object.values(result).reduce((s, v) => s + Number(v), 0);
      toast(`Optimized · ${filled} pool${filled === 1 ? "" : "s"} · ${fmtUsd(total)}`);
    }
  }

  function execute() {
    if (source === "auto") flow.allocate(legs);
    else flow.allocateFrom(source, sourceUsed, legs);
  }

  // Volatile managers use per-call ranges + multi-position-per-pool — a distinct allocate flow.
  if (isVol) {
    return <VolatileAllocate manager={manager} chainId={chainId} base={base} info={info} get={get} strategy={strategy.state === "ok" ? strategy.template : undefined} />;
  }

  return (
    <div className="space-y-6">
      {flow.result ? (
        <AllocResult result={flow.result} get={get} onDone={() => { flow.dismissResult(); router.push(base); }} />
      ) : (
      <>
      <div>
        <h1 className="font-display text-[20px] font-semibold">Allocate</h1>
        <p className="mt-1 text-[13px] text-tx2">
          {source === "auto"
            ? "Open or top up one position per pool from idle stablecoins. Selected pools deploy in a single transaction."
            : `Deploy only ${get(source).symbol} — it's swapped into each pool's other side, so no other stablecoin is spent.`}
        </p>
      </div>

      {/* Source selector: all idle (auto) vs a single managed stable (allocateFrom). */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-tx3">From</span>
        <button
          onClick={() => setSource("auto")}
          className={`rounded-[9px] border px-3 py-1.5 text-[12.5px] font-semibold transition ${
            source === "auto" ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s2 text-tx2 hover:text-tx"
          }`}
        >
          All idle
        </button>
        {stables.map((a) => {
          const on = source !== "auto" && source.toLowerCase() === a.toLowerCase();
          return (
            <button
              key={a}
              onClick={() => setSource(a)}
              className={`rounded-[9px] border px-3 py-1.5 text-[12.5px] font-semibold transition ${
                on ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s2 text-tx2 hover:text-tx"
              }`}
            >
              {get(a).symbol}
            </button>
          );
        })}
        <OptimizeChip
          context="allocate"
          className="ml-auto"
          onOptimize={handleOptimize}
          ready={!!info && pools.length > 0}
        />
      </div>

      <IdleSummary stables={stables} idleBalances={info?.idleBalances ?? []} chainId={chainId} get={get} over={over} />

      {pools.length === 0 ? (
        <Notice>No configured pools on this manager.</Notice>
      ) : (
        <div className="space-y-3">
          {pools.map((pc) => {
            const id = poolIdOf(pc.key);
            // In single-source mode, the source must be one side of the pool (else it can't be funded).
            const side: 0 | 1 | undefined | null =
              source === "auto"
                ? undefined
                : pc.key.currency0.toLowerCase() === source.toLowerCase()
                  ? 0
                  : pc.key.currency1.toLowerCase() === source.toLowerCase()
                    ? 1
                    : null;
            if (side === null) {
              return <DisabledPoolRow key={id} pc={pc} chainId={chainId} get={get} sourceSym={get(source as Address).symbol} />;
            }
            return (
              <div key={`${id}-${source}`} className="space-y-2">
              <StableOracleNotice
                manager={manager}
                chainId={chainId}
                currency0={pc.key.currency0}
                currency1={pc.key.currency1}
                sqrtPriceX96={sqrtPrices[id.toLowerCase()] ?? pc.sqrtPriceX96}
                isOwner={isOwner}
                label={`${get(pc.key.currency0).symbol}/${get(pc.key.currency1).symbol}`}
              />
              <AllocRow
                pc={pc}
                poolId={id}
                chainId={chainId}
                apr={aprs.get(id)}
                statePrice={sqrtPrices[id.toLowerCase()]}
                idle0={budgets?.[id]?.idle0 ?? idle[pc.key.currency0.toLowerCase()] ?? 0n}
                idle1={budgets?.[id]?.idle1 ?? idle[pc.key.currency1.toLowerCase()] ?? 0n}
                topup={existing.has(id.toLowerCase())}
                get={get}
                forceSwapFrom={side}
                outOfRange={outOfRange.has(id)}
                value={amounts[id] ?? ""}
                optimizeRun={optimizeRun}
                onAmt={(v) => setAmounts((m) => ({ ...m, [id]: v }))}
                maxUsd={
                  source === "auto"
                    ? budgets?.[id] &&
                      stableToUsd(budgets[id].max0, get(pc.key.currency0).decimals) +
                        stableToUsd(budgets[id].max1, get(pc.key.currency1).decimals)
                    : stableToUsd(idle[source.toLowerCase()] ?? 0n, get(source as Address).decimals)
                }
                onChange={(state) =>
                  setRows((r) => {
                    const next = { ...r };
                    if (state) next[id] = state;
                    else delete next[id];
                    return next;
                  })
                }
              />
              </div>
            );
          })}
        </div>
      )}

      {outOfRange.size > 0 && (
        <Notice tone="warn">
          The price has moved outside the range this manager holds {outOfRange.size === 1 ? "its" : "their"}{" "}
          position{outOfRange.size === 1 ? "" : "s"} at in {outOfRange.size} pool
          {outOfRange.size === 1 ? "" : "s"}, so a two-sided deposit isn&apos;t possible —{" "}
          {outOfRange.size === 1 ? "it is" : "they are"} disabled here. A stable manager&apos;s range is fixed
          when the manager is created, so this clears on its own once the price comes back inside.
        </Notice>
      )}
      {over.length > 0 && (
        <Notice tone="warn">
          Planned amounts exceed idle for {over.map((a) => get(a).symbol).join(", ")}. Reduce the inputs or
          deposit more.
        </Notice>
      )}
      <TxFeedback status={flow} what="the allocation" chainId={chainId} />

      {/* Pre-confirm preview (from the plan) */}
      {active.length > 0 && over.length === 0 && (
        <AllocPreview opens={opens} topups={topups} spendList={spendList} totalSwap={totalSwap} source={source} get={get} />
      )}

      {/* batch bar */}
      <div className="flex flex-wrap items-center gap-5 rounded-[14px] border border-line2 bg-gradient-to-b from-s2 to-s1 px-5 py-4">
        <div>
          <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Single transaction</div>
          <div className="font-display text-[16px] font-semibold">
            {opens} to open · {topups} to top up
          </div>
        </div>
        <div className="flex gap-6">
          <div>
            <div className="text-[11px] text-tx3">Deploying</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(totalDeploy)}</div>
          </div>
          <div>
            <div className="text-[11px] text-tx3">Swaps</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(totalSwap)}</div>
          </div>
        </div>
        <button className="btn-accent ml-auto" disabled={!submittable} onClick={execute}>
          {flow.isSimulating ? "Checking…" : flow.isPending ? "Confirm in wallet…" : flow.isConfirming ? "Allocating…" : `Execute · ${legs.length} position${legs.length === 1 ? "" : "s"}`}
        </button>
      </div>
      </>
      )}
    </div>
  );
}
