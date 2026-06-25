"use client";

import { useState } from "react";
import Link from "next/link";
import { isAddress, type Address } from "viem";
import { useAccount } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useOperators } from "@/hooks/useOperators";
import { ManagerNav } from "@/components/ManagerNav";
import { shortAddr } from "@/lib/format";

export default function OperatorsPage({ params }: { params: { chainId: string; address: string } }) {
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address } = useAccount();

  const { data: info } = useManagerInfo(manager, chainId);
  const { operators, isLoading, setOperator, isPending, isConfirming, error } = useOperators(manager, chainId);

  const [newOp, setNewOp] = useState("");
  const isOwner = !!address && !!info && address.toLowerCase() === info.owner.toLowerCase();
  const busy = isPending || isConfirming;

  if (!isChainDeployed(chainId)) {
    return <div className="panel p-6 text-warn">StableLP is not deployed on this chain.</div>;
  }

  return (
    <div className="space-y-5">
      <Link href="/" className="text-xs text-muted hover:text-fg">
        ← all managers
      </Link>
      <ManagerNav base={base} />
      <h1 className="text-lg font-semibold">Operators</h1>
      <p className="text-sm text-muted">
        Operators can run allocate / reinvest / claimFees (the bot ops) but cannot withdraw or move
        capital out. Owner-only to change. Ownership transfer auto-clears all operators.
      </p>

      {!isOwner && info && (
        <div className="panel p-4 text-xs text-warn">
          Connected wallet is not the owner ({shortAddr(info.owner)}). Changes will revert.
        </div>
      )}

      <section className="panel divide-y divide-border">
        {isLoading ? (
          <div className="p-4 text-muted">loading…</div>
        ) : operators.length === 0 ? (
          <div className="p-4 text-muted">No active operators.</div>
        ) : (
          operators.map((op) => (
            <div key={op} className="flex items-center justify-between p-3">
              <span className="num text-sm text-fg">{op}</span>
              <button className="btn text-danger" disabled={busy || !isOwner} onClick={() => setOperator(op, false)}>
                remove
              </button>
            </div>
          ))
        )}
      </section>

      <section className="panel space-y-2 p-4">
        <label className="block text-xs text-muted">Add operator</label>
        <div className="flex gap-2">
          <input
            className="flex-1 rounded-md border border-border bg-panel-2 p-2 num text-sm"
            placeholder="0x…"
            value={newOp}
            onChange={(e) => setNewOp(e.target.value)}
          />
          <button
            className="btn btn-accent"
            disabled={busy || !isOwner || !isAddress(newOp)}
            onClick={() => {
              setOperator(newOp as Address, true);
              setNewOp("");
            }}
          >
            {busy ? "…" : "Add"}
          </button>
        </div>
        {newOp && !isAddress(newOp) && <p className="text-xs text-danger">Invalid address.</p>}
      </section>

      <p className="text-xs text-muted">
        List is derived from OperatorSet logs; it may lag a few seconds after a change.
      </p>
      {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
    </div>
  );
}
