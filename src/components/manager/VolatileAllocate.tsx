"use client";

import { useMemo, useRef, useState } from "react";
import { entryWidthTicks, isStrategyPool, type StrategyTemplate } from "@/lib/strategyTemplate";
import { useStrategyBindings } from "@/hooks/useStrategyBindings";
import { withBindings, type StrategyBinding } from "@/lib/strategyBinding";
import { useAccount } from "wagmi";
import { useRouter } from "next/navigation";
import { formatUnits, type Address, type Hex } from "viem";
import { Notice } from "@/components/ui/Notice";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { VolatilePoolTile } from "@/components/manager/VolatilePoolTile";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { useMode } from "@/mode/ModeProvider";
import { usePortfolio } from "@/hooks/usePortfolio";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { usePricesUsd } from "@/hooks/usePricesUsd";
import { withPoolSpotPrices } from "@/lib/valuation";
import { useVolatileAllocateFlow } from "@/hooks/useVolatileAllocateFlow";
import { useRefreshManager } from "@/hooks/useRefreshManager";
import { useToast } from "@/components/ui/Toast";
import { poolIdOf } from "@/lib/planner/allocate";
import { usePoolAprs } from "@/hooks/usePoolAprs";
import { deriveVolatileAllocationPlan, type VolatileRowState } from "@/lib/planner/volatileAllocPlan";
import { optimizeVolatileAllocate } from "@/lib/planner/optimizeVolatileAllocate";
import { splitIdleAcrossRows, type BudgetRow, type BudgetToken } from "@/lib/planner/idleBudget";
import { fmtUsd } from "@/lib/format";
import { TxFeedback } from "@/components/ui/TxFeedback";
import type { ManagerView, PositionView } from "@/lib/types";
import { DEFAULT_SLIPPAGE_BPS, clampToleranceBps } from "@/lib/planner/constants";

// Volatile allocate — Stable-like per-pool tiles. Each pool renders a Top-up row per existing position
// plus one editable Open-new row; every filled row is one leg, all batched into a single allocate(legs).
// Optimize water-fills USD across pools by liquidity (value-weighted, pre-swap aware). Amounts/rows are
// lifted here so Optimize can fill them; the plan aggregates shared token buckets + guards over-spend.
export function VolatileAllocate({
  manager,
  chainId,
  base,
  info,
  get,
  strategy,
}: {
  manager: Address;
  chainId: number;
  base: string;
  info: ManagerView | undefined;
  get: (a: Address) => { symbol: string; decimals: number };
  /** /allocate?strategy=<slug> on a manager that holds the strategy's pools (task_227): its first placement. */
  strategy?: StrategyTemplate;
}) {
  const router = useRouter();
  const toast = useToast();
  const refreshManager = useRefreshManager(manager, chainId);
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const { address: account } = useAccount();
  // Until both are known, treat the caller as the owner: the operator-only guards add reads and caps, and
  // guessing "operator" would cap an owner's swap for nothing.
  const isOwner = !account || !info || account.toLowerCase() === info.owner.toLowerCase();

  const pools = useMemo(() => info?.pools ?? [], [info]);
  const stables = useMemo(() => info?.managedStables ?? [], [info]);
  const { data: positions } = usePortfolio(manager, chainId);
  const { get: apiPriceGet } = usePricesUsd(chainId);
  // API price first, the pool's own spot second (task_078): the split must not hand a leg out at $0
  // just because the gateway does not list its token.
  const priceGet = useMemo(() => withPoolSpotPrices(apiPriceGet, pools, get), [apiPriceGet, pools, get]);

  const poolIds = useMemo(() => pools.map((pc) => poolIdOf(pc.key)), [pools]);
  const { liquidity, hasSource: hasLiquidity } = usePoolsLiquidity(poolIds, chainId);
  // Same cache entries the manager page and the position cards read — see hooks/usePoolAprs.ts.
  const aprs = usePoolAprs(chainId, poolIds);

  // Lifted state (keyed by rowId: pos.salt for top-ups, `${poolId}:new` for open-new rows).
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, VolatileRowState>>({});
  const [ranges, setRanges] = useState<Record<string, { lower?: number; upper?: number }>>({}); // keyed by poolId
  const [optimizeRun, setOptimizeRun] = useState(0);
  // Per pool: the value share of currency0 its open-new row's range asks for (reported by the tile).
  const [openShares, setOpenShares] = useState<Record<string, number | undefined>>({});
  const [slippage, setSlippage] = useState(String(DEFAULT_SLIPPAGE_BPS));
  // Clamped, not taken as typed: a figure past 10 000 bps crashed the planners in render, and a
  // negative one put the swap limit on the wrong side of the price (task_154).
  const slippageBps = clampToleranceBps(Number(slippage)) || DEFAULT_SLIPPAGE_BPS;

  const idle = useMemo(() => {
    const m: Record<string, bigint> = {};
    stables.forEach((a, i) => (m[a.toLowerCase()] = info?.idleBalances[i] ?? 0n));
    return m;
  }, [stables, info]);

  const tokens = useMemo(() => {
    const set = new Map<string, Address>();
    pools.forEach((pc) => {
      set.set(pc.key.currency0.toLowerCase(), pc.key.currency0);
      set.set(pc.key.currency1.toLowerCase(), pc.key.currency1);
    });
    return [...set.values()];
  }, [pools]);

  // Existing positions grouped by pool (liquidity > 0), for the per-pool Top-up rows.
  const byPool = useMemo(() => {
    const m = new Map<string, PositionView[]>();
    (positions ?? []).forEach((p) => {
      if (p.liquidity <= 0n) return;
      const key = poolIdOf(p.key).toLowerCase();
      (m.get(key) ?? m.set(key, []).get(key)!).push(p);
    });
    return m;
  }, [positions]);

  // Every row the tiles will render (top-up per open position + one open-new), with the pair it draws
  // from. Enumerated here rather than inside the tiles because the idle split is a batch-wide decision.
  const rowSlots = useMemo(() => {
    const out: BudgetRow[] = [];
    pools.forEach((pc) => {
      const id = poolIdOf(pc.key);
      const pair = { c0: pc.key.currency0, c1: pc.key.currency1 };
      (byPool.get(id.toLowerCase()) ?? []).forEach((p) => out.push({ rowId: p.salt, ...pair }));
      out.push({ rowId: `${id}:new`, ...pair });
    });
    return out;
  }, [pools, byPool]);

  // Decimals + USD price per token the split reasons in — it hands idle out in dollars so a slice is
  // worth what its row deploys, not merely a pro-rata share of each bucket.
  const budgetTokens = useMemo(() => {
    const m: Record<string, BudgetToken> = {};
    tokens.forEach((a) => (m[a.toLowerCase()] = { decimals: get(a).decimals, price: priceGet(a) }));
    return m;
  }, [tokens, get, priceGet]);

  // Only amounts belonging to a row that actually emitted a leg count as a claim on idle. An amount
  // can outlive its row: dragging the range so the live price falls outside it blanks the input but
  // keeps the state, and a pool whose price hasn't loaded renders no row at all — either way the
  // figure would go on reserving idle that nothing is going to spend, silently starving every other
  // row. Membership in `rows` doesn't depend on the budget (a row builds whenever it has a USD amount,
  // a range around the price and both prices), so reading it here is a filter, not a feedback loop.
  const claimedAmounts = useMemo(() => {
    const m: Record<string, string> = {};
    for (const rowId of Object.keys(rows)) if (amounts[rowId]) m[rowId] = amounts[rowId];
    return m;
  }, [rows, amounts]);

  // Each row's disjoint slice of idle. Pools share token buckets, so a row sized against the WHOLE
  // idle double-counts it against its siblings — see idleBudget.ts.
  const budgets = useMemo(
    () => splitIdleAcrossRows({ rows: rowSlots, amounts: claimedAmounts, idle, tokens: budgetTokens }),
    [rowSlots, claimedAmounts, idle, budgetTokens],
  );

  const plan = deriveVolatileAllocationPlan({ rows, tokens, idle });
  const over = plan.over;

  // task_231: the legs of this submit that land in the strategy's pools, bound to the strategy in this
  // browser once the allocate is confirmed — by salt, which a recenter keeps.
  const { update: updateBindings } = useStrategyBindings();
  const pendingBind = useRef<StrategyBinding[]>([]);

  // Sends the `allocate` analytics event on confirmation, then leaves for the manager page (task_162).
  const tx = useVolatileAllocateFlow(manager, chainId, (blockNumber) => {
    const add = pendingBind.current.map((b) => ({ ...b, at: Date.now() }));
    pendingBind.current = [];
    if (add.length) updateBindings((list) => withBindings(list, add));
    refreshManager(blockNumber);
    router.push(base);
  });
  const { allocate, isPending, isSimulating, isConfirming, hash, error, reverted, reset } = tx;
  const busy = isPending || isConfirming;
  const submittable = plan.legs.length > 0 && over.length === 0 && plan.dupSalts.length === 0 && !busy;

  // An edit starts a new plan, so a failure that described the previous one must go: left on screen
  // it answered "will this work?" about a batch that no longer exists (audit 2026-09 U4). Only on the
  // user's own edits — row state is re-derived in an effect on every price refresh, and clearing
  // there would wipe the error before anyone read it. `receiptError` is kept on purpose: that
  // transaction may have landed, and "check the explorer before retrying" is exactly what an edit
  // before a retry needs to see.
  function clearStale() {
    if (!busy && (error || reverted)) reset();
  }
  function onAmt(rowId: string, v: string) {
    clearStale();
    setAmounts((m) => ({ ...m, [rowId]: v }));
  }
  function onRowChange(rowId: string, state: VolatileRowState | null) {
    setRows((r) => {
      const next = { ...r };
      if (state) next[rowId] = state;
      else delete next[rowId];
      return next;
    });
  }

  // Optimize: value-weighted water-fill across the open-new row of each pool (fills only; the user
  // reviews and executes). Preserves any top-up amounts already typed. See optimizeVolatileAllocate.ts.
  function handleOptimize() {
    if (!info) return;
    clearStale();
    const idleUsd: Record<string, number> = {};
    const skipped: string[] = [];
    stables.forEach((a, i) => {
      const px = priceGet(a);
      const bal = info.idleBalances[i] ?? 0n;
      if (px === undefined && bal > 0n) skipped.push(get(a).symbol);
      idleUsd[a.toLowerCase()] = px ? Number(formatUnits(bal, get(a).decimals)) * px : 0;
    });
    // A leg the optimiser cannot price is a leg it cannot weigh; say so instead of quietly leaving
    // that idle behind (task_078).
    if (skipped.length) toast(`No USD price for ${skipped.join(", ")} — left out of the split`);
    const optPools = pools.map((pc) => {
      const id = poolIdOf(pc.key);
      return {
        poolId: id,
        rowId: `${id}:new`,
        currency0: pc.key.currency0,
        currency1: pc.key.currency1,
        liquidity: liquidity[id.toLowerCase()] ?? 0n,
        inRange: true, // open-new range is seeded around the live price → always in range
        share0: openShares[id],
        // L is in base units of two priced tokens; these turn it into USD depth so pairs compare
        // (task_148). A missing price drops the price factor for every pool, not just this one.
        dec0: get(pc.key.currency0).decimals,
        dec1: get(pc.key.currency1).decimals,
        price0: priceGet(pc.key.currency0),
        price1: priceGet(pc.key.currency1),
      };
    });
    const result = optimizeVolatileAllocate({ pools: optPools, idleUsd, hasLiquidity });
    // Replace open-new amounts with the optimized set; keep top-up (salt-keyed) amounts.
    setAmounts((prev) => {
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) if (!k.endsWith(":new")) next[k] = v;
      return { ...next, ...result };
    });
    setOptimizeRun((n) => n + 1);
    const filled = Object.keys(result).length;
    if (filled === 0) {
      toast("Nothing to allocate — no eligible idle for these pools");
    } else {
      const total = Object.values(result).reduce((s, v) => s + Number(v), 0);
      toast(`Optimized · ${filled} pool${filled === 1 ? "" : "s"} · ${fmtUsd(total)}`);
    }
  }

  const totalIdleUsd = useMemo(
    () => stables.reduce((s, a, i) => s + (priceGet(a) ?? 0) * Number(formatUnits(info?.idleBalances[i] ?? 0n, get(a).decimals)), 0),
    [stables, info, priceGet, get],
  );

  if (pools.length === 0) return <Notice>No configured pools on this manager.</Notice>;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Allocate</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Add an amount to any pool — enter one figure per position and it&apos;s split across the pair,
            pre-swapping in-pool when you hold only one side. A pool can hold several positions at different
            ranges; the same range tops up an existing one.
          </p>
        </div>
        <OptimizeChip context="allocate" className="shrink-0" ready={!!info && totalIdleUsd > 0} onOptimize={handleOptimize} />
      </div>

      <IdleSummary
        stables={stables}
        idleBalances={info?.idleBalances ?? []}
        chainId={chainId}
        get={get}
        price={priceGet}
        over={over}
      />

      {advanced && (
        <label className="flex items-center gap-2 text-[11.5px] text-tx3">
          Price tolerance
          <input
            inputMode="numeric"
            className="num w-20 rounded-[9px] border border-line2 bg-bg p-1.5 text-right"
            value={slippage}
            placeholder={String(DEFAULT_SLIPPAGE_BPS)}
            onChange={(e) => {
              clearStale();
              setSlippage(e.target.value);
            }}
            onBlur={() => setSlippage(String(slippageBps))}
          />
          bps
        </label>
      )}

      <div className="space-y-3">
        {pools.map((pc) => {
          const id = poolIdOf(pc.key) as Hex;
          return (
            <VolatilePoolTile
              apr={aprs.get(id)}
              key={id}
              pc={pc}
              poolId={id}
              chainId={chainId}
              positions={byPool.get(id.toLowerCase()) ?? []}
              budgets={budgets}
              get={get}
              price0={priceGet(pc.key.currency0)}
              price1={priceGet(pc.key.currency1)}
              slippageBps={slippageBps}
              advanced={advanced}
              range={ranges[id] ?? {}}
              onRange={(r) => {
                clearStale();
                setRanges((m) => ({ ...m, [id]: r }));
              }}
              amounts={amounts}
              optimizeRun={optimizeRun}
              onAmt={onAmt}
              onRowChange={onRowChange}
              poolLiquidity={liquidity[id.toLowerCase()]}
              onOpenShare={(s) => setOpenShares((m) => (m[id] === s ? m : { ...m, [id]: s }))}
              manager={manager}
              isOwner={isOwner}
              strategy={strategy && isStrategyPool(strategy, id) ? { widthTicks: entryWidthTicks(strategy, id) } : undefined}
            />
          );
        })}
      </div>

      {over.length > 0 && (
        <Notice tone="danger">
          Planned amounts exceed idle for {over.map((a) => get(a).symbol).join(", ")}. Reduce the inputs or deposit more.
        </Notice>
      )}
      {plan.dupSalts.length > 0 && (
        <Notice tone="danger">
          Two positions target the same range in one batch. Change one open-new range so each position is distinct.
        </Notice>
      )}
      <TxFeedback status={tx} what="the allocation" chainId={chainId} />

      {/* batch bar */}
      <div className="flex flex-wrap items-center gap-5 rounded-[14px] border border-line2 bg-gradient-to-b from-s2 to-s1 px-5 py-4">
        <div>
          <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Single transaction</div>
          <div className="font-display text-[16px] font-semibold">
            {plan.opens} to open · {plan.topups} to top up
          </div>
        </div>
        <div className="flex gap-6">
          <div>
            <div className="text-[11px] text-tx3">Deploying</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(plan.totalDeploy)}</div>
          </div>
          <div>
            <div className="text-[11px] text-tx3">Swaps</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(plan.totalSwap)}</div>
          </div>
        </div>
        <button data-testid="allocate-submit" className="btn-accent ml-auto" disabled={!submittable} onClick={() => {
            pendingBind.current = strategy
              ? plan.legs
                  .filter((l) => isStrategyPool(strategy, l.poolId))
                  .map((l) => ({ chainId, manager, poolId: l.poolId, salt: l.salt, strategy: strategy.slug, title: strategy.title, version: strategy.version, at: 0 }))
              : [];
            allocate(plan.legs, plan.totalDeploy);
          }}>
          {isSimulating
            ? "Checking…"
            : isPending
              ? "Confirm in wallet…"
              : isConfirming
                ? "Allocating…"
                : `Allocate · ${plan.legs.length} position${plan.legs.length === 1 ? "" : "s"}`}
        </button>
      </div>

      {hash && <p className="num text-[11px] text-tx3">tx: {hash}</p>}
    </div>
  );
}
