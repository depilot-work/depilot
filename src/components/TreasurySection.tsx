"use client";

import { useChainId, useReadContracts } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { deploymentAddresses, isChainDeployed } from "@/lib/contracts";
import { CHAIN_BY_ID, type SupportedChainId } from "@config/chains";
import { fmtBps, shortAddr, explorerAddrUrl } from "@/lib/format";
import { CopyButton } from "@/components/CopyButton";

// Landing "Protocol Treasury" block. The treasury + fee are immutable on the manager implementation
// (all clones share them), so we read PROTOCOL_TREASURY() / PROTOCOL_FEE_BPS() straight off the impl
// — no manager needed. Follows the selected network; falls back to mainnet so the block always shows.
export function TreasurySection() {
  const connected = useChainId();
  const chainId = isChainDeployed(connected) ? connected : 1;
  const impl = deploymentAddresses(chainId).impl;
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;

  const q = useReadContracts({
    contracts: [
      { abi: StableLPManagerAbi, address: impl, functionName: "PROTOCOL_TREASURY", chainId: chainId as SupportedChainId },
      { abi: StableLPManagerAbi, address: impl, functionName: "PROTOCOL_FEE_BPS", chainId: chainId as SupportedChainId },
    ],
    query: { enabled: !!impl },
  });
  const treasury = q.data?.[0]?.result as Address | undefined;
  const feeBps = Number(q.data?.[1]?.result ?? 1000n);
  const url = treasury ? explorerAddrUrl(explorer, treasury) : undefined;

  return (
    <section id="treasury" className="scroll-mt-24">
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Treasury</div>
      <h2 className="mb-5 font-display text-[20px] font-semibold">Protocol Treasury</h2>

      <div className="rounded-[14px] border border-line bg-s1 p-5">
        <p className="text-[13px] leading-relaxed text-tx2">
          The {fmtBps(feeBps)} protocol fee — taken only from the trading fees you earn, never from your
          principal — accrues to the protocol Treasury. The remaining {fmtBps(10000 - feeBps)} stays in your
          Manager.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <span className="text-[12px] text-tx3">Treasury address</span>
          {treasury ? (
            <>
              <span className="num text-[13px] text-tx">{shortAddr(treasury)}</span>
              <CopyButton value={treasury} />
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 text-[12.5px] font-semibold text-accent hover:underline"
                >
                  View on explorer ↗
                </a>
              )}
            </>
          ) : (
            <span className="text-[12.5px] text-tx3">—</span>
          )}
        </div>
      </div>
    </section>
  );
}
