"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useAccount } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useWithdraw } from "@/hooks/useWithdraw";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { Notice } from "@/components/ui/Notice";
import { planWithdraw } from "@/lib/planner/withdraw";
import { fmtAmount, shortAddr } from "@/lib/format";
import { friendlyError } from "@/lib/errors";

type Dest = "wallet" | "manager" | "custom";

export default function WithdrawPage({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address: owner } = useAccount();
  const toast = useToast();
  const search = useSearchParams();

  const { data: info } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const stables = info?.managedStables;

  const currencies = useMemo(() => {
    const set = new Set<string>();
    stables?.forEach((c) => set.add(c.toLowerCase()));
    positions?.forEach((p) => {
      set.add(p.key.currency0.toLowerCase());
      set.add(p.key.currency1.toLowerCase());
    });
    return [...set] as Address[];
  }, [stables, positions]);
  const { get: meta } = useTokenMetas(currencies, chainId);

  const [requested, setRequested] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<Dest>("wallet");
  const [custom, setCustom] = useState("");

  const { withdraw, isPending, isConfirming, isConfirmed, error } = useWithdraw(manager, chainId);

  // Prefill from the Idle-panel shortcut (?stable=&amount=) once on mount.
  useEffect(() => {
    const qsStable = search.get("stable");
    const qsAmount = search.get("amount");
    if (qsStable && isAddress(qsStable)) setRequested(qsStable as Address);
    if (qsAmount) setAmount(qsAmount);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!requested && stables?.length) setRequested(stables[0]);
  }, [stables, requested]);
  useEffect(() => {
    if (isConfirmed) {
      toast("Withdrawal submitted");
      router.push(base);
    }
  }, [isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <Back />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  const recipient: string = dest === "wallet" ? owner ?? "" : dest === "manager" ? manager : custom;
  const recipientValid = isAddress(recipient);
  const m = requested ? meta(requested) : undefined;
  const parsed = amount && m ? safe(() => parseUnits(amount, m.decimals)) : undefined;

  const candidates = (positions ?? []).filter(
    (p) =>
      p.liquidity > 0n &&
      requested &&
      (p.key.currency0.toLowerCase() === requested.toLowerCase() || p.key.currency1.toLowerCase() === requested.toLowerCase()),
  );
  const position = candidates[0];
  // Position principal of the requested stable.
  const sideTotal = position
    ? position.key.currency0.toLowerCase() === requested?.toLowerCase()
      ? position.amount0
      : position.amount1
    : 0n;
  // Idle balance of the requested stable on the manager.
  const idleReq =
    requested && stables
      ? info?.idleBalances[stables.findIndex((s) => s.toLowerCase() === requested.toLowerCase())] ?? 0n
      : 0n;
  // Available = idle (paid first) + position principal (unwound for the remainder).
  const available = idleReq + sideTotal;

  const plan =
    requested && parsed && parsed > 0n && recipientValid
      ? planWithdraw({ idle: idleReq, position, requestedStable: requested, amount: parsed, recipient: recipient as Address })
      : undefined;
  const submittable = !!plan?.params && !isPending && !isConfirming;

  const destLabel = dest === "wallet" ? "my wallet" : dest === "manager" ? "Manager" : shortAddr(recipient || "0x", 6, 4);

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      <div className="mx-auto max-w-[560px] space-y-4">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Withdraw</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Send funds to any address — paid from the idle balance first, then by unwinding positions for any
            remainder.
          </p>
        </div>

        {!owner ? (
          <Notice title="Connect a wallet">Connect a wallet to withdraw.</Notice>
        ) : (
          <div className="card space-y-4 p-5">
            {/* Destination */}
            <div>
              <label className="mb-2 block text-[12.5px] font-semibold text-tx2">Destination</label>
              <div className="flex flex-wrap gap-2">
                <DestCard label="My wallet" sub={shortAddr(owner)} active={dest === "wallet"} onClick={() => setDest("wallet")} />
                <DestCard label="Manager" sub={shortAddr(manager)} active={dest === "manager"} onClick={() => setDest("manager")} />
                <DestCard label="Custom address" sub="0x…" active={dest === "custom"} onClick={() => setDest("custom")} />
              </div>
              {dest === "custom" && (
                <input
                  className="num mt-2 w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
                  placeholder="0x…"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                />
              )}
            </div>

            {/* Resolved recipient strip */}
            <div className={`rounded-[11px] border px-3.5 py-2.5 text-[12.5px] ${recipientValid ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-bg text-tx3"}`}>
              Funds go to <span className="num">{recipientValid ? shortAddr(recipient, 8, 6) : "—"}</span>
            </div>

            {/* Amount + token */}
            <div className="rounded-[12px] border border-line2 bg-bg p-3.5">
              <div className="mb-2 flex items-center justify-between text-[11.5px] text-tx3">
                <span>Amount</span>
                {available > 0n && m && (
                  <span className="num">Available: {fmtAmount(available, m.decimals, 2)} {m.symbol}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  className="num min-w-0 flex-1 bg-transparent text-[22px] outline-none placeholder:text-tx3"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                {m && available > 0n && (
                  <button className="btn px-2.5 py-1.5 text-[11px]" onClick={() => setAmount(formatUnits(available, m.decimals))}>
                    MAX
                  </button>
                )}
                <select className="btn num cursor-pointer py-1.5" value={requested ?? ""} onChange={(e) => setRequested(e.target.value as Address)}>
                  {stables?.map((c) => (
                    <option key={c} value={c}>
                      {meta(c).symbol}
                    </option>
                  ))}
                </select>
              </div>
              {m && available > 0n && (
                <div className="num mt-2 px-1 text-[11px] text-tx3">
                  idle {fmtAmount(idleReq, m.decimals, 2)} · in positions {fmtAmount(sideTotal, m.decimals, 2)}
                </div>
              )}
            </div>

            {requested && idleReq === 0n && candidates.length === 0 && m && (
              <Notice tone="warn">No idle balance or open position holds {m.symbol}.</Notice>
            )}
            {dest === "custom" && custom && !recipientValid && <Notice tone="danger">Enter a valid 0x address.</Notice>}
            {plan?.error && <Notice tone="danger">{plan.error}</Notice>}
            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}

            <button className="btn-accent w-full" disabled={!submittable} onClick={() => plan?.params && withdraw(plan.params)}>
              {isPending ? "Confirm in wallet…" : isConfirming ? "Withdrawing…" : `Withdraw to ${destLabel}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function DestCard({ label, sub, active, onClick }: { label: string; sub: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`flex min-w-[150px] flex-1 items-center gap-2.5 rounded-[12px] border px-3 py-2.5 text-left transition ${
        active ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-tx">{label}</div>
        <div className="num truncate text-[10.5px] text-tx3">{sub}</div>
      </div>
      <span className={`text-[12px] font-bold ${active ? "text-accent" : "text-transparent"}`}>✓</span>
    </button>
  );
}

function Back() {
  return (
    <Link href="/" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
