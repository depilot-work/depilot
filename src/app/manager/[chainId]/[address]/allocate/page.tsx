"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { decodeEventLog, erc20Abi, getAddress, parseUnits, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { deploymentAddresses, isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { useAllocate } from "@/hooks/useAllocate";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { Notice } from "@/components/ui/Notice";
import { poolIdOf, type AllocLeg } from "@/lib/planner/allocate";
import { buildAllocLeg, type AllocSwapOverride } from "@/lib/planner/allocateRow";
import { optimizeAllocate } from "@/lib/planner/optimizeAllocate";
import { track } from "@/lib/analytics";
import { fmtAmount, fmtUsd, shortAddr, stableToUsd } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { PoolConfig } from "@/lib/types";

type RowState = {
  leg: AllocLeg;
  deployUsd: number;
  swapUsd: number;
  topup: boolean;
  c0: Address;
  c1: Address;
  used0: bigint;
  used1: bigint;
};
type Flow = { token: Address; value: bigint };

export default function AllocatePage({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const toast = useToast();

  const { data: info } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const pools = info?.pools ?? [];
  const stables = info?.managedStables ?? [];
  const { get } = useTokenMetas(stables, chainId);
  const { allocate, allocateFrom, hash, isPending, isConfirming, isConfirmed, error } = useAllocate(manager, chainId);
  const client = usePublicClient();

  const [rows, setRows] = useState<Record<string, RowState>>({});
  // Per-pool USD input, lifted out of AllocRow so Optimize can fill it (key = poolId).
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  // Bumped on each Optimize click → triggers the per-card fill highlight.
  const [optimizeRun, setOptimizeRun] = useState(0);
  // "auto" = allocate from all idle (both pool sides). An address = single-source allocateFrom mode.
  const [source, setSource] = useState<Address | "auto">("auto");
  // Post-tx breakdown (decoded from the allocate transaction).
  const [result, setResult] = useState<{ deployed: Flow[]; returned: Flow[] } | null>(null);

  // Switching source changes leg sizing/eligible pools — clear any pending row amounts.
  useEffect(() => {
    setRows({});
    setAmounts({});
  }, [source]);

  useEffect(() => {
    if (isConfirmed && hash) {
      const done = Object.values(rows).filter((r) => r.deployUsd > 0);
      track("allocate", {
        chain_id: chainId,
        positions: done.length,
        usd_total: done.reduce((s, r) => s + r.deployUsd, 0),
        mode: source === "auto" ? "auto" : "single",
      });
      toast("Allocation submitted");
      void buildAllocResult(hash);
    }
  }, [isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Decode the allocate tx: net deployed (manager→PoolManager) minus residual returned (PoolManager→manager).
  async function buildAllocResult(h: Hex) {
    const pm = deploymentAddresses(chainId).poolManager;
    if (!client || !pm) {
      router.push(base);
      return;
    }
    const PM = getAddress(pm);
    const MGR = getAddress(manager);
    const prov: Record<string, bigint> = {};
    const ret: Record<string, bigint> = {};
    try {
      const r = await client.getTransactionReceipt({ hash: h });
      for (const l of r.logs) {
        try {
          const ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics });
          if (ev.eventName !== "Transfer") continue;
          const from = getAddress(ev.args.from as Address);
          const to = getAddress(ev.args.to as Address);
          const tok = getAddress(l.address);
          if (from === MGR && to === PM) prov[tok] = (prov[tok] ?? 0n) + (ev.args.value as bigint);
          else if (from === PM && to === MGR) ret[tok] = (ret[tok] ?? 0n) + (ev.args.value as bigint);
        } catch {
          /* non-Transfer */
        }
      }
    } catch {
      router.push(base);
      return;
    }
    const tokens = new Set([...Object.keys(prov), ...Object.keys(ret)]);
    const deployed: Flow[] = [];
    const returned: Flow[] = [];
    tokens.forEach((t) => {
      const net = (prov[t] ?? 0n) - (ret[t] ?? 0n);
      if (net > 0n) deployed.push({ token: t as Address, value: net });
      const rr = ret[t] ?? 0n;
      if (rr > 0n) returned.push({ token: t as Address, value: rr });
    });
    setResult({ deployed, returned });
  }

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
  const { liquidity, ticks, hasSource: hasLiquidity } = usePoolsLiquidity(poolIds, chainId);

  // A pool whose live price sits outside its configured tick range can only take a single-sided
  // deposit — flag it so we never auto-fill or submit a (broken) two-sided leg into it.
  const outOfRange = useMemo(() => {
    const set = new Set<string>();
    pools.forEach((pc) => {
      const t = ticks[poolIdOf(pc.key).toLowerCase()];
      if (t !== undefined && (t < pc.tickLower || t > pc.tickUpper)) set.add(poolIdOf(pc.key));
    });
    return set;
  }, [pools, ticks]);

  // Optimize: auto-fill every pool card's USD from idle size/composition weighted by pool depth.
  // Fills only — the user reviews and clicks Execute. See lib/planner/optimizeAllocate.ts.
  function handleOptimize() {
    if (!info) return;
    const idleUsd: Record<string, number> = {};
    stables.forEach((a, i) => (idleUsd[a.toLowerCase()] = stableToUsd(info.idleBalances[i] ?? 0n, get(a).decimals)));
    const optPools = pools.map((pc) => ({
      poolId: poolIdOf(pc.key),
      currency0: pc.key.currency0,
      currency1: pc.key.currency1,
      liquidity: liquidity[poolIdOf(pc.key).toLowerCase()] ?? 0n,
      inRange: !outOfRange.has(poolIdOf(pc.key)),
    }));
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

  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <Back />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  const active = Object.values(rows).filter((r) => r.deployUsd > 0);
  const legs = active.map((r) => r.leg);
  const opens = active.filter((r) => !r.topup).length;
  const topups = active.filter((r) => r.topup).length;
  const totalDeploy = active.reduce((s, r) => s + r.deployUsd, 0);
  const totalSwap = active.reduce((s, r) => s + r.swapUsd, 0);

  // Per-token guard: aggregate each token's consumption across all rows and compare to idle.
  // (Total-USD alone would miss "enough overall but short of token X" — which reverts on-chain.)
  const consumed: Record<string, bigint> = {};
  active.forEach((r) => {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    consumed[a0] = (consumed[a0] ?? 0n) + r.used0;
    consumed[a1] = (consumed[a1] ?? 0n) + r.used1;
  });
  // Auto mode: every pool token must fit its idle. Single-source mode: only the source is drawn from idle
  // (the other side comes from the in-pool swap), so guard the source token alone.
  const sourceUsed = source === "auto" ? 0n : consumed[source.toLowerCase()] ?? 0n;
  const over =
    source === "auto"
      ? stables.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > (idle[a.toLowerCase()] ?? 0n))
      : sourceUsed > (idle[source.toLowerCase()] ?? 0n)
        ? [source]
        : [];

  const submittable = legs.length > 0 && over.length === 0 && !isPending && !isConfirming;

  function execute() {
    if (source === "auto") allocate(legs);
    else allocateFrom(source, sourceUsed, legs);
  }

  // Per-token spend-from-idle for the preview (auto: every consumed token; single-source: only the source).
  const spendList: Flow[] =
    source === "auto"
      ? stables.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > 0n).map((a) => ({ token: a, value: consumed[a.toLowerCase()] }))
      : sourceUsed > 0n
        ? [{ token: source, value: sourceUsed }]
        : [];

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      {result ? (
        <AllocResult result={result} get={get} onDone={() => { setResult(null); router.push(base); }} />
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
              <AllocRow
                key={`${id}-${source}`}
                pc={pc}
                poolId={id}
                chainId={chainId}
                idle0={idle[pc.key.currency0.toLowerCase()] ?? 0n}
                idle1={idle[pc.key.currency1.toLowerCase()] ?? 0n}
                topup={existing.has(id.toLowerCase())}
                get={get}
                forceSwapFrom={side}
                outOfRange={outOfRange.has(id)}
                value={amounts[id] ?? ""}
                optimizeRun={optimizeRun}
                onAmt={(v) => setAmounts((m) => ({ ...m, [id]: v }))}
                maxUsd={
                  source === "auto" ? undefined : stableToUsd(idle[source.toLowerCase()] ?? 0n, get(source as Address).decimals)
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
            );
          })}
        </div>
      )}

      {outOfRange.size > 0 && (
        <Notice tone="warn">
          {outOfRange.size} pool{outOfRange.size === 1 ? "" : "s"} {outOfRange.size === 1 ? "has" : "have"} a price
          outside their configured tick range, so a two-sided deposit isn&apos;t possible — they&apos;re disabled
          here. This usually means the range was set without accounting for the tokens&apos; decimals; recreate the
          pool with a decimal-aware range.
        </Notice>
      )}
      {over.length > 0 && (
        <Notice tone="warn">
          Planned amounts exceed idle for {over.map((a) => get(a).symbol).join(", ")}. Reduce the inputs or
          deposit more.
        </Notice>
      )}
      {error && <Notice tone="danger">{friendlyError(error)}</Notice>}

      {/* Pre-confirm preview (from the plan) */}
      {active.length > 0 && over.length === 0 && (
        <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
          <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
          <PreviewRow k="Positions" v={`${opens} open · ${topups} top up`} />
          {spendList.map((s) => (
            <PreviewRow key={s.token} k={`Spends ${get(s.token).symbol}`} v={fmtAmount(s.value, get(s.token).decimals, 4)} />
          ))}
          {totalSwap > 0 && <PreviewRow k="Swaps" v={`~${fmtUsd(totalSwap)}`} />}
          {source !== "auto" && <div className="pt-1 text-[11px] text-tx3">Only {get(source).symbol} is spent (other side from swap).</div>}
        </div>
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
          {isPending ? "Confirm in wallet…" : isConfirming ? "Allocating…" : `Execute · ${legs.length} position${legs.length === 1 ? "" : "s"}`}
        </button>
      </div>
      </>
      )}
    </div>
  );
}

function AllocRow({
  pc,
  poolId,
  chainId,
  idle0,
  idle1,
  topup,
  get,
  onChange,
  forceSwapFrom,
  outOfRange = false,
  value,
  optimizeRun = 0,
  onAmt,
  maxUsd: maxUsdOverride,
}: {
  pc: PoolConfig;
  poolId: Hex;
  chainId: number;
  idle0: bigint;
  idle1: bigint;
  topup: boolean;
  get: (a: Address) => { symbol: string; decimals: number };
  onChange: (s: RowState | null) => void;
  forceSwapFrom?: 0 | 1; // single-source mode: always swap from this side
  outOfRange?: boolean; // live price outside the configured range → no two-sided deposit possible
  value: string; // USD input, controlled by the parent (so Optimize can fill it)
  optimizeRun?: number; // increments on each Optimize click → replays the fill highlight
  onAmt: (v: string) => void;
  maxUsd?: number; // override (single-source: capped by the source's idle)
}) {
  const slot0 = usePoolSlot0(poolId, chainId);
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);

  // One-shot highlight when Optimize fills this card. `false → rAF(true)` restarts the CSS
  // animation on repeat clicks; only flash cards Optimize actually filled (value > 0).
  const [flash, setFlash] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!(Number(value) > 0)) return;
    setFlash(false);
    const raf = requestAnimationFrame(() => setFlash(true));
    const t = setTimeout(() => setFlash(false), 1200);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [optimizeRun]); // eslint-disable-line react-hooks/exhaustive-deps

  // Advanced overrides (hidden by default). Reset with the row on source switch (key remount).
  const [showAdv, setShowAdv] = useState(false);
  const [slippageBps, setSlippageBps] = useState(50);
  const [manualSwap, setManualSwap] = useState(false);
  const [swapDir, setSwapDir] = useState<0 | 1>(0); // 0 = token0→token1, 1 = token1→token0
  const [swapAmtStr, setSwapAmtStr] = useState("");

  // Manual pre-swap is only meaningful in auto mode; single-source already pins the swap via forceSwapFrom.
  const canManualSwap = forceSwapFrom === undefined;
  const swapOverride: AllocSwapOverride | undefined = useMemo(() => {
    if (!manualSwap || !canManualSwap) return undefined;
    const amt = Number(swapAmtStr) || 0;
    if (amt <= 0) return undefined;
    const zeroForOne = swapDir === 0;
    return { zeroForOne, swapAmountIn: parseUnits(String(amt), zeroForOne ? t0.decimals : t1.decimals) };
  }, [manualSwap, canManualSwap, swapAmtStr, swapDir, t0.decimals, t1.decimals]);

  const usd = Number(value) || 0;
  const built = useMemo(
    () =>
      buildAllocLeg({
        key: pc.key,
        tickLower: pc.tickLower,
        tickUpper: pc.tickUpper,
        sqrtPriceX96: slot0.sqrtPriceX96 ?? 0n,
        usd,
        dec0: t0.decimals,
        dec1: t1.decimals,
        sym0: t0.symbol,
        sym1: t1.symbol,
        idle0,
        idle1,
        slippageBps,
        forceSwapFrom,
        swapOverride,
      }),
    [usd, idle0, idle1, slot0.sqrtPriceX96, forceSwapFrom, slippageBps, swapOverride], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    onChange(
      built && !outOfRange
        ? {
            leg: built.leg,
            deployUsd: usd,
            swapUsd: built.swapUsd,
            topup,
            c0: pc.key.currency0,
            c1: pc.key.currency1,
            used0: built.used0,
            used1: built.used1,
          }
        : null,
    );
  }, [built, usd, topup, outOfRange]); // eslint-disable-line react-hooks/exhaustive-deps

  const maxUsd = maxUsdOverride ?? stableToUsd(idle0, t0.decimals) + stableToUsd(idle1, t1.decimals);
  const included = usd > 0;

  return (
    <div className={`rounded-[14px] border bg-s1 p-4 transition ${included ? "border-accent-line" : "border-line"} ${flash ? "optimize-flash" : ""}`}>
      <div className="flex flex-wrap items-center gap-3.5">
        <TokenGlyphStack
          tokens={[
            { address: pc.key.currency0, symbol: t0.symbol },
            { address: pc.key.currency1, symbol: t1.symbol },
          ]}
          chainId={chainId}
          size={26}
        />
        <div className="flex-1">
          <div className="font-display text-[14.5px] font-semibold">
            {t0.symbol}/{t1.symbol} <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
          </div>
          <div className={`mt-0.5 text-[11.5px] font-semibold ${topup ? "text-accent" : "text-tx3"}`}>
            {topup ? `Top up · #${shortAddr(poolId, 5, 4)}` : "Open new position"}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className={`flex items-center gap-1.5 rounded-[10px] border border-line2 bg-bg px-3 py-2 ${outOfRange ? "opacity-45" : ""}`}>
            <span className="num text-[14px] text-tx3">$</span>
            <input
              className="num w-24 bg-transparent text-right text-[14px] outline-none placeholder:text-tx3 disabled:cursor-not-allowed"
              placeholder="0.00"
              value={outOfRange ? "" : value}
              disabled={outOfRange}
              onChange={(e) => onAmt(e.target.value)}
            />
          </div>
          <button
            className="btn px-2.5 py-2 text-[11px] disabled:cursor-not-allowed disabled:opacity-45"
            disabled={outOfRange}
            onClick={() => onAmt(String(Math.floor(maxUsd * 100) / 100))}
          >
            MAX
          </button>
        </div>
      </div>

      {outOfRange && (
        <div className="mt-3 rounded-[10px] border border-[rgba(255,199,107,.28)] bg-[rgba(255,199,107,.1)] px-3 py-2 text-[11.5px] font-semibold text-warn">
          ⚠ Price is outside this pool&apos;s configured range — a two-sided deposit isn&apos;t possible. Recreate
          the pool with a decimal-aware range.
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <span className="text-[11px] text-tx3">You deploy</span>
        <span className={`num text-[12.5px] ${included ? "text-tx" : "text-tx3"}`}>
          {built
            ? `${fmtAmount(built.lp0, t0.decimals, 2)} ${t0.symbol} + ${fmtAmount(built.lp1, t1.decimals, 2)} ${t1.symbol}`
            : "—"}
        </span>
        <div className="flex-1" />
        {built && built.swapUsd > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-[8px] border border-[rgba(255,199,107,.28)] bg-[rgba(255,199,107,.1)] px-2.5 py-1 text-[11.5px] font-semibold text-warn">
            ⇄ Swap ~{fmtUsd(built.swapUsd)} → {built.swapShort}
          </span>
        )}
      </div>

      {/* Advanced overrides — collapsed by default; hidden when the pool is out of range. */}
      {!outOfRange && (
      <div className="mt-3 border-t border-line pt-2.5">
        <button
          type="button"
          onClick={() => setShowAdv((v) => !v)}
          aria-expanded={showAdv}
          className="text-[11px] font-semibold text-tx3 transition hover:text-tx2"
        >
          {showAdv ? "▾" : "▸"} Advanced
        </button>
        {showAdv && (
          <div className="mt-2.5 space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-28 text-[11.5px] text-tx3">Slippage</span>
              <input
                type="number"
                min={0}
                step={1}
                className="num w-20 rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-right text-[12.5px] outline-none"
                value={slippageBps}
                onChange={(e) => setSlippageBps(Math.max(0, Number(e.target.value) || 0))}
              />
              <span className="text-[11.5px] text-tx3">bps</span>
            </div>

            {canManualSwap ? (
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-[11.5px] text-tx2">
                  <input type="checkbox" checked={manualSwap} onChange={(e) => setManualSwap(e.target.checked)} />
                  Manual pre-swap
                </label>
                {manualSwap && (
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <select
                      className="rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-[12px] outline-none"
                      value={swapDir}
                      onChange={(e) => setSwapDir(Number(e.target.value) === 1 ? 1 : 0)}
                    >
                      <option value={0}>
                        {t0.symbol} → {t1.symbol}
                      </option>
                      <option value={1}>
                        {t1.symbol} → {t0.symbol}
                      </option>
                    </select>
                    <input
                      className="num w-28 rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-right text-[12.5px] outline-none placeholder:text-tx3"
                      placeholder={`${swapDir === 0 ? t0.symbol : t1.symbol} in`}
                      value={swapAmtStr}
                      onChange={(e) => setSwapAmtStr(e.target.value)}
                    />
                    {built && built.leg.swapAmountIn > 0n && (
                      <span className="num text-[11px] text-tx3">
                        limit {built.leg.swapPriceLimit === 0n ? "—" : built.leg.swapPriceLimit.toString()}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-tx3">Pre-swap is fixed by the single-source mode.</p>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
}

// Single-source mode: a pool that doesn't contain the chosen source token can't be funded from it.
function DisabledPoolRow({
  pc,
  chainId,
  get,
  sourceSym,
}: {
  pc: PoolConfig;
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  sourceSym: string;
}) {
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);
  return (
    <div className="flex items-center gap-3.5 rounded-[14px] border border-line bg-s1 p-4 opacity-45">
      <TokenGlyphStack
        tokens={[
          { address: pc.key.currency0, symbol: t0.symbol },
          { address: pc.key.currency1, symbol: t1.symbol },
        ]}
        chainId={chainId}
        size={26}
      />
      <div className="flex-1">
        <div className="font-display text-[14.5px] font-semibold">
          {t0.symbol}/{t1.symbol} <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
        </div>
        <div className="mt-0.5 text-[11.5px] text-tx3">doesn&apos;t include {sourceSym}</div>
      </div>
    </div>
  );
}

function PreviewRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx2">{v}</span>
    </div>
  );
}

// Post-tx breakdown: net deployed into positions vs residual returned to idle (decoded from Transfers).
function AllocResult({
  result,
  get,
  onDone,
}: {
  result: { deployed: Flow[]; returned: Flow[] };
  get: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  const line = (f: Flow) => `${fmtAmount(f.value, get(f.token).decimals, 4)} ${get(f.token).symbol}`;
  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2">
        <span className="dot-live" />
        <h2 className="font-display text-[16px] font-semibold">Allocation complete</h2>
      </div>
      <div className="space-y-2 rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Deployed into positions</div>
        {result.deployed.length ? (
          result.deployed.map((f) => <div key={f.token} className="num text-[13.5px] font-semibold text-accent">{line(f)}</div>)
        ) : (
          <div className="text-[12px] text-tx3">—</div>
        )}
        {result.returned.length > 0 && (
          <>
            <div className="mt-2 text-[11px] uppercase tracking-[.06em] text-tx3">Returned to idle</div>
            {result.returned.map((f) => <div key={f.token} className="num text-[12px] text-tx2">{line(f)}</div>)}
          </>
        )}
      </div>
      <button className="btn-accent w-full" onClick={onDone}>
        Back to manager
      </button>
    </div>
  );
}

function Back() {
  return (
    <Link href="/" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}
