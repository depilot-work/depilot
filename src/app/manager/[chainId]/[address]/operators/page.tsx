"use client";

import { useState } from "react";
import Link from "next/link";
import { isAddress, type Address } from "viem";
import { useAccount } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useOperators } from "@/hooks/useOperators";
import { useMode } from "@/mode/ModeProvider";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { CopyButton } from "@/components/CopyButton";
import { Notice } from "@/components/ui/Notice";
import { shortAddr } from "@/lib/format";
import { friendlyError } from "@/lib/errors";

export default function OperatorsPage({ params }: { params: { chainId: string; address: string } }) {
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address } = useAccount();
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const toast = useToast();

  const { data: info } = useManagerInfo(manager, chainId);
  const { operators, isLoading, setOperator, isPending, isConfirming, error } = useOperators(manager, chainId);

  const [newOp, setNewOp] = useState("");
  const isOwner = !!address && !!info && address.toLowerCase() === info.owner.toLowerCase();
  const busy = isPending || isConfirming;

  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <Back />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Operators</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Addresses allowed to manage liquidity (allocate / reinvest / collect) on your behalf. They can&apos;t
            withdraw funds. Owner-only to change.
          </p>
        </div>
      </div>

      {!isOwner && info && (
        <Notice tone="warn">Connected wallet isn&apos;t the owner ({shortAddr(info.owner)}); changes will revert.</Notice>
      )}

      <div className="card divide-y divide-line">
        {isLoading ? (
          <div className="p-4 text-[13px] text-tx3">Loading…</div>
        ) : operators.length === 0 ? (
          <div className="p-4 text-[13px] text-tx3">No operators yet.</div>
        ) : (
          operators.map((op) => (
            <div key={op} className="group flex items-center gap-3 p-4">
              <span className="dot-live" />
              <span className="num text-[13px] text-tx">{advanced ? op : shortAddr(op, 8, 6)}</span>
              <CopyButton value={op} />
              <span className="pill">Operator</span>
              <button
                className="ml-auto text-[13px] font-semibold text-tx3 transition hover:text-danger disabled:opacity-50"
                disabled={busy || !isOwner}
                onClick={() => {
                  setOperator(op, false);
                  toast("Revoking operator…");
                }}
              >
                Revoke
              </button>
            </div>
          ))
        )}
      </div>

      <div className="card space-y-2.5 p-4">
        <label className="text-[12.5px] font-semibold text-tx2">Add operator</label>
        <div className="flex gap-2">
          <input
            className="num flex-1 rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
            placeholder="0x…"
            value={newOp}
            onChange={(e) => setNewOp(e.target.value)}
          />
          <button
            className="btn-accent"
            disabled={busy || !isOwner || !isAddress(newOp)}
            onClick={() => {
              setOperator(newOp as Address, true);
              toast("Adding operator…");
              setNewOp("");
            }}
          >
            {busy ? "…" : "Add"}
          </button>
        </div>
        {newOp && !isAddress(newOp) && <p className="text-[12px] text-danger">Invalid address.</p>}
      </div>

      {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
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
