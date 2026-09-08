"use client";

import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { Notice } from "@/components/ui/Notice";
import { useSetPriceOracle } from "@/hooks/useSetPriceOracle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { deploymentAddresses } from "@/lib/contracts";
import { ChainlinkPriceOracleAbi, UniLensAbi } from "@abi/index";
import { shortAddr } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";

// Price-oracle assignment, shown under the Operators tab of BOTH products. The oracle gates every
// operator action: since task_053 an operator's liquidity *add* is checked against it too, not only the
// realized price of a swap, so a manager without one has an operator that can do nothing. Owner actions
// bypass all of it.
//
// Three tolerances are shown because they answer different questions, and the last one is a cost rather
// than a limit: max deviation bounds the price a swap executed at; spot deviation bounds how far the
// pool may sit from the reference when liquidity is added; and the mid offset bounds how far the
// *midpoint of the range* may sit from the reference — which is the loss an operator accepts per
// operation, not a switch that closes a pool.
export function OracleSection({ manager, chainId, isOwner }: { manager: Address; chainId: number; isOwner: boolean }) {
  const toast = useToast();
  const defaultOracle = deploymentAddresses(chainId).oracle;
  const { current, refetchCurrent, setPriceOracle, isPending, isConfirming, isConfirmed, error } = useSetPriceOracle(manager, chainId);
  useOnConfirmed(isConfirmed, () => {
    toast("Price oracle set");
    refetchCurrent();
  });

  // Preferred source is the lens, which answers for the oracle this manager is actually wired to and
  // carries the two add-side tolerances in one call. It is allowed to fail: a manager pointed at an
  // oracle deployed before those tolerances existed reverts here, and older lens deployments do not
  // have the call at all — so the direct reads below stay as the fallback rather than being deleted.
  const lens = deploymentAddresses(chainId).lens;
  const status = useReadContracts({
    contracts: lens
      ? [{ abi: UniLensAbi, address: lens, functionName: "oracleStatus", args: [manager], chainId: chainId as SupportedChainId }]
      : [],
    query: { enabled: !!lens },
  });
  const st = status.data?.[0]?.status === "success" ? (status.data[0].result as OracleStatus) : undefined;

  const cfg = useReadContracts({
    contracts: defaultOracle && !st
      ? [
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "maxDeviationBps", chainId: chainId as SupportedChainId },
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerUptimeFeed", chainId: chainId as SupportedChainId },
          { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerGracePeriod", chainId: chainId as SupportedChainId },
        ]
      : [],
    query: { enabled: !!defaultOracle && !st },
  });
  const maxDevBps = st ? st.maxDeviationBps : (cfg.data?.[0]?.result as number | undefined);
  const seqFeed = st ? st.sequencerUptimeFeed : (cfg.data?.[1]?.result as Address | undefined);
  const grace = st ? st.sequencerGracePeriod : (cfg.data?.[2]?.result as number | undefined);
  const feedCount = st?.feeds.length;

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
        <Row k="Max deviation · swap" v={bps(maxDevBps)} />
        <Row k="Max deviation · pool vs reference" v={bps(st?.maxSpotDeviationBps)} />
        <Row k="Max range offset · accepted per operation" v={bps(st?.maxMidOffsetBps)} />
        <Row k="Feeds configured" v={feedCount !== undefined ? String(feedCount) : "…"} />
        <Row k="Sequencer feed" v={seqFeed && seqFeed !== ZERO ? `${shortAddr(seqFeed, 6, 4)} · grace ${grace ?? "…"}s` : "none (L1 / unsupported L2)"} />
      </div>

      {st && (
        <p className="text-[12.5px] text-tx2">
          The range offset is not a filter on pools — a narrow range at a fair price is legal at any tick
          spacing. It bounds where an operator may park liquidity relative to the reference, and that
          distance is what the manager accepts as the cost of the operation. After a real price move the
          freed capital is one-sided, so the honest path is a pre-swap and then a centred re-add; a
          one-sided re-add wider than twice this figure is rejected.
        </p>
      )}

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

// The lens answers with the tolerances of the oracle this manager is wired to, not of the default one.
type OracleStatus = {
  oracle: Address;
  isChainlinkLike: boolean;
  maxDeviationBps: number;
  maxSpotDeviationBps: number;
  maxMidOffsetBps: number;
  sequencerUptimeFeed: Address;
  sequencerGracePeriod: number;
  feeds: readonly { currency: Address; aggregator: Address; heartbeat: number; feedDecimals: number; tokenDecimals: number }[];
};

// Basis points as a percentage, or a dash when this oracle predates the bound rather than "0.00%",
// which would read as "no tolerance at all" — the opposite of what an absent value means.
function bps(v: number | undefined): string {
  return v === undefined ? "—" : `${(v / 100).toFixed(2)}%`;
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx">{v}</span>
    </div>
  );
}
