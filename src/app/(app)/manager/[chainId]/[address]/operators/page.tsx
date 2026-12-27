"use client";

import { useState, use } from "react";
import { BackLink } from "@/components/BackLink";
import { useRouter } from "next/navigation";
import { isAddress, type Address } from "viem";

import { useManagerView } from "@/hooks/useManagerView";
import { useOperators } from "@/hooks/useOperators";
import { useManagerRole } from "@/hooks/useManagerRole";
import { useNftTransfer, DEAD_ADDRESS } from "@/hooks/useNftTransfer";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useMode } from "@/mode/ModeProvider";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { OracleSection } from "@/components/manager/OracleSection";
import { ExecutorPanel } from "@/components/manager/ExecutorPanel";
import { CopyButton } from "@/components/CopyButton";
import { Notice } from "@/components/ui/Notice";
import { shortAddr } from "@/lib/format";
import { TxFeedback } from "@/components/ui/TxFeedback";

export default function OperatorsPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const router = useRouter();
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const toast = useToast();

  const { info, positions, product } = useManagerView(manager, chainId);
  // task_248: everything that changes here is `onlyOwnerNFT`. The list and the oracle's figures are for
  // anyone; the controls show only to the owner, and only once that is known.
  const role = useManagerRole(chainId, manager);
  const isOwner = role.isOwner;
  const { operators, truncated, isLoading, setOperator, hash, isPending, isConfirming, error, reverted, receiptError } =
    useOperators(manager, chainId);
  const burn = useNftTransfer(manager, chainId);
  const xfer = useNftTransfer(manager, chainId);

  const [newOp, setNewOp] = useState("");
  const [burnConfirm, setBurnConfirm] = useState("");
  const [newOwner, setNewOwner] = useState("");
  const [ack, setAck] = useState(false);
  const busy = isPending || isConfirming;
  const burnBusy = burn.isPending || burn.isConfirming;
  const xferBusy = xfer.isPending || xfer.isConfirming;

  // Burn is only safe when nothing is left behind: no idle balance and no open positions.
  const idleEmpty = !!info && info.idleBalances.every((b) => b === 0n);
  const noPositions = (positions ?? []).every((p) => p.liquidity === 0n);
  const emptyKnown = !!info && positions !== undefined; // both reads settled
  const canBurn = isOwner && emptyKnown && idleEmpty && noPositions && !burnBusy;

  // Transfer validation: a real, distinct address (not self / the manager / a dead-or-zero address).
  const recipient = newOwner.trim();
  const recipientLc = recipient.toLowerCase();
  const isSelf = !!info && recipientLc === info.owner.toLowerCase();
  const isManager = recipientLc === manager.toLowerCase();
  const isDeadOrZero =
    recipientLc === DEAD_ADDRESS.toLowerCase() || recipientLc === "0x0000000000000000000000000000000000000000";
  const recipientValid = isAddress(recipient) && !isSelf && !isManager && !isDeadOrZero;
  const canTransfer = isOwner && recipientValid && ack && !xferBusy;

  // Ownership is gone once a burn or transfer confirms — return to the managers list.
  useOnConfirmed(burn.isConfirmed, () => {
    toast("Manager burned");
    router.push("/app");
  });
  useOnConfirmed(xfer.isConfirmed, () => {
    toast("Manager transferred");
    router.push("/app");
  });

  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} chainId={chainId} manager={manager} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Operators</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Addresses allowed to manage liquidity (allocate / reinvest / collect) on your behalf. They can&apos;t
            withdraw funds. Owner-only to change.
          </p>
        </div>
      </div>

      {!role.loading && !isOwner && info && (
        <Notice>Only the owner ({shortAddr(info.owner)}) can add or revoke operators, wire the oracle, transfer or burn this manager.</Notice>
      )}

      {truncated && (
        // The list is folded last-write-wins from OperatorSet logs, and the scanner skips a span it
        // cannot read rather than failing. A skipped revocation therefore shows an operator that is no
        // longer authorized — on the very screen where someone decides whether to revoke one.
        <Notice tone="warn">
          Couldn&apos;t read the full log history, so this list may be incomplete — an operator shown here
          might already have been revoked. Reload in a moment before acting on it.
        </Notice>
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
              {isOwner && (
                <button
                  className="ml-auto text-[13px] font-semibold text-tx3 transition hover:text-danger disabled:opacity-50"
                  disabled={busy}
                  onClick={() => {
                    setOperator(op, false);
                    toast("Revoking operator…");
                  }}
                >
                  Revoke
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {isOwner && (
        <div className="card space-y-2.5 p-4">
          <label className="text-[12.5px] font-semibold text-tx2">Add operator</label>
          {/* R-14 from the 2026-09-04 audit: the two ways to "give someone access" are not comparable.
              setOperator is bounded by the contract; an NFT approval is not, and reads as harmless. */}
          <p className="text-[12.5px] text-tx2">
            An operator can rebalance this manager and can never withdraw from it — the contract enforces
            that. An <strong>NFT approval</strong> is a different thing entirely: approving this manager&apos;s
            token (<span className="num">setApprovalForAll</span> on the collection) lets that address take
            the NFT, and with it the funds. Grant operators here; never approve the token to a bot.
          </p>
          <div className="flex gap-2">
            <input
              className="num flex-1 rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
              placeholder="0x…"
              value={newOp}
              onChange={(e) => setNewOp(e.target.value)}
            />
            <button
              className="btn-accent"
              disabled={busy || !isAddress(newOp)}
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
      )}

      <TxFeedback status={{ error, reverted, receiptError, hash }} what="the operator change" chainId={chainId} />

      {/* task_273: the Depilot relayer as this manager's operator, run on a strategy, paid from prepaid credit. */}
      <ExecutorPanel
        chainId={chainId}
        manager={manager}
        isOwner={isOwner}
        product={product}
        operators={operators}
        setOperator={(op, allowed) => {
          setOperator(op, allowed);
          toast(allowed ? "Adding operator…" : "Revoking operator…");
        }}
        operatorBusy={busy}
      />

      {/* Both products, not only Volatile. Since task_053 the oracle gates operator *adds* as well as
          swaps, so a Stable manager without one has a dead operator too — and this card was the only
          place to set it, which left a Stable owner with no way at all. */}
      <OracleSection manager={manager} chainId={chainId} isOwner={role.loading ? undefined : isOwner} />

      {advanced && isOwner && (
        <div className="card space-y-4 border border-danger p-4">
          <h2 className="font-display text-[15px] font-semibold text-danger">Danger zone</h2>

          {/* Transfer ownership — hand the NFT (and all funds/positions) to another address. */}
          <div className="space-y-2.5">
            <div>
              <h3 className="text-[13.5px] font-semibold text-tx">Transfer ownership</h3>
              <p className="mt-1 text-[12.5px] text-tx2">
                Hands over the Manager NFT — and with it every stablecoin, open position and all control — to
                another address. Operators are cleared. Irreversible; make sure the address is correct and you
                control it.
              </p>
            </div>
            <div className="space-y-2.5">
              <input
                className="num w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
                placeholder="New owner address 0x…"
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
              />
              {recipient && !isAddress(recipient) && <p className="text-[12px] text-danger">Invalid address.</p>}
              {isAddress(recipient) && isSelf && <p className="text-[12px] text-danger">That’s already the owner.</p>}
              {isAddress(recipient) && isManager && <p className="text-[12px] text-danger">Can’t send to the manager itself.</p>}
              {isAddress(recipient) && isDeadOrZero && <p className="text-[12px] text-danger">Use Burn below to retire the manager.</p>}
              <label className="flex items-start gap-2 text-[12px] text-tx2">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-danger" />
                I understand this transfers all funds and control to this address.
              </label>
              <button
                className="rounded-[11px] border border-danger px-4 py-2.5 text-[13px] font-semibold text-danger transition hover:bg-danger hover:text-white disabled:opacity-50"
                disabled={!canTransfer}
                onClick={() => {
                  xfer.transfer(info!.owner, recipient as Address);
                  toast("Transferring manager…");
                }}
              >
                {xferBusy ? "Transferring…" : "Transfer manager"}
              </button>
              <TxFeedback status={xfer} what="the transfer" chainId={chainId} />
            </div>
          </div>

          <div className="border-t border-line" />

          {/* Burn (retire) — send the NFT to a dead address; only when the manager is empty. */}
          <div className="space-y-2.5">
            <div>
              <h3 className="text-[13.5px] font-semibold text-tx">Burn (retire)</h3>
              <p className="mt-1 text-[12.5px] text-tx2">
                Send its ownership NFT to a dead address ({shortAddr(DEAD_ADDRESS)}). Control is renounced{" "}
                <span className="font-semibold">permanently</span>: no one can ever operate it again and it drops
                out of your list. The contract forbids address(0), so a dead address is used. This cannot be undone.
              </p>
            </div>
            {!emptyKnown ? (
              <div className="text-[12.5px] text-tx3">Checking balances…</div>
            ) : !idleEmpty || !noPositions ? (
              <Notice tone="warn">
                Withdraw all idle funds and close every position first — burning is only allowed when the manager
                is empty.
              </Notice>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="num w-40 rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
                  placeholder="type BURN"
                  value={burnConfirm}
                  onChange={(e) => setBurnConfirm(e.target.value)}
                />
                <button
                  className="rounded-[11px] border border-danger px-4 py-2.5 text-[13px] font-semibold text-danger transition hover:bg-danger hover:text-white disabled:opacity-50"
                  disabled={!canBurn || burnConfirm.trim() !== "BURN"}
                  onClick={() => {
                    burn.transfer(info!.owner, DEAD_ADDRESS);
                    toast("Burning manager…");
                  }}
                >
                  {burnBusy ? "Burning…" : "Burn manager"}
                </button>
              </div>
            )}
            <TxFeedback status={burn} what="the burn" chainId={chainId} />
          </div>
        </div>
      )}
    </div>
  );
}

