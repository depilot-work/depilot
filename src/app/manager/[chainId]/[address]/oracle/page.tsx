"use client";

import { use } from "react";
import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { BackLink } from "@/components/BackLink";
import { ManagerNav } from "@/components/ManagerNav";
import { Notice } from "@/components/ui/Notice";
import { useManagerView } from "@/hooks/useManagerView";
import { useSetPriceOracle } from "@/hooks/useSetPriceOracle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { deploymentAddresses } from "@/lib/contracts";
import { ChainlinkPriceOracleAbi } from "@abi/index";
import { shortAddr } from "@/lib/format";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";

export default function OraclePage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const toast = useToast();

  const { isOwner, product } = useManagerView(manager, chainId);
  const defaultOracle = deploymentAddresses(chainId).oracle;
  const { current, refetchCurrent, setPriceOracle, isPending, isConfirming, isConfirmed, hash, error } =
    useSetPriceOracle(manager, chainId);
  useOnConfirmed(isConfirmed, () => {
    toast("Price oracle set");
    refetchCurrent();
  });

  // Read the default oracle's config (owner-set params) for a read-only status view.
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
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} />
      <h1 className="text-lg font-semibold">Price oracle</h1>

      <p className="text-[13px] text-tx2">
        The price oracle guards <strong>operator</strong> swaps: an operator&apos;s allocate/recenter swap is
        rejected unless the oracle vouches for its realized price (owner swaps bypass it). Without a wired
        oracle, operators cannot swap at all (fail-closed).
      </p>

      {product && product !== "volatile" && (
        <Notice>This Stable manager has no operator-callable principal swaps; the oracle mainly matters for Volatile.</Notice>
      )}

      <section className="panel space-y-2 p-4 text-sm">
        <Row k="Wired oracle" v={wired ? `${shortAddr(wired, 8, 6)}${isDefault ? " (default)" : ""}` : "none — operators can't swap"} />
        <Row k="Default oracle" v={defaultOracle ? shortAddr(defaultOracle, 8, 6) : "not deployed on this chain"} />
        <Row k="Max deviation" v={maxDevBps !== undefined ? `${(maxDevBps / 100).toFixed(2)}%` : "…"} />
        <Row k="Sequencer feed" v={seqFeed && seqFeed !== ZERO ? `${shortAddr(seqFeed, 6, 4)} · grace ${grace ?? "…"}s` : "none (L1 / unsupported L2)"} />
      </section>

      {isOwner && defaultOracle && !isDefault && (
        <div className="panel space-y-2 p-4">
          <button className="btn btn-accent" disabled={busy} onClick={() => setPriceOracle(defaultOracle)}>
            {isPending ? "Confirm in wallet…" : isConfirming ? "Setting…" : "Use default oracle"}
          </button>
          {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
          {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
        </div>
      )}
      {!isOwner && <Notice>Only the manager owner can wire the oracle.</Notice>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted">{k}</span>
      <span className="num text-fg">{v}</span>
    </div>
  );
}
