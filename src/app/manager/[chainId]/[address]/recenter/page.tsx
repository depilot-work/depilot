"use client";

import { use, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Address } from "viem";
import { BackLink } from "@/components/BackLink";
import { ManagerNav } from "@/components/ManagerNav";
import { Notice } from "@/components/ui/Notice";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useProduct } from "@/hooks/useProduct";
import { useRecenter } from "@/hooks/useRecenter";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { planRecenter } from "@/lib/planner/recenter";
import { tickFromSqrtPriceX96, shortAddr, fmtAmount } from "@/lib/format";
import type { PositionView } from "@/lib/types";

export default function RecenterPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const router = useRouter();
  const preselect = useSearchParams().get("salt");

  const { product } = useProduct(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const currencies = useMemo(
    () => (positions ?? []).flatMap((p) => [p.key.currency0, p.key.currency1]),
    [positions],
  );
  const { get } = useTokenMetas(currencies, chainId);
  const { recenter, isPending, isConfirming, isConfirmed, hash, error } = useRecenter(manager, chainId);

  const [salt, setSalt] = useState<string>(preselect ?? "");
  const selected = (positions ?? []).find((p) => p.salt === salt);

  const [lower, setLower] = useState<string>("");
  const [upper, setUpper] = useState<string>("");
  const nl = Number.parseInt(lower, 10);
  const nu = Number.parseInt(upper, 10);
  const rangeValid = Number.isFinite(nl) && Number.isFinite(nu) && nl < nu;

  useOnConfirmed(isConfirmed, () => router.push(base));

  const preview = useMemo(() => {
    if (!selected || !rangeValid) return undefined;
    return planRecenter(selected, nl, nu);
  }, [selected, nl, nu, rangeValid]);

  function submit() {
    if (!preview) return;
    recenter(preview);
  }

  const busy = isPending || isConfirming;

  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} />
      <h1 className="text-lg font-semibold">Recenter position</h1>

      {product && product !== "volatile" ? (
        <Notice tone="warn">Recenter is a Volatile-manager action; this is a Stable manager.</Notice>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-muted">Position</h2>
            {positions?.length ? (
              <select
                className="w-full rounded-md border border-border bg-panel-2 p-2 text-sm num"
                value={salt}
                onChange={(e) => {
                  setSalt(e.target.value);
                  const p = positions.find((x) => x.salt === e.target.value);
                  if (p) {
                    setLower(String(p.tickLower));
                    setUpper(String(p.tickUpper));
                  }
                }}
              >
                <option value="">Select a position…</option>
                {positions.map((p) => (
                  <option key={p.salt} value={p.salt}>
                    {label(p, get)}
                  </option>
                ))}
              </select>
            ) : (
              <Notice>No open positions.</Notice>
            )}
          </section>

          {selected && (
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-muted">New range (ticks)</h2>
              <div className="flex items-center gap-3">
                <TickField label="lower" value={lower} onChange={setLower} />
                <TickField label="upper" value={upper} onChange={setUpper} />
                <span className="text-xs text-muted">live tick {tickFromSqrtPriceX96(selected.sqrtPriceX96)}</span>
              </div>
              {!rangeValid && <p className="text-xs text-danger">Enter ticks with lower &lt; upper.</p>}

              <div className="panel space-y-2 p-4 text-sm">
                <div className="text-muted">
                  Current: <span className="num text-fg">{selected.tickLower}…{selected.tickUpper}</span>
                </div>
                {preview && (
                  <div className="text-muted">
                    min liquidity re-added: <span className="num text-fg">{preview.minLiquidity.toString()}</span>
                  </div>
                )}
                <button className="btn btn-accent" disabled={!preview || busy} onClick={submit}>
                  {isPending ? "Confirm in wallet…" : isConfirming ? "Recentering…" : "Recenter"}
                </button>
                {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
                {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function label(p: PositionView, get: (a: Address) => { symbol: string; decimals: number }): string {
  const t0 = get(p.key.currency0);
  const t1 = get(p.key.currency1);
  return `${t0.symbol}/${t1.symbol} · ${p.tickLower}…${p.tickUpper} · ${fmtAmount(p.liquidity, 0, 0)} L · ${shortAddr(p.salt, 6, 4)}`;
}

function TickField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1 text-xs text-muted">
      {label}
      <input
        inputMode="numeric"
        className="w-24 rounded-md border border-border bg-panel-2 p-1.5 num"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
