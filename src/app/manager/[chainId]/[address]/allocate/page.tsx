"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseUnits, type Address, type Hex } from "viem";
import { useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { useAllocate } from "@/hooks/useAllocate";
import { ManagerNav } from "@/components/ManagerNav";
import { useMode } from "@/mode/ModeProvider";
import { poolIdOf, planAllocLeg, swapPriceLimit, type AllocLeg } from "@/lib/planner/allocate";
import { shortAddr } from "@/lib/format";

export default function AllocatePage({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const useChain = useChainId();
  const { mode } = useMode();
  const advanced = mode === "advanced";

  const { data: info } = useManagerInfo(manager, chainId);
  const pools = info?.pools ?? [];

  const [poolIdx, setPoolIdx] = useState(0);
  const pool = pools[poolIdx];
  const poolId: Hex | undefined = useMemo(() => (pool ? poolIdOf(pool.key) : undefined), [pool]);

  const currencies = useMemo(
    () => (pool ? [pool.key.currency0, pool.key.currency1] : []),
    [pool],
  );
  const { get: meta } = useTokenMetas(currencies, chainId);
  const slot0 = usePoolSlot0(poolId, chainId);

  const [amt0, setAmt0] = useState("");
  const [amt1, setAmt1] = useState("");
  const [slippageBps, setSlippageBps] = useState(50);

  // Advanced overrides.
  const [useAllocateFrom, setUseAllocateFrom] = useState(false);
  const [fromStable, setFromStable] = useState<Address | undefined>();
  const [fromAmount, setFromAmount] = useState("");
  const [rawMinLiq, setRawMinLiq] = useState("");

  // Advanced pre-swap: convert one side before adding (single-asset entry). swapAmountIn is
  // denominated in the input token (currency0 when zeroForOne, else currency1).
  const [zeroForOne, setZeroForOne] = useState(true);
  const [swapInStr, setSwapInStr] = useState("");
  const [rawPriceLimit, setRawPriceLimit] = useState("");

  // Batch: the on-chain allocate(AllocLeg[]) takes many legs in one tx. Queue legs across pools here.
  const [batch, setBatch] = useState<{ leg: AllocLeg; label: string }[]>([]);

  const { allocate, allocateFrom, hash, isPending, isConfirming, isConfirmed, error } = useAllocate(manager, chainId);

  useEffect(() => {
    if (isConfirmed) router.push(base);
  }, [isConfirmed, base, router]);

  if (!isChainDeployed(chainId)) {
    return <div className="panel p-6 text-warn">StableLP is not deployed on this chain.</div>;
  }

  const t0 = pool ? meta(pool.key.currency0) : undefined;
  const t1 = pool ? meta(pool.key.currency1) : undefined;

  const parsed0 = safeParse(amt0, t0?.decimals);
  const parsed1 = safeParse(amt1, t1?.decimals);

  // Build the leg: planner sizes minLiquidity from slot0 price; raw override wins in Advanced.
  let leg: AllocLeg | undefined;
  let estLiquidity: bigint | undefined;
  if (pool && poolId && parsed0 !== undefined && parsed1 !== undefined) {
    if (slot0.sqrtPriceX96) {
      const planned = planAllocLeg({
        key: pool.key,
        tickLower: pool.tickLower,
        tickUpper: pool.tickUpper,
        sqrtPriceX96: slot0.sqrtPriceX96,
        amount0Desired: parsed0,
        amount1Desired: parsed1,
        slippageBps,
      });
      estLiquidity = planned.minLiquidity;
      leg = planned;
    } else if (advanced && rawMinLiq) {
      // No price source — Advanced may supply minLiquidity directly.
      leg = {
        poolId,
        zeroForOne: false,
        swapAmountIn: 0n,
        swapPriceLimit: 0n,
        amount0Desired: parsed0,
        amount1Desired: parsed1,
        minLiquidity: BigInt(rawMinLiq),
      };
    }
  }
  if (leg && advanced && rawMinLiq) leg = { ...leg, minLiquidity: BigInt(rawMinLiq) };

  // Merge an Advanced pre-swap into the leg: swapAmountIn is parsed in the input token's decimals;
  // the price guard auto-derives from the live price + slippage (raw override when no StateView).
  const inputDecimals = zeroForOne ? t0?.decimals : t1?.decimals;
  const swapIn = advanced ? safeParse(swapInStr, inputDecimals) : undefined;
  if (leg && advanced && swapIn !== undefined && swapIn > 0n) {
    const limit = slot0.sqrtPriceX96
      ? swapPriceLimit(slot0.sqrtPriceX96, zeroForOne, slippageBps)
      : rawPriceLimit
        ? BigInt(rawPriceLimit)
        : 0n;
    leg = { ...leg, zeroForOne, swapAmountIn: swapIn, swapPriceLimit: limit };
  }

  const fromAmtParsed = useAllocateFrom && fromStable ? safeParse(fromAmount, meta(fromStable).decimals) : undefined;

  // Legs to submit: the queued batch, plus the current in-progress leg if one is configured.
  const legs: AllocLeg[] = [...batch.map((b) => b.leg), ...(leg ? [leg] : [])];
  const submittable =
    legs.length > 0 &&
    !isPending &&
    !isConfirming &&
    (!useAllocateFrom || (!!fromStable && fromAmtParsed !== undefined && fromAmtParsed > 0n));

  function addLeg() {
    if (!leg || !t0 || !t1) return;
    const label = `${t0.symbol}/${t1.symbol} ${pool!.key.fee / 10000}%`;
    setBatch((b) => [...b, { leg, label }]);
    // Clear the per-pool inputs so the next leg starts fresh.
    setAmt0("");
    setAmt1("");
    setSwapInStr("");
    setRawMinLiq("");
  }

  function submit() {
    if (legs.length === 0) return;
    if (useAllocateFrom && fromStable && fromAmtParsed !== undefined) {
      allocateFrom(fromStable, fromAmtParsed, legs);
    } else {
      allocate(legs);
    }
  }

  return (
    <div className="space-y-5">
      <Link href="/" className="text-xs text-muted hover:text-fg">
        ← all managers
      </Link>
      <ManagerNav base={base} />
      <h1 className="text-lg font-semibold">Allocate</h1>

      {pools.length === 0 ? (
        <div className="panel p-6 text-muted">No configured pools.</div>
      ) : (
        <div className="panel space-y-4 p-4">
          {/* Pool picker */}
          <div>
            <label className="mb-1 block text-xs text-muted">Pool</label>
            <select className="btn w-full" value={poolIdx} onChange={(e) => setPoolIdx(Number(e.target.value))}>
              {pools.map((p, i) => (
                <option key={i} value={i}>
                  {meta(p.key.currency0).symbol}/{meta(p.key.currency1).symbol} · {p.key.fee / 10000}% · ticks{" "}
                  {p.tickLower}…{p.tickUpper}
                </option>
              ))}
            </select>
          </div>

          {/* Desired amounts */}
          <div className="grid grid-cols-2 gap-2">
            <AmtInput label={`amount0 (${t0?.symbol ?? "?"})`} value={amt0} onChange={setAmt0} />
            <AmtInput label={`amount1 (${t1?.symbol ?? "?"})`} value={amt1} onChange={setAmt1} />
          </div>

          <div className="flex items-center gap-2 text-xs text-muted">
            <label>slippage</label>
            <input
              className="w-20 rounded-md border border-border bg-panel-2 p-1 num"
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
            />
            <span>bps</span>
          </div>

          {/* Price / minLiquidity status */}
          {!slot0.hasSource && (
            <p className="text-xs text-warn">
              No StateView configured for this chain — slippage can&apos;t be auto-computed.{" "}
              {advanced ? "Enter minLiquidity manually below." : "Switch to Advanced to set minLiquidity."}
            </p>
          )}
          {slot0.sqrtPriceX96 && estLiquidity !== undefined && (
            <p className="num text-xs text-muted">
              minLiquidity (floor): <span className="text-fg">{estLiquidity.toString()}</span>
            </p>
          )}

          {/* Advanced */}
          {advanced && (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="text-xs font-semibold text-muted">Advanced</div>
              {!slot0.sqrtPriceX96 && (
                <AmtInput label="minLiquidity (raw)" value={rawMinLiq} onChange={setRawMinLiq} />
              )}

              {/* Pre-swap: convert one side before the add (single-asset entry). */}
              <div className="space-y-2 rounded-md border border-border bg-panel-2 p-2">
                <div className="text-xs text-muted">Pre-swap (optional — fund both sides from one asset)</div>
                <div className="grid grid-cols-2 gap-2">
                  <select className="btn" value={zeroForOne ? "0to1" : "1to0"} onChange={(e) => setZeroForOne(e.target.value === "0to1")}>
                    <option value="0to1">swap {t0?.symbol ?? "token0"} → {t1?.symbol ?? "token1"}</option>
                    <option value="1to0">swap {t1?.symbol ?? "token1"} → {t0?.symbol ?? "token0"}</option>
                  </select>
                  <AmtInput
                    label={`swapAmountIn (${(zeroForOne ? t0?.symbol : t1?.symbol) ?? "?"})`}
                    value={swapInStr}
                    onChange={setSwapInStr}
                  />
                </div>
                {swapInStr &&
                  (slot0.sqrtPriceX96 ? (
                    <p className="num text-xs text-muted">
                      swapPriceLimit (auto, {slippageBps} bps):{" "}
                      <span className="text-fg">{swapPriceLimit(slot0.sqrtPriceX96, zeroForOne, slippageBps).toString()}</span>
                    </p>
                  ) : (
                    <AmtInput label="swapPriceLimit (raw sqrtPriceX96)" value={rawPriceLimit} onChange={setRawPriceLimit} />
                  ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-muted">
                <input type="checkbox" checked={useAllocateFrom} onChange={(e) => setUseAllocateFrom(e.target.checked)} />
                use allocateFrom (draw a specific just-deposited stable)
              </label>
              {useAllocateFrom && (
                <div className="grid grid-cols-2 gap-2">
                  <select
                    className="btn"
                    value={fromStable ?? ""}
                    onChange={(e) => setFromStable(e.target.value as Address)}
                  >
                    <option value="">stable…</option>
                    {info?.managedStables.map((c) => (
                      <option key={c} value={c}>
                        {meta(c).symbol} ({shortAddr(c)})
                      </option>
                    ))}
                  </select>
                  <AmtInput label="amount" value={fromAmount} onChange={setFromAmount} />
                </div>
              )}
              {leg && (
                <pre className="overflow-x-auto rounded-md border border-border bg-panel-2 p-2 text-xs text-muted">
                  {JSON.stringify(leg, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}
                </pre>
              )}
            </div>
          )}

          {/* Batch: queue multiple legs (across pools) into one allocate() tx. */}
          {batch.length > 0 && (
            <div className="space-y-1 border-t border-border pt-3">
              <div className="text-xs font-semibold text-muted">Batch ({batch.length} legs)</div>
              {batch.map((b, i) => (
                <div key={i} className="flex items-center justify-between rounded-md bg-panel-2 px-3 py-2 text-sm">
                  <span>
                    {b.label}
                    {b.leg.swapAmountIn > 0n && <span className="ml-2 text-xs text-muted">+ pre-swap</span>}
                  </span>
                  <button className="btn text-danger" onClick={() => setBatch((x) => x.filter((_, idx) => idx !== i))}>
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <button className="btn flex-1" disabled={!leg || isPending || isConfirming} onClick={addLeg} title="Queue this leg and configure another pool">
              + Add leg
            </button>
            <button className="btn btn-accent flex-1" disabled={!submittable} onClick={submit}>
              {isPending
                ? "Confirm in wallet…"
                : isConfirming
                  ? "Allocating…"
                  : `Allocate${legs.length > 1 ? ` (${legs.length})` : ""}`}
            </button>
          </div>
          {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
          {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
        </div>
      )}
    </div>
  );
}

function safeParse(v: string, decimals?: number): bigint | undefined {
  if (!v || decimals === undefined) return undefined;
  try {
    return parseUnits(v, decimals);
  } catch {
    return undefined;
  }
}

function AmtInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-muted">{label}</label>
      <input
        className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
        placeholder="0.0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
