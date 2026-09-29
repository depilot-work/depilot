"use client";

import { useState } from "react";
import type { Address } from "viem";
import { useSetDescriptor } from "@/hooks/useSetDescriptor";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { deploymentAddresses } from "@/lib/contracts";
import { useToast } from "@/components/ui/Toast";
import { WarnIcon } from "@/components/ui/Icon";
import { TxFeedback, hasTxFeedback } from "@/components/ui/TxFeedback";

// Calm, dismissible amber card shown when a manager's on-chain descriptor isn't the app's current one —
// either not linked at all (connect) or pointing at an older descriptor (update). Replaces raw errors.
export function DescriptorNotice({
  manager,
  chainId,
  isOwner,
  current,
  onConnected,
}: {
  manager: Address;
  chainId: number;
  isOwner: boolean;
  current?: Address; // the manager's on-chain descriptor (undefined / zero ⇒ not connected)
  onConnected: () => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  const descriptorAddr = deploymentAddresses(chainId).descriptor as Address | undefined;
  const setDesc = useSetDescriptor(manager, chainId);
  const toast = useToast();

  const outdated = !!current && !!descriptorAddr && current.toLowerCase() !== descriptorAddr.toLowerCase();

  useOnConfirmed(setDesc.isConfirmed, () => {
    toast(outdated ? "Descriptor updated" : "Descriptor connected");
    onConnected();
  });

  if (dismissed || !descriptorAddr) return null;

  const title = outdated ? "Descriptor update available" : "Position descriptor not connected";
  const body = outdated
    ? "This manager points at an older descriptor. Update it to render the latest NFT artwork — this doesn't move funds."
    : "Link a descriptor so your Uniswap positions render as NFTs. This doesn't move funds.";
  const cta = outdated ? "Update descriptor" : "Connect descriptor";
  const ctaBusy = outdated ? "Updating…" : "Connecting…";

  return (
    <div className="flex items-center gap-4 rounded-[14px] border border-[rgba(255,199,107,.28)] bg-gradient-to-r from-[rgba(255,199,107,.08)] to-transparent px-[18px] py-[15px]">
      <div className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] bg-[rgba(255,199,107,.14)] text-warn">
        <WarnIcon size={18} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-semibold text-tx">{title}</div>
        <div className="text-[12.5px] text-tx2">{body}</div>
        {/* The card sits on the manager page with no other place to say what happened to its one
            write — a revert here used to leave the button re-enabled and nothing else. */}
        {hasTxFeedback(setDesc) && (
          <div className="mt-2">
            <TxFeedback status={setDesc} what="linking the descriptor" chainId={chainId} />
          </div>
        )}
      </div>
      {isOwner && (
        <button
          className="whitespace-nowrap rounded-[9px] bg-warn px-3.5 py-2 text-[13px] font-bold text-[#1A1203] transition hover:brightness-110 disabled:opacity-60"
          disabled={setDesc.isPending || setDesc.isConfirming}
          onClick={() => setDesc.setDescriptor(descriptorAddr)}
        >
          {setDesc.isPending ? "Confirm…" : setDesc.isConfirming ? ctaBusy : cta}
        </button>
      )}
      <button className="text-[18px] text-tx3 hover:text-tx" onClick={() => setDismissed(true)} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
