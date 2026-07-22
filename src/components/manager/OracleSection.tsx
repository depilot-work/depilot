"use client";

import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { Notice } from "@/components/ui/Notice";
import { useSetPriceOracle } from "@/hooks/useSetPriceOracle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { deploymentAddresses } from "@/lib/contracts";
import { ChainlinkPriceOracleAbi } from "@abi/index";
import { shortAddr } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";

// Price-oracle assignment for a Volatile manager, shown under the Operators tab. The oracle guards
// OPERATOR swaps (allocate/recenter): an operator's swap is rejected unless the oracle vouches for its
// realized price (owner swaps bypass it). Without a wired oracle, operators can't swap at all.
export function OracleSection({ manager, chainId, isOwner }: { manager: Address; chainId: number; isOwner: boolean }) {
  const toast = useToast();
  const defaultOracle = deploymentAddresses(chainId).oracle;
  const { current, refetchCurrent, setPriceOracle, isPending, isConfirming, isConfirmed, error } = useSetPriceOracle(manager, chainId);
  useOnConfirmed(isConfirmed, () => {
    toast("Price oracle set");
    refetchCurrent();
  });

  const cfg = useReadContracts({
    contracts: defaultOracle
      ? [
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "maxDeviationBps", chainId: chainId as SupportedChainId },
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerUptimeFeed", chainId: chainId as SupportedChainId },
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerGracePeriod", chainId: chainId as SupportedChainId },
        ]
      : [],
    query: { enabled: !!defaultOracle },
  });
  const maxDevBps = cfg.data?.[0]?.result as number | undefined;
  const seqFeed = cfg.data?.[1]?.result as Address | undefined;
  const grace = cfg.data?.[2]?.result as number | undefined;

  const wired = current && current !== ZERO ? (current as Address) : undefined;
  const isDefault = wired && defaultOracle && wired.toLowerCase() === defaultOracle.toLowerCase();
  const busy = isPending || isConfirming;

  return (
    <div className="card space-y-4 p-4">
      <div>
        <h2 className="font-display text-[15px] font-semibold">Price oracle</h2>
        <p className="mt-1 text-[12.5px] text-tx2">
          Guards <strong>operator</strong> swaps (allocate / recenter): an operator&apos;s swap is rejected unless
          the oracle vouches for its price — owner swaps bypass it. Without a wired oracle, operators can&apos;t
          swap at all (fail-closed).
        </p>
      </div>

      <div className="space-y-2 rounded-[11px] border border-line bg-bg p-3.5 text-[13px]">
        <Row k="Wired oracle" v={wired ? `${shortAddr(wired, 8, 6)}${isDefault ? " (default)" : ""}` : "none — operators can't swap"} />
        <Row k="Default oracle" v={defaultOracle ? shortAddr(defaultOracle, 8, 6) : "not deployed on this chain"} />
        <Row k="Max deviation" v={maxDevBps !== undefined ? `${(maxDevBps / 100).toFixed(2)}%` : "…"} />
        <Row k="Sequencer feed" v={seqFeed && seqFeed !== ZERO ? `${shortAddr(seqFeed, 6, 4)} · grace ${grace ?? "…"}s` : "none (L1 / unsupported L2)"} />
      </div>

      {isOwner && defaultOracle && !isDefault && (
        <button className="btn-accent" disabled={busy} onClick={() => setPriceOracle(defaultOracle)}>
          {isPending ? "Confirm in wallet…" : isConfirming ? "Setting…" : "Use default oracle"}
        </button>
      )}
      {!isOwner && <Notice>Only the manager owner can wire the oracle.</Notice>}
      {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx">{v}</span>
    </div>
  );
}
