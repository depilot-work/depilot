"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { useSetDescriptor } from "@/hooks/useSetDescriptor";
import { deploymentAddresses } from "@/lib/contracts";
import { useToast } from "@/components/ui/Toast";
import { WarnIcon } from "@/components/ui/Icon";
import { friendlyError } from "@/lib/errors";

// Calm, dismissible amber card that REPLACES the raw viem error when no descriptor is linked.
export function DescriptorNotice({
  manager,
  chainId,
  isOwner,
  onConnected,
}: {
  manager: Address;
  chainId: number;
  isOwner: boolean;
  onConnected: () => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  const descriptorAddr = deploymentAddresses(chainId).descriptor as Address | undefined;
  const setDesc = useSetDescriptor(manager, chainId);
  const toast = useToast();

  useEffect(() => {
    if (setDesc.isConfirmed) {
      toast("Descriptor connected");
      onConnected();
    }
  }, [setDesc.isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (dismissed || !descriptorAddr) return null;

  return (
    <div className="flex items-center gap-4 rounded-[14px] border border-[rgba(255,199,107,.28)] bg-gradient-to-r from-[rgba(255,199,107,.08)] to-transparent px-[18px] py-[15px]">
      <div className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] bg-[rgba(255,199,107,.14)] text-warn">
        <WarnIcon size={18} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-semibold text-tx">Position descriptor not connected</div>
        <div className="text-[12.5px] text-tx2">
          Link a descriptor so your Uniswap positions render as NFTs. This doesn&apos;t move funds.
        </div>
        {setDesc.error && <div className="mt-1 text-[12px] text-danger">{friendlyError(setDesc.error)}</div>}
      </div>
      {isOwner && (
        <button
          className="whitespace-nowrap rounded-[9px] bg-warn px-3.5 py-2 text-[13px] font-bold text-[#1A1203] transition hover:brightness-110 disabled:opacity-60"
          disabled={setDesc.isPending || setDesc.isConfirming}
          onClick={() => setDesc.setDescriptor(descriptorAddr)}
        >
          {setDesc.isPending ? "Confirm…" : setDesc.isConfirming ? "Connecting…" : "Connect descriptor"}
        </button>
      )}
      <button className="text-[18px] text-tx3 hover:text-tx" onClick={() => setDismissed(true)} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
