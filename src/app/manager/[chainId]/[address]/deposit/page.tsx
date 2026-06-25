"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatUnits, parseUnits, type Address } from "viem";
import { useAccount } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useManagedBalances } from "@/hooks/useManagedBalances";
import { useDeposit } from "@/hooks/useDeposit";
import { ManagerNav } from "@/components/ManagerNav";
import { fmtAmount } from "@/lib/format";

export default function DepositPage({ params }: { params: { chainId: string; address: string } }) {
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address: owner } = useAccount();

  const { data: info } = useManagerInfo(manager, chainId);
  const stables = info?.managedStables;
  const { get: meta } = useTokenMetas(stables, chainId);
  const { get: balanceOf, isLoading: balLoading, refetch } = useManagedBalances(owner, stables, chainId);
  const { deposit, hash, isPending, isConfirming, isConfirmed, error, reset } = useDeposit(manager, chainId);

  const [selected, setSelected] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");

  // Default the token picker to the first managed stable.
  useEffect(() => {
    if (!selected && stables && stables.length) setSelected(stables[0]);
  }, [stables, selected]);

  // Clear + refresh balances after a confirmed deposit.
  useEffect(() => {
    if (isConfirmed) {
      setAmount("");
      refetch();
      reset();
    }
  }, [isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isChainDeployed(chainId)) {
    return <div className="panel p-6 text-warn">StableLP is not deployed on this chain.</div>;
  }

  const m = selected ? meta(selected) : undefined;
  const bal = selected ? balanceOf(selected) : 0n;
  let parsed = 0n;
  let parseError = false;
  if (amount && m) {
    try {
      parsed = parseUnits(amount, m.decimals);
    } catch {
      parseError = true;
    }
  }
  const overBalance = parsed > bal;
  const canSubmit = !!owner && !!selected && parsed > 0n && !parseError && !overBalance && !isPending && !isConfirming;

  return (
    <div className="space-y-5">
      <Link href="/" className="text-xs text-muted hover:text-fg">
        ← all managers
      </Link>
      <ManagerNav base={base} />

      <h1 className="text-lg font-semibold">Deposit</h1>
      <p className="text-sm text-muted">
        Funds the manager directly (plain transfer — no approval). Deposited stables sit idle until allocated.
      </p>

      {!owner && <div className="panel p-6 text-muted">Connect a wallet to deposit.</div>}

      {owner && !stables?.length && <div className="panel p-6 text-muted">No managed stables on this manager.</div>}

      {owner && stables?.length ? (
        <div className="panel space-y-4 p-4">
          <div>
            <label className="mb-1 block text-xs text-muted">Token</label>
            <div className="flex flex-wrap gap-2">
              {stables.map((c) => {
                const tm = meta(c);
                const active = selected?.toLowerCase() === c.toLowerCase();
                return (
                  <button
                    key={c}
                    className={`btn ${active ? "btn-accent" : ""}`}
                    onClick={() => setSelected(c)}
                  >
                    {tm.symbol}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs text-muted">
              <label>Amount</label>
              <span className="num">
                balance:{" "}
                {balLoading ? "…" : m ? `${fmtAmount(bal, m.decimals, 4)} ${m.symbol}` : "—"}
                {m && bal > 0n && (
                  <button
                    className="ml-2 text-accent hover:underline"
                    onClick={() => setAmount(formatUnits(bal, m.decimals))}
                  >
                    max
                  </button>
                )}
              </span>
            </div>
            <input
              className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
              placeholder="0.0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            {parseError && <p className="mt-1 text-xs text-danger">Invalid amount.</p>}
            {overBalance && <p className="mt-1 text-xs text-danger">Exceeds wallet balance.</p>}
          </div>

          <button
            className="btn btn-accent w-full"
            disabled={!canSubmit}
            onClick={() => selected && deposit(selected, parsed)}
          >
            {isPending ? "Confirm in wallet…" : isConfirming ? "Depositing…" : "Deposit"}
          </button>

          {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
          {isConfirmed && <div className="text-xs text-up">Deposit confirmed.</div>}
          {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
        </div>
      ) : null}
    </div>
  );
}
